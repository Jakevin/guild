import { runAgentLoop } from "../harness.ts";
import {
  LlmHttpError,
  STREAM_IDLE_TIMEOUT_MS,
  StreamIdleError,
  parseRetryAfterMs,
  startStreamIdle,
  withTransientRetries,
} from "../oauth.ts";
import { llmRequestHeaders } from "../opencode-free.ts";
import { reasoningPayload } from "../reasoning-catalog.ts";
import { classifyHttpFailure, type LlmFailureKind } from "../route-group.ts";
import { estimateSendTokens, fitSendWithUsage } from "../send-budget.ts";
import {
  emitProgress,
  openaiTools,
  parseToolArgs,
  roundSignal,
  throwIfAborted,
  type ToolContext,
  type ToolTrace,
} from "../tools.ts";
import { addUsage, blankUsage, fromOpenAiUsage, withDuration } from "../usage.ts";
import { noteProviderUsage } from "../usage-anchor.ts";
import type {
  DispatchResult,
  LlmTarget,
  OpenAiStreamMessage,
} from "./types.ts";

export function llmFetch(target: LlmTarget): typeof fetch {
  return target.fetch ?? fetch;
}

export function clineGateway(target: LlmTarget): boolean {
  return target.providerId === "cline-pass" || /api\.cline\.bot/i.test(target.baseUrl);
}

/** Join OpenAI chat-completion SSE into one assistant message. */
export function assembleOpenAiChatStream(raw: string): OpenAiStreamMessage {
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  const slots = new Map<number, number>();
  let content = "";
  let reasoning = "";
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let event: {
      choices?: {
        delta?: {
          content?: string;
          reasoning?: string;
          reasoning_content?: string;
          tool_calls?: {
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }[];
        };
      }[];
    };
    try {
      event = JSON.parse(payload);
    } catch {
      continue;
    }
    const delta = event.choices?.[0]?.delta;
    if (!delta) continue;
    if (typeof delta.content === "string") content += delta.content;
    if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
    else if (typeof delta.reasoning === "string") reasoning += delta.reasoning;
    for (const call of delta.tool_calls ?? []) {
      const providerIndex = call.index ?? 0;
      let index = slots.get(providerIndex) ?? providerIndex;
      if (call.id) {
        const currentId = calls.get(index)?.id;
        if (currentId && currentId !== call.id) {
          let next = index + 1000;
          while (calls.has(next) && calls.get(next)!.id && calls.get(next)!.id !== call.id) {
            next += 1000;
          }
          index = next;
        }
      }
      slots.set(providerIndex, index);
      const current = calls.get(index) ?? { id: "", name: "", arguments: "" };
      if (call.id) current.id = call.id;
      if (call.function?.name) current.name += call.function.name;
      if (call.function?.arguments) current.arguments += call.function.arguments;
      calls.set(index, current);
    }
  }
  return {
    content,
    reasoning,
    toolCalls: [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call)
      .filter((call) => call.id && call.name),
  };
}

