import { randomUUID } from "node:crypto";
import { StoreError } from "./errors.ts";
import { postUserMessage } from "./handlers/turns.ts";
import { asRecord, json, readJson, type RouteContext } from "./routes/http.ts";
import { slugify, type GuildStore } from "./store.ts";
import { guildVersion } from "./version.ts";

/**
 * Opt-in A2A v1.0 Agent Card & SendMessage gateway.
 *
 * Security note: this module is strictly disabled unless `GUILD_A2A_ENABLED=1`.
 * When mounted inside `router.ts`, `sameOrigin(req)` already blocks DNS
 * rebinding and cross-origin browser requests by allowing only loopback,
 * RFC1918, Tailscale CGNAT/MagicDNS, or `.local` Host authorities. Any remote
 * exposure should terminate authentication at a reverse proxy before forwarding.
 */

export const A2A_AGENT_CARD_PATH = "/.well-known/agent-card.json";
export const A2A_SEND_MESSAGE_PATH = "/v1/message:send";

export type A2aMessageCallback = (input: {
  text: string;
  contextId: string;
  messageId: string;
  store: GuildStore;
  ctx: RouteContext;
}) => Promise<string | { text: string; state?: A2aTaskState }>;

export type A2aRouteOptions = {
  onMessage?: A2aMessageCallback;
};

export type A2aTaskState =
  | "TASK_STATE_SUBMITTED"
  | "TASK_STATE_WORKING"
  | "TASK_STATE_COMPLETED"
  | "TASK_STATE_FAILED";

function isA2aEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.GUILD_A2A_ENABLED === "1";
}

function baseUrlOf(ctx: RouteContext): string {
  const host = String(ctx.req.headers.host || "").trim() || "127.0.0.1:7420";
  const protoHeader = ctx.req.headers["x-forwarded-proto"];
  const proto =
    typeof protoHeader === "string" && protoHeader.toLowerCase().startsWith("https")
      ? "https"
      : "http";
  return `${proto}://${host}`;
}

export function buildAgentCard(ctx: RouteContext) {
  const bots = ctx.store.listBots();
  const skills = bots.map((bot) => ({
    id: bot.handle,
    name: bot.name,
    description: bot.oneLiner || `Guild seat @${bot.handle}`,
    tags: ["guild", bot.handle],
  }));

  return {
    name: "Guild",
    description: "Local multi-agent guild daemon exposing seats via A2A v1.0.",
    version: guildVersion(),
    supportedInterfaces: [
      {
        url: baseUrlOf(ctx),
        protocolBinding: "HTTP+JSON",
        protocolVersion: "1.0",
      },
    ],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
      extendedAgentCard: false,
    },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills,
  };
}

function extractA2aText(parts: unknown): string {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new StoreError(400, "message.parts must be a non-empty array");
  }
  const texts: string[] = [];
  for (const part of parts) {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      throw new StoreError(400, "message.parts entries must be objects");
    }
    const rec = part as Record<string, unknown>;
    if (typeof rec.text === "string" && rec.text.trim()) {
      texts.push(rec.text.trim());
    }
  }
  const joined = texts.join("\n").trim();
  if (!joined) {
    throw new StoreError(400, "message.parts must include non-empty text");
  }
  return joined;
}

function resolveContextRoomId(store: GuildStore, rawContextId?: string): string {
  const trimmed = (rawContextId ?? "").trim();
  if (trimmed) {
    const existing = store.getRoom(trimmed);
    if (existing) return existing.id;
    const safeName = `a2a-${slugify(trimmed) || randomUUID().slice(0, 8)}`;
    const byName = store.listChannels().find((room) => room.name === safeName);
    if (byName) return byName.id;
    const created = store.createChannel(safeName);
    const bot = store.listBots().find((item) => !store.isMainBot(item.id));
    if (bot) store.addMember(created.id, bot.id);
    return created.id;
  }
  const mainId = store.mainBotId();
  if (mainId) return store.openDm(mainId).id;
  const firstBot = store.listBots()[0];
  if (firstBot) return store.openDm(firstBot.id).id;
  const general = store.getRoom("channel-general");
  if (general) return general.id;
  return store.createChannel(`a2a-${randomUUID().slice(0, 8)}`).id;
}

export async function handleA2aRoute(
  ctx: RouteContext,
  options: A2aRouteOptions = {},
): Promise<boolean> {
  if (!isA2aEnabled(ctx.env)) return false;

  if (ctx.method === "GET" && ctx.path === A2A_AGENT_CARD_PATH) {
    json(ctx.res, 200, buildAgentCard(ctx));
    return true;
  }

  if (ctx.method === "POST" && ctx.path === A2A_SEND_MESSAGE_PATH) {
    const body = asRecord(await readJson(ctx.req));
    const message = asRecord(body.message);
    const text = extractA2aText(message.parts);
    const messageId =
      typeof message.messageId === "string" && message.messageId.trim()
        ? message.messageId.trim()
        : randomUUID();
    const rawContextId =
      typeof message.contextId === "string" ? message.contextId : undefined;
    const contextId = resolveContextRoomId(ctx.store, rawContextId);
    const taskId = randomUUID();

    let replyText = "";
    let state: A2aTaskState = "TASK_STATE_COMPLETED";

    if (options.onMessage) {
      ctx.store.appendMessage(contextId, "you", text);
      const outcome = await options.onMessage({
        text,
        contextId,
        messageId,
        store: ctx.store,
        ctx,
      });
      if (typeof outcome === "string") {
        replyText = outcome;
      } else {
        replyText = outcome.text;
        state = outcome.state ?? "TASK_STATE_COMPLETED";
      }
      if (replyText.trim()) {
        const botId =
          ctx.store.getRoom(contextId)?.memberIds[0] ??
          ctx.store.listBots()[0]?.id ??
          "guild";
        ctx.store.appendMessage(contextId, botId, replyText);
      }
    } else {
      const posted = await postUserMessage(
        ctx.store,
        contextId,
        text,
        ctx.env,
        undefined,
        undefined,
        undefined,
        ctx.extras,
      );
      replyText = posted.replies.map((reply) => reply.body).join("\n\n").trim();
    }

    json(ctx.res, 200, {
      task: {
        id: taskId,
        contextId,
        status: {
          state,
          timestamp: new Date().toISOString(),
        },
        artifacts: replyText
          ? [
              {
                artifactId: randomUUID(),
                parts: [{ text: replyText }],
              },
            ]
          : [],
      },
    });
    return true;
  }

  return false;
}
