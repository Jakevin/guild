import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { toHistoryItem } from "./compact.ts";
import { chatReply, type ChatReply } from "./generate.ts";
import { chatTurnForBot } from "./handlers/turns.ts";
import type { GuildStore } from "./store.ts";
import type { ToolProgress } from "./tools.ts";
import { guildVersion } from "./version.ts";

/**
 * Minimal ACP v1 (Agent Client Protocol) server over line-delimited JSON-RPC 2.0.
 *
 * Reuses Guild's `GuildStore` for durable sessions/forks and delegates turn
 * execution to an injectable callback (defaulting to `chatTurnForBot` +
 * `chatReply`) so ACP stays a thin protocol adapter.
 */

export type JsonRpcId = string | number | null;

export type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
};

export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "resource"; resource?: { text?: string; uri?: string } }
  | { type: "resource_link"; uri?: string; name?: string }
  | Record<string, unknown>;

export type AcpSessionUpdate =
  | {
      sessionUpdate: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk";
      content: { type: "text"; text: string };
    }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title: string;
      kind?: string;
      status: "pending" | "in_progress" | "completed" | "failed";
      rawInput?: Record<string, unknown>;
    }
  | {
      sessionUpdate: "tool_call_update";
      toolCallId: string;
      status: "in_progress" | "completed" | "failed";
      rawOutput?: unknown;
      content?: Array<{ type: "content"; content: { type: "text"; text: string } }>;
    };

export type AcpTurnContext = {
  sessionId: string;
  botId: string;
  prompt: string;
  signal: AbortSignal;
  emit: (update: AcpSessionUpdate) => void;
  onProgress: (progress: ToolProgress) => void;
};

export type AcpTurnResult = {
  body: string;
  parts?: ChatReply["parts"];
  usage?: ChatReply["usage"];
};

export type AcpTurnRunner = (input: AcpTurnContext) => Promise<AcpTurnResult>;

export type AcpServerOptions = {
  store: GuildStore;
  input?: Readable;
  output?: Writable;
  env?: NodeJS.ProcessEnv;
  botId?: string;
  runTurn?: AcpTurnRunner;
};

export type AcpServerHandle = {
  closed: Promise<void>;
  close: () => void;
};

const ACP_PROTOCOL_VERSION = 1;

function defaultBotId(store: GuildStore, preferred?: string): string {
  if (preferred && store.getBot(preferred)) return preferred;
  const main = store.mainBotId();
  if (main) return main;
  const first = store.listBots()[0];
  if (!first) {
    throw new Error("no Guild bot available for ACP session");
  }
  return first.id;
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function extractPromptText(rawPrompt: unknown): string {
  if (typeof rawPrompt === "string") return rawPrompt.trim();
  if (!Array.isArray(rawPrompt)) return "";
  const chunks: string[] = [];
  for (const item of rawPrompt) {
    if (typeof item === "string") {
      chunks.push(item);
      continue;
    }
    const block = asObject(item);
    if (block.type === "text" && typeof block.text === "string") {
      chunks.push(block.text);
    } else if (block.type === "resource") {
      const resource = asObject(block.resource);
      if (typeof resource.text === "string") chunks.push(resource.text);
      else if (typeof resource.uri === "string") chunks.push(resource.uri);
    } else if (block.type === "resource_link" && typeof block.uri === "string") {
      chunks.push(block.uri);
    }
  }
  return chunks.join("\n").trim();
}

function toolTitle(name: string, args: Record<string, unknown>): string {
  if (name === "run" && typeof args.command === "string") return `run: ${args.command}`;
  if (typeof args.path === "string" && args.path) return `${name}: ${args.path}`;
  return name;
}

function toolKind(name: string): string {
  if (name === "run") return "execute";
  if (name === "read" || name === "list" || name === "search") return "read";
  if (name === "write") return "edit";
  return "other";
}

function createProgressBridge(
  emit: (update: AcpSessionUpdate) => void,
): (progress: ToolProgress) => void {
  let emittedThinking = "";
  let emittedDraft = "";
  const toolStates = new Map<string, string>();
  const toolIds = new Map<number, string>();

  return (progress: ToolProgress) => {
    const thinking = progress.thinking ?? "";
    if (thinking.length > emittedThinking.length) {
      const delta = thinking.startsWith(emittedThinking)
        ? thinking.slice(emittedThinking.length)
        : thinking;
      if (delta) {
        emit({
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: delta },
        });
      }
      emittedThinking = thinking;
    }
    const traces = progress.traces ?? [];
    for (let i = 0; i < traces.length; i++) {
      const trace = traces[i];
      let id = toolIds.get(i);
      if (!id) {
        id = `tc-${i}-${randomUUID().slice(0, 8)}`;
        toolIds.set(i, id);
        emit({
          sessionUpdate: "tool_call",
          toolCallId: id,
          title: toolTitle(trace.name, trace.args ?? {}),
          kind: toolKind(trace.name),
          status: trace.running ? "in_progress" : trace.isError ? "failed" : "completed",
          rawInput: trace.args ?? {},
        });
        toolStates.set(id, trace.running ? "in_progress" : trace.isError ? "failed" : "completed");
        continue;
      }
      const nextStatus = trace.running
        ? "in_progress"
        : trace.isError
          ? "failed"
          : "completed";
      if (toolStates.get(id) !== nextStatus || (!trace.running && trace.text)) {
        emit({
          sessionUpdate: "tool_call_update",
          toolCallId: id,
          status: nextStatus,
          ...(trace.text
            ? {
                rawOutput: trace.text,
                content: [
                  {
                    type: "content",
                    content: { type: "text", text: trace.text },
                  },
                ],
              }
            : {}),
        });
        toolStates.set(id, nextStatus);
      }
    }
    const draft = progress.draft ?? "";
    if (draft.length > emittedDraft.length) {
      const delta = draft.startsWith(emittedDraft)
        ? draft.slice(emittedDraft.length)
        : draft;
      if (delta) {
        emit({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: delta },
        });
      }
      emittedDraft = draft;
    }
  };
}