export async function completeOpenAiTools(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
  temperature: number,
  ctx: ToolContext,
  effort?: string,
): Promise<DispatchResult | null> {
  type ChatMsg = {
    role: string;
    content?: string | null;
    reasoning_content?: string | null;
    reasoning?: string | null;
    tool_calls?: {
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }[];
    tool_call_id?: string;
  };
  const msgs: ChatMsg[] = [
    { role: "system", content: system },
    ...messages,
  ];
  const traces: ToolTrace[] = [];
  const thinkingChunks: string[] = [];
  const catalog = openaiTools(ctx.skills ?? [], ctx);
  const usage = blankUsage();
  const started = Date.now();
  let lastAssistant: ChatMsg | null = null;
  let lastFailureKind: LlmFailureKind | undefined;
  const looped = await runAgentLoop({
    toolCtx: ctx,
    traces,
    thinkingChunks,
    nullIfNoTraces: true,
    ask: async ({ wrap, wrapPrompt, steer }) => {
      lastFailureKind = undefined;
      if (wrapPrompt) msgs.push({ role: "user", content: wrapPrompt });
      if (steer) msgs.push({ role: "user", content: steer });
      const extra =
        estimateSendTokens(system) +
        estimateSendTokens(JSON.stringify(catalog)) +
        2048;
      const fitted = fitSendWithUsage(msgs, extra, {
        wrap,
        roomId: ctx.roomId,
        contextWindow: target.contextWindow,
      });
      if (fitted.length !== msgs.length || fitted[0] !== msgs[0]) {
        msgs.splice(0, msgs.length, ...fitted);
      }
      const idle = startStreamIdle(STREAM_IDLE_TIMEOUT_MS, roundSignal(ctx));
      try {
        const response = await withTransientRetries(
          async () => {
            throwIfAborted(ctx);
            idle.bump();
            const stream = clineGateway(target);
            const res = await llmFetch(target)(`${target.baseUrl}/chat/completions`, {
              method: "POST",
              headers: {
                ...llmRequestHeaders(target),
                ...(stream ? { accept: "text/event-stream" } : {}),
              },
              body: JSON.stringify({
                model: target.model,
                temperature,
                messages: msgs,
                // Omit both: Chat Completions rejects tool_choice when tools is empty.
                ...(wrap
                  ? {}
                  : { tools: catalog, tool_choice: "auto" }),
                ...reasoningPayload(target.providerId, target.baseUrl, effort),
                ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
              }),
              signal: idle.signal,
            });
            if (res.ok) return res;
            if (res.status === 429 || res.status >= 500) {
              throw new LlmHttpError(
                res.status,
                parseRetryAfterMs(res.headers.get("retry-after")),
              );
            }
            return res;
          },
          {
            signal: ctx.signal,
            onRetry: () => {
              emitProgress(ctx, traces, "連線中斷，重試中…");
            },
          },
        );
        idle.bump();
        if (!response.ok) {
          const errBody = await response.text().catch(() => "");
          lastFailureKind = classifyHttpFailure(response.status, errBody);
          return {
            calls: [],
            text: `模型請求失敗：HTTP ${response.status}`,
            thinking: "",
          };
        }
        if (clineGateway(target)) {
          const assembled = assembleOpenAiChatStream(await response.text());
          const message: ChatMsg = {
            role: "assistant",
            content: assembled.content,
            reasoning_content: assembled.reasoning,
            tool_calls: assembled.toolCalls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            })),
          };
          lastAssistant = message;
          const calls = assembled.toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            args: parseToolArgs(call.arguments || "{}", false),
          }));
          const text = assembled.content.trim();
          const thinking = assembled.reasoning.trim();
          return {
            calls,
            text: text || (calls.length ? "" : thinking),
            thinking,
          };
        }
        const data = (await response.json()) as {
          choices?: { message?: ChatMsg; finish_reason?: string }[];
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            total_tokens?: number;
            prompt_tokens_details?: { cached_tokens?: number };
            input_tokens_details?: { cached_tokens?: number };
          };
        };
        const message = data.choices?.[0]?.message;
        if (!message) return null;
        const roundUsage = fromOpenAiUsage(data.usage);
        addUsage(usage, roundUsage);
        noteProviderUsage(ctx.roomId, msgs, roundUsage);
        lastAssistant = message;
        const truncated = data.choices?.[0]?.finish_reason === "length";
        const rawCalls = message.tool_calls ?? [];
        const failAll = truncated && rawCalls.length > 0;
        const calls = rawCalls.map((call) => ({
          id: call.id,
          name: call.function.name,
          args: parseToolArgs(call.function.arguments || "{}", failAll),
        }));
        return {
          calls,
          text: message.content?.trim() ?? "",
          thinking: (message.reasoning_content || message.reasoning || "").trim(),
        };
      } catch (err) {
        if (idle.timedOut() && !ctx.signal?.aborted) {
          lastFailureKind = "transient";
          return {
            calls: [],
            text: new StreamIdleError(STREAM_IDLE_TIMEOUT_MS).message,
            thinking: "",
          };
        }
        throw err;
      } finally {
        idle.dispose();
      }
    },
    onRetry: (late) => {
      if (lastAssistant) msgs.push(lastAssistant);
      msgs.push({ role: "user", content: late });
    },
    onTools: (calls, outcomes) => {
      if (lastAssistant) msgs.push(lastAssistant);
      for (let i = 0; i < calls.length; i++) {
        msgs.push({
          role: "tool",
          tool_call_id: calls[i].id,
          content: outcomes[i]?.text ?? "",
        });
      }
    },
  });
  if (!looped) return null;
  return {
    text: looped.text,
    traces: looped.traces,
    thinking: looped.thinking,
    beats: looped.beats,
    usage: withDuration(usage, started),
    ...(lastFailureKind ? { failureKind: lastFailureKind } : {}),
  };
}

export async function completeOpenAi(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
  temperature: number,
  effort?: string,
): Promise<string | null> {
  const url = `${target.baseUrl}/chat/completions`;
  const stream = clineGateway(target);
  const response = await llmFetch(target)(url, {
    method: "POST",
    headers: {
      ...llmRequestHeaders(target),
      ...(stream ? { accept: "text/event-stream" } : {}),
    },
    body: JSON.stringify({
      model: target.model,
      temperature,
      messages: [{ role: "system", content: system }, ...messages],
      ...reasoningPayload(target.providerId, target.baseUrl, effort),
      ...(stream ? { stream: true } : {}),
    }),
    signal: AbortSignal.timeout(STREAM_IDLE_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  if (stream) {
    const assembled = assembleOpenAiChatStream(await response.text());
    return assembled.content.trim() || assembled.reasoning.trim() || null;
  }
  const data = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return data.choices?.[0]?.message?.content?.trim() || null;
}

type ZenInput =
  | { role: "user" | "assistant"; content: string }
  | { type: "function_call"; call_id: string; name: string; arguments: string }
  | { type: "function_call_output"; call_id: string; output: string };

function zenResponsesTools(
  catalog: ReturnType<typeof openaiTools>,
): { type: "function"; name: string; description: string; parameters: unknown }[] {
  return catalog.map((tool) => ({
    type: "function" as const,
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
  }));
}

async function postZenResponses(
  target: LlmTarget,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  return fetch(`${target.baseUrl.replace(/\/+$/, "")}/responses`, {
    method: "POST",
    headers: llmRequestHeaders(target),
    body: JSON.stringify(body),
    signal,
  });
}

export async function completeZenResponses(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
  effort?: string,
): Promise<string | null> {
  const response = await postZenResponses(
    target,
    {
      model: target.model,
      instructions: system,
      input: messages,
      ...reasoningPayload(target.providerId, target.baseUrl, effort),
    },
    AbortSignal.timeout(STREAM_IDLE_TIMEOUT_MS),
  );
  if (!response.ok) return null;
  const data = (await response.json()) as Record<string, unknown>;
  return extractResponsesText(data);
}

export async function completeZenResponsesTools(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
  ctx: ToolContext,
  effort?: string,
): Promise<DispatchResult | null> {
  const input: ZenInput[] = messages.map((item) => ({
    role: item.role,
    content: item.content,
  }));
  const traces: ToolTrace[] = [];
  const thinkingChunks: string[] = [];
  const catalog = openaiTools(ctx.skills ?? [], ctx);
  const tools = zenResponsesTools(catalog);
  const usage = blankUsage();
  const started = Date.now();
  let lastCalls: Extract<ZenInput, { type: "function_call" }>[] = [];
  let lastText = "";
  let lastFailureKind: LlmFailureKind | undefined;
  const looped = await runAgentLoop({
    toolCtx: ctx,
    traces,
    thinkingChunks,
    nullIfNoTraces: true,
    ask: async ({ wrap, wrapPrompt, steer }) => {
      lastFailureKind = undefined;
      if (wrapPrompt) input.push({ role: "user", content: wrapPrompt });
      if (steer) input.push({ role: "user", content: steer });
      const extra =
        estimateSendTokens(system) +
        estimateSendTokens(JSON.stringify(tools)) +
        2048;
      const fitted = fitSendWithUsage(input, extra, {
        wrap,
        roomId: ctx.roomId,
        contextWindow: target.contextWindow,
      });
      if (fitted.length !== input.length || fitted[0] !== input[0]) {
        input.splice(0, input.length, ...fitted);
      }
      const idle = startStreamIdle(STREAM_IDLE_TIMEOUT_MS, roundSignal(ctx));
      try {
        const response = await withTransientRetries(
          async () => {
            throwIfAborted(ctx);
            idle.bump();
            const res = await postZenResponses(
              target,
              {
                model: target.model,
                instructions: system,
                input,
                ...(wrap ? {} : { tools, tool_choice: "auto" }),
                ...reasoningPayload(target.providerId, target.baseUrl, effort),
              },
              idle.signal,
            );
            if (res.ok) return res;
            if (res.status === 429 || res.status >= 500) {
              throw new LlmHttpError(
                res.status,
                parseRetryAfterMs(res.headers.get("retry-after")),
              );
            }
            return res;
          },
          {
            signal: ctx.signal,
            onRetry: () => {
              emitProgress(ctx, traces, "連線中斷，重試中…");
            },
          },
        );
        idle.bump();
        if (!response.ok) {
          const errBody = await response.text().catch(() => "");
          lastFailureKind = classifyHttpFailure(response.status, errBody);
          return {
            calls: [],
            text: `模型請求失敗：HTTP ${response.status}`,
            thinking: "",
          };
        }
        const data = (await response.json()) as {
          output?: Record<string, unknown>[];
          status?: string;
          incomplete_details?: { reason?: string };
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            total_tokens?: number;
            input_tokens_details?: { cached_tokens?: number };
          };
        };
        const roundUsage = fromOpenAiUsage({
          prompt_tokens: data.usage?.input_tokens,
          completion_tokens: data.usage?.output_tokens,
          total_tokens: data.usage?.total_tokens,
          prompt_tokens_details: {
            cached_tokens: data.usage?.input_tokens_details?.cached_tokens,
          },
        });
        addUsage(usage, roundUsage);
        noteProviderUsage(ctx.roomId, input, roundUsage);
        lastCalls = [];
        const truncated =
          data.status === "incomplete" ||
          data.incomplete_details?.reason === "max_output_tokens";
        const calls: { id: string; name: string; args: Record<string, unknown> }[] =
          [];
        for (const item of data.output ?? []) {
          if (item?.type !== "function_call") continue;
          const callId = String(item.call_id || item.id || "");
          const name = String(item.name || "");
          if (!callId || !name) continue;
          lastCalls.push({
            type: "function_call",
            call_id: callId,
            name,
            arguments: String(item.arguments || "{}"),
          });
          calls.push({
            id: callId,
            name,
            args: parseToolArgs(String(item.arguments || "{}"), truncated),
          });
        }
        lastText = extractResponsesText(data as Record<string, unknown>) ?? "";
        return {
          calls,
          text: lastText,
          thinking: "",
        };
      } catch (err) {
        if (idle.timedOut() && !ctx.signal?.aborted) {
          lastFailureKind = "transient";
          return {
            calls: [],
            text: new StreamIdleError(STREAM_IDLE_TIMEOUT_MS).message,
            thinking: "",
          };
        }
        throw err;
      } finally {
        idle.dispose();
      }
    },
    onRetry: (late) => {
      if (lastCalls.length) {
        for (const call of lastCalls) input.push(call);
      } else if (lastText.trim()) {
        input.push({ role: "assistant", content: lastText });
      }
      input.push({ role: "user", content: late });
    },
    onTools: (calls, outcomes) => {
      for (let i = 0; i < calls.length; i++) {
        const raw = lastCalls[i];
        if (raw) input.push(raw);
        else {
          input.push({
            type: "function_call",
            call_id: calls[i].id,
            name: calls[i].name,
            arguments: JSON.stringify(calls[i].args ?? {}),
          });
        }
        input.push({
          type: "function_call_output",
          call_id: calls[i].id,
          output: outcomes[i]?.text ?? "",
        });
      }
    },
  });
  if (!looped) return null;
  return {
    text: looped.text,
    traces: looped.traces,
    thinking: looped.thinking,
    beats: looped.beats,
    usage: withDuration(usage, started),
    ...(lastFailureKind ? { failureKind: lastFailureKind } : {}),
  };
}

export async function completeCodex(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
): Promise<string | null> {
  const accountId =
    target.accountId || chatgptAccountId(target.apiKey) || "";
  if (!accountId) return null;
  const url = `${target.baseUrl.replace(/\/+$/, "")}/codex/responses`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${target.apiKey}`,
    "chatgpt-account-id": accountId,
    "content-type": "application/json",
    accept: "application/json",
    "OpenAI-Beta": "responses=experimental",
    originator: "guild",
  };
  const input = messages.map((item) => ({
    role: item.role,
    content: item.content,
  }));
  const body = {
    model: target.model,
    stream: false,
    store: false,
    instructions: system,
    input,
  };
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(STREAM_IDLE_TIMEOUT_MS),
  });
  if (response.ok) {
    const data = (await response.json()) as Record<string, unknown>;
    return extractResponsesText(data);
  }
  headers.accept = "text/event-stream";
  const streamed = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, stream: true }),
    signal: AbortSignal.timeout(STREAM_IDLE_TIMEOUT_MS),
  });
  if (!streamed.ok || !streamed.body) return null;
  return readSseText(streamed);
}

function extractResponsesText(data: Record<string, unknown>): string | null {
  const buckets = [data.output, (data.response as Record<string, unknown> | undefined)?.output];
  for (const output of buckets) {
    if (!Array.isArray(output)) continue;
    const parts: string[] = [];
    for (const item of output) {
      if (!item || typeof item !== "object") continue;
      const content = (item as { content?: unknown }).content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        const rec = part as { type?: string; text?: string };
        if ((rec.type === "output_text" || rec.type === "text") && rec.text) {
          parts.push(rec.text);
        }
      }
    }
    if (parts.length) return parts.join("").trim();
  }
  const text = data.output_text;
  return typeof text === "string" ? text.trim() : null;
}

async function readSseText(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  const consumeLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") return;
    try {
      const event = JSON.parse(raw) as {
        type?: string;
        delta?: string;
        text?: string;
      };
      if (typeof event.delta === "string") text += event.delta;
      else if (event.type === "response.output_text.delta" && event.text) {
        text += event.text;
      }
    } catch {
      /* ignore */
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer) {
          for (const line of buffer.split("\n")) consumeLine(line);
        }
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n");
      buffer = chunks.pop() ?? "";
      for (const line of chunks) consumeLine(line);
    }
  } finally {
    reader.releaseLock();
  }
  return text.trim() || null;
}

function chatgptAccountId(accessToken: string): string | null {
  try {
    const parts = accessToken.split(".");
    if (parts.length < 2) return null;
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const auth = payload["https://api.openai.com/auth"];
    if (auth && typeof auth === "object") {
      const id = (auth as Record<string, unknown>).chatgpt_account_id;
      if (typeof id === "string" && id) return id;
    }
  } catch {
    return null;
  }
  return null;
}