export function defaultAcpTurnRunner(
  store: GuildStore,
  env: NodeJS.ProcessEnv = process.env,
): AcpTurnRunner {
  return async ({ sessionId, botId, prompt, signal, onProgress }) => {
    const history = store
      .listMessages(sessionId)
      .slice(0, -1)
      .map(toHistoryItem);
    const turn = chatTurnForBot(store, sessionId, botId, history, prompt);
    const reply = await chatReply({
      ...turn,
      env,
      signal,
      onProgress,
    });
    return {
      body: reply.body,
      parts: reply.parts,
      usage: reply.usage,
    };
  };
}

export function startAcpServer(options: AcpServerOptions): AcpServerHandle {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const env = options.env ?? process.env;
  const store = options.store;
  const runTurn = options.runTurn ?? defaultAcpTurnRunner(store, env);

  const sessionCwds = new Map<string, string>();
  const activeTurns = new Map<string, AbortController>();

  const send = (payload: Record<string, unknown>) => {
    output.write(`${JSON.stringify(payload)}\n`);
  };

  const replyResult = (id: JsonRpcId, result: unknown) => {
    send({ jsonrpc: "2.0", id, result });
  };

  const replyError = (id: JsonRpcId, code: number, message: string) => {
    send({ jsonrpc: "2.0", id, error: { code, message } });
  };

  const emitUpdate = (sessionId: string, update: AcpSessionUpdate) => {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update },
    });
  };

  const ensureSessionBot = (sessionId: string, requestedBotId?: string): string => {
    const room = store.getRoom(sessionId);
    if (requestedBotId && store.getBot(requestedBotId)) return requestedBotId;
    if (room?.memberIds.length) return room.memberIds[0];
    return defaultBotId(store, options.botId);
  };

  const handleMessage = async (msg: JsonRpcRequest) => {
    const hasId = Object.hasOwn(msg, "id") && msg.id !== undefined;
    const id: JsonRpcId = hasId ? (msg.id ?? null) : null;
    const method = typeof msg.method === "string" ? msg.method : "";
    const params = asObject(msg.params);

    if (!method) {
      if (hasId) replyError(id, -32600, "Invalid Request");
      return;
    }

    try {
      switch (method) {
        case "initialize": {
          if (hasId) {
            replyResult(id, {
              protocolVersion: ACP_PROTOCOL_VERSION,
              agentCapabilities: {
                loadSession: true,
                sessionCapabilities: { fork: {} },
                promptCapabilities: {
                  image: false,
                  audio: false,
                  embeddedContext: true,
                },
              },
              agentInfo: {
                name: "guild",
                title: "Guild",
                version: guildVersion(),
              },
              authMethods: [],
            });
          }
          return;
        }

        case "session/new": {
          const cwd = typeof params.cwd === "string" ? params.cwd : process.cwd();
          const label = `acp-${randomUUID().slice(0, 8)}`;
          const room = store.createChannel(label);
          const requestedBot =
            typeof params.botId === "string" && params.botId.trim()
              ? params.botId.trim()
              : undefined;
          const botId = defaultBotId(store, requestedBot ?? options.botId);
          if (!store.isMainBot(botId)) {
            store.addMember(room.id, botId);
          }
          sessionCwds.set(room.id, cwd);
          if (hasId) replyResult(id, { sessionId: room.id, cwd });
          return;
        }

        case "session/load": {
          const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
          if (!sessionId) {
            if (hasId) replyError(id, -32602, "sessionId is required");
            return;
          }
          const room = store.getRoom(sessionId);
          if (!room) {
            if (hasId) replyError(id, -32002, `session not found: ${sessionId}`);
            return;
          }
          if (typeof params.cwd === "string") {
            sessionCwds.set(sessionId, params.cwd);
          }
          for (const message of store.listMessages(sessionId)) {
            emitUpdate(sessionId, {
              sessionUpdate:
                message.author === "you" ? "user_message_chunk" : "agent_message_chunk",
              content: { type: "text", text: message.body },
            });
          }
          if (hasId) replyResult(id, { sessionId: room.id });
          return;
        }

        case "session/fork": {
          const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
          if (!sessionId) {
            if (hasId) replyError(id, -32602, "sessionId is required");
            return;
          }
          const room = store.getRoom(sessionId);
          if (!room) {
            if (hasId) replyError(id, -32002, `session not found: ${sessionId}`);
            return;
          }
          const messages = store.listMessages(sessionId);
          const cursorId =
            typeof params.cursorId === "string" && params.cursorId.trim()
              ? params.cursorId.trim()
              : messages[messages.length - 1]?.id;
          let forked;
          if (room.kind === "channel" && cursorId) {
            forked = store.createBranch(
              sessionId,
              cursorId,
              `acp-${randomUUID().slice(0, 8)}`,
            );
          } else {
            forked = store.createChannel(`acp-${randomUUID().slice(0, 8)}`);
            for (const memberId of room.memberIds) {
              if (!store.isMainBot(memberId)) {
                store.addMember(forked.id, memberId);
              }
            }
          }
          const cwd = sessionCwds.get(sessionId);
          if (cwd) sessionCwds.set(forked.id, cwd);
          if (hasId) replyResult(id, { sessionId: forked.id });
          return;
        }

        case "session/cancel": {
          const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
          if (sessionId) {
            activeTurns.get(sessionId)?.abort();
            store.abortTurn(sessionId);
          }
          if (hasId) replyResult(id, { cancelled: Boolean(sessionId) });
          return;
        }

        case "session/prompt": {
          const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
          const prompt = extractPromptText(params.prompt);
          if (!sessionId) {
            if (hasId) replyError(id, -32602, "sessionId is required");
            return;
          }
          const room = store.getRoom(sessionId);
          if (!room) {
            if (hasId) replyError(id, -32002, `session not found: ${sessionId}`);
            return;
          }
          if (!prompt) {
            if (hasId) replyError(id, -32602, "prompt text is required");
            return;
          }

          activeTurns.get(sessionId)?.abort();
          const controller = new AbortController();
          activeTurns.set(sessionId, controller);

          const botId = ensureSessionBot(
            sessionId,
            typeof params.botId === "string" ? params.botId.trim() : undefined,
          );
          store.appendMessage(sessionId, "you", prompt);

          let chunkEmitted = false;
          const emit = (update: AcpSessionUpdate) => {
            if (update.sessionUpdate === "agent_message_chunk") chunkEmitted = true;
            emitUpdate(sessionId, update);
          };
          const onProgress = createProgressBridge(emit);

          try {
            const result = await runTurn({
              sessionId,
              botId,
              prompt,
              signal: controller.signal,
              emit,
              onProgress,
            });
            if (controller.signal.aborted) {
              if (hasId) replyResult(id, { stopReason: "cancelled" });
              return;
            }
            const body = result.body.trim();
            if (body) {
              store.appendMessage(
                sessionId,
                botId,
                body,
                result.parts,
                undefined,
                undefined,
                result.usage,
              );
              if (!chunkEmitted) {
                emitUpdate(sessionId, {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: body },
                });
              }
            }
            if (hasId) replyResult(id, { stopReason: "end_turn" });
          } catch (error) {
            if (controller.signal.aborted) {
              if (hasId) replyResult(id, { stopReason: "cancelled" });
              return;
            }
            if (hasId) {
              replyError(
                id,
                -32000,
                error instanceof Error ? error.message : String(error),
              );
            }
          } finally {
            if (activeTurns.get(sessionId) === controller) {
              activeTurns.delete(sessionId);
            }
          }
          return;
        }

        default: {
          if (hasId) replyError(id, -32601, `Method not found: ${method}`);
        }
      }
    } catch (error) {
      if (hasId) {
        replyError(id, -32000, error instanceof Error ? error.message : String(error));
      }
    }
  };

  const rl = createInterface({ input, crlfDelay: Infinity });
  const inFlight = new Set<Promise<void>>();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        replyError(null, -32600, "Invalid Request");
        return;
      }
      parsed = value as JsonRpcRequest;
    } catch {
      replyError(null, -32700, "Parse error");
      return;
    }
    const task = handleMessage(parsed).finally(() => {
      inFlight.delete(task);
    });
    inFlight.add(task);
  });

  const closed = new Promise<void>((resolve) => {
    rl.once("close", () => {
      for (const controller of activeTurns.values()) controller.abort();
      void Promise.allSettled([...inFlight]).then(() => resolve());
    });
  });

  return {
    closed,
    close() {
      for (const controller of activeTurns.values()) controller.abort();
      rl.close();
    },
  };
}
