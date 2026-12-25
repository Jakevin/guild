import {
  contentText,
  type Api,
  type AssistantMessage,
  type Message,
  type Model,
  type MutableModels,
  type ThinkingLevel,
} from "@earendil-works/pi-ai";
import type { ChatUsage } from "@guild/protocol";
import { runAgentLoop, type LoopBeat } from "../harness.ts";
import { estimateSendTokens, fitSendWithUsage } from "../send-budget.ts";
import {
  emitProgress,
  guildTools,
  roundSignal,
  TOOL_LOOP_EXHAUSTED,
  type SkillRef,
  type ToolContext,
  type ToolTrace,
} from "../tools.ts";
import {
  addUsage,
  blankUsage,
  fromPiUsage,
  promptTokensOf,
  withDuration,
} from "../usage.ts";
import { noteProviderUsage } from "../usage-anchor.ts";
import { classifyLlmFailureError } from "../route-group.ts";
import {
  openCopilotAutoSession,
  piModels,
  refreshCodexCatalog,
  refreshCopilotCatalog,
  refreshRadiusCatalog,
  refreshXaiCatalog,
} from "./models.ts";
import {
  copilotAllowedIds,
  copilotAutoOnly,
  copilotIdeHeaders,
  copilotModelForId,
} from "./providers/copilot.ts";
import { grokCliHeaders } from "./providers/xai.ts";
import { subscriptionByPicker } from "./registry.ts";

export function formatOAuthError(provider: string, message?: string): string {
  const text = (message ?? "").trim();
  if (
    /^模型請求/.test(text) ||
    text.includes("不是訂閱失效") ||
    text.includes("登入已失效") ||
    text.includes("這個 GitHub Copilot 帳號不支援")
  ) {
    return text.replace(/^模型請求失敗：/, "");
  }
  if (/terminated|timed?\s*out|timeout|aborted/i.test(text)) {
    return "模型請求逾時，多半是思考或工具跑太久，不是訂閱失效。再送一次即可。";
  }
  if (/401|unauthorized|invalid.?token|not logged in/i.test(text)) {
    return "登入已失效，請到模型頁重新連接。";
  }
  if (
    (provider === "github-copilot" || /github/.test(provider)) &&
    /model_not_supported|not supported/i.test(text)
  ) {
    return "這個 GitHub Copilot 帳號不支援指定模型。免費／學生方案只能用 Auto，到模型頁選 Auto。";
  }
  if (provider === "xai" && /426|outdated/i.test(text)) {
    return "Grok CLI 被判定過舊。請執行 grok update。";
  }
  if (
    provider === "xai" &&
    /402|credits|Grok subscription|spending-limit/i.test(text)
  ) {
    return (
      "Grok 訂閱走 grok.com CLI（SuperGrok / X Premium+），不是 console.x.ai 的 API 點數。" +
      (text ? ` 原文：${text}` : "")
    );
  }
  return text ? `模型請求失敗：${text}` : "模型請求失敗";
}

/** ChatGPT Codex and Copilot reasoning/Auto reject `temperature`. */
export function oauthOmitsTemperature(input: {
  provider: string;
  modelReasoning?: boolean;
  copilotSession?: boolean;
}): boolean {
  if (input.copilotSession) return true;
  if (input.provider === "openai-codex") return true;
  if (input.provider === "github-copilot" && input.modelReasoning) return true;
  return false;
}

function thinkingText(message: AssistantMessage | undefined): string {
  if (!message) return "";
  return message.content
    .filter(
      (part): part is Extract<typeof part, { type: "thinking" }> =>
        part.type === "thinking",
    )
    .map((part) => part.thinking)
    .join("\n")
    .trim();
}

/**
 * Codex `DEFAULT_STREAM_IDLE_TIMEOUT_MS`. No tokens on the stream — not a
 * wall clock on the whole turn. Do not pass this as Pi `timeoutMs` for xAI:
 * OpenAI-completions maps that to the SDK request timeout and kills thinking.
 */
export const STREAM_IDLE_TIMEOUT_MS = 300_000;
const MAX_RETRY_AFTER_MS = 30_000;
const DEFAULT_RETRY_BASE_MS = 250;
const DEFAULT_RETRY_MAX_MS = 10_000;

export class LlmHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  constructor(status: number, retryAfterMs?: number, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = "LlmHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function parseRetryAfterMs(
  header: string | null | undefined,
  now = Date.now(),
): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - now;
    if (delta >= 0) return Math.min(MAX_RETRY_AFTER_MS, Math.round(delta));
  }
  return undefined;
}

const TRANSIENT_ERROR_RE =
  /\b(?:econnreset|econnrefused|etimedout|enotfound|eai_again)\b|fetch failed|\bsocket\b|\bnetwork\b|empty reply|\bHTTP\s+(?:429|5\d\d)\b|\b(?:429|500|502|503|504|529)\b/i;

export function isTransientLlmError(err: unknown): boolean {
  if (err instanceof StreamIdleError) return false;
  if (err instanceof Error && err.name === "AbortError") return false;
  if (classifyLlmFailureError(err) === "content_filter") return false;
  if (err instanceof LlmHttpError) {
    return err.status === 429 || (err.status >= 500 && err.status <= 599);
  }
  const status =
    err && typeof err === "object" && typeof (err as { status?: unknown }).status === "number"
      ? (err as { status: number }).status
      : undefined;
  if (status != null) {
    return status === 429 || (status >= 500 && status <= 599);
  }
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return TRANSIENT_ERROR_RE.test(text);
}

function retryAfterFromError(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const raw = (err as { retryAfterMs?: unknown }).retryAfterMs;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(raw));
  }
  return undefined;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(userAborted(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(userAborted(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function withTransientRetries<T>(
  run: () => Promise<T>,
  opts: {
    signal?: AbortSignal;
    attempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    jitter?: boolean;
    onRetry?: (attempt: number, err: unknown, delayMs: number) => void;
  } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? DEFAULT_RETRY_BASE_MS;
  const maxDelayMs = opts.maxDelayMs ?? DEFAULT_RETRY_MAX_MS;
  const jitter = opts.jitter ?? true;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    if (opts.signal?.aborted) {
      throw userAborted(opts.signal);
    }
    try {
      return await run();
    } catch (err) {
      last = err;
      if (err instanceof Error && err.name === "AbortError") throw err;
      if (opts.signal?.aborted) throw err;
      if (!isTransientLlmError(err) || i === attempts - 1) throw err;
      const retryAfter = retryAfterFromError(err);
      const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** i);
      const delayMs =
        retryAfter != null
          ? Math.min(opts.maxDelayMs ?? MAX_RETRY_AFTER_MS, retryAfter)
          : jitter
            ? Math.round(backoff * (0.5 + Math.random() * 0.5))
            : backoff;
      opts.onRetry?.(i + 1, err, delayMs);
      await sleepAbortable(delayMs, opts.signal);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

export class StreamIdleError extends Error {
  readonly idleMs: number;
  constructor(idleMs: number) {
    super(
      `stream idle: no tokens for ${Math.round(idleMs / 1000)}s (Codex-style; not a turn wall clock). Resend or switch models.`,
    );
    this.name = "StreamIdleError";
    this.idleMs = idleMs;
  }
}

export function startStreamIdle(
  idleMs: number,
  parent?: AbortSignal,
): {
  signal: AbortSignal;
  bump: () => void;
  dispose: () => void;
  timedOut: () => boolean;
} {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const fire = () => {
    if (timedOut || ctrl.signal.aborted) return;
    timedOut = true;
    ctrl.abort();
  };
  const bump = () => {
    if (timedOut || parent?.aborted) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(fire, idleMs);
  };
  const onParent = () => {
    if (timer) clearTimeout(timer);
    ctrl.abort();
  };
  if (parent?.aborted) {
    ctrl.abort();
  } else {
    parent?.addEventListener("abort", onParent, { once: true });
  }
  bump();
  return {
    signal: ctrl.signal,
    bump,
    dispose: () => {
      if (timer) clearTimeout(timer);
      parent?.removeEventListener("abort", onParent);
    },
    timedOut: () => timedOut,
  };
}

function userAborted(_signal?: AbortSignal): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

/** Pi streamSimple: Think chips only from thinking_delta, not a planted placeholder. */
async function streamOAuthMessage(
  models: MutableModels,
  model: Model<Api>,
  context: Parameters<MutableModels["streamSimple"]>[1],
  options: Parameters<MutableModels["streamSimple"]>[2],
  toolCtx: ToolContext,
  traces: ToolTrace[],
): Promise<AssistantMessage> {
  const idle = startStreamIdle(STREAM_IDLE_TIMEOUT_MS, options?.signal);
  const stream = models.streamSimple(model, context, {
    ...options,
    signal: idle.signal,
  });
  let lastEmit = 0;
  const flush = (partial: AssistantMessage | undefined, force: boolean) => {
    const think = thinkingText(partial);
    if (!think) return;
    const now = Date.now();
    if (!force && now - lastEmit < 120) return;
    lastEmit = now;
    emitProgress(toolCtx, traces, think);
  };
  const failIfIdle = (): never => {
    if (options?.signal?.aborted) throw userAborted(options.signal);
    throw new StreamIdleError(STREAM_IDLE_TIMEOUT_MS);
  };
  try {
    for await (const event of stream) {
      idle.bump();
      if (event.type === "thinking_start" || event.type === "thinking_delta") {
        flush(event.partial, event.type === "thinking_start");
      } else if (event.type === "thinking_end") {
        flush(event.partial, true);
      } else if (event.type === "done") {
        flush(event.message, true);
        return event.message;
      } else if (event.type === "error") {
        if (idle.timedOut() || options?.signal?.aborted) failIfIdle();
        return event.error;
      }
    }
    if (idle.timedOut() || options?.signal?.aborted) failIfIdle();
    return stream.result();
  } catch (err) {
    if (err instanceof StreamIdleError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      if (options?.signal?.aborted) throw err;
      if (idle.timedOut()) throw new StreamIdleError(STREAM_IDLE_TIMEOUT_MS);
    }
    if (idle.timedOut() && !(options?.signal?.aborted)) {
      throw new StreamIdleError(STREAM_IDLE_TIMEOUT_MS);
    }
    throw err;
  } finally {
    idle.dispose();
  }
}

function abortWhen(signal?: AbortSignal): { promise: Promise<never>; cleanup: () => void } {
  let cleanup = () => {};
  const promise = new Promise<never>((_, reject) => {
    const fail = () => {
      const err = new Error("aborted");
      err.name = "AbortError";
      reject(err);
    };
    if (!signal) return;
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener("abort", fail, { once: true });
    cleanup = () => signal.removeEventListener("abort", fail);
  });
  return { promise, cleanup };
}

export async function completeOAuth(input: {
  dataDir: string;
  pickerId: string;
  model: string;
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  temperature?: number;
  reasoning?: string;
  tools?: boolean;
  skills?: SkillRef[];
  toolCtx?: ToolContext;
}): Promise<{
  text: string;
  provider: string;
  model: string;
  traces: ToolTrace[];
  thinking: string;
  usage: ChatUsage;
}> {
  const sub = subscriptionByPicker(input.pickerId);
  if (!sub) throw new Error(`unknown oauth provider ${input.pickerId}`);
  const models = piModels(input.dataDir);
  let modelId = input.model;
  let copilotSessionToken = "";
  if (sub.id === "radius") {
    await refreshRadiusCatalog(input.dataDir, true);
  }
  if (sub.id === "xai") {
    await refreshXaiCatalog(input.dataDir);
  }
  if (sub.id === "openai-codex") {
    await refreshCodexCatalog(input.dataDir);
  }
  if (sub.id === "github-copilot") {
    await refreshCopilotCatalog(input.dataDir);
    const autoOnly = copilotAutoOnly(input.dataDir);
    if (autoOnly || modelId === "auto") {
      const session = await openCopilotAutoSession(input.dataDir);
      modelId = session.selectedModel;
      copilotSessionToken = session.sessionToken;
    } else {
      const allowed = copilotAllowedIds(input.dataDir);
      if (allowed && !allowed.includes(modelId)) {
        throw new Error(
          `這個 GitHub Copilot 帳號不支援 ${modelId}。免費／學生方案請選 Auto。`,
        );
      }
    }
  }
  const model =
    sub.id === "github-copilot"
      ? copilotModelForId(models, modelId)
      : models.getModel(sub.id, modelId);
  if (!model) throw new Error(`${sub.id} has no model ${modelId}`);
  const auth = await models.checkAuth(sub.id);
  if (!auth) {
    throw new Error(`${sub.name} is not logged in`);
  }
  const now = Date.now();
  const transcript: Message[] = input.messages.map((item) =>
    item.role === "user"
      ? { role: "user" as const, content: item.content, timestamp: now }
      : stubAssistant(model, item.content, now),
  );
  const useTools = Boolean(input.tools);
  const omitTemperature = oauthOmitsTemperature({
    provider: sub.id,
    modelReasoning: Boolean(model.reasoning),
    copilotSession: Boolean(copilotSessionToken),
  });
  const options: {
    temperature?: number;
    reasoning?: ThinkingLevel;
    signal?: AbortSignal;
    transformHeaders?: (
      headers: Record<string, string | null>,
    ) => Record<string, string | null>;
    onPayload?: (payload: unknown) => unknown;
  } = {
    temperature: omitTemperature ? undefined : (input.temperature ?? 0.4),
    reasoning: input.reasoning as ThinkingLevel | undefined,
  };
  if (sub.id === "xai" || sub.id === "github-copilot") {
    options.transformHeaders = (headers) => ({
      ...headers,
      ...(sub.id === "xai" ? grokCliHeaders() : {}),
      ...(sub.id === "github-copilot"
        ? copilotIdeHeaders(copilotSessionToken || undefined)
        : {}),
    });
  }
  if (omitTemperature) {
    options.onPayload = (payload) => {
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return payload;
      }
      const next = { ...(payload as Record<string, unknown>) };
      delete next.temperature;
      return next;
    };
  }
  const traces: ToolTrace[] = [];
  const thinkingChunks: string[] = [];
  const usage = blankUsage();
  usage.provider = input.pickerId;
  usage.model = modelId;
  const started = Date.now();
  const finish = (
    text: string,
    beats?: LoopBeat[],
  ) => ({
    text,
    provider: input.pickerId,
    model: modelId,
    traces,
    thinking: thinkingChunks.join("\n\n"),
    ...(beats ? { beats } : {}),
    usage: withDuration(usage, started),
  });
  const toolCtx: ToolContext = input.toolCtx ?? {
    skills: input.skills,
    dataDir: input.dataDir,
    spawnDepth: 0,
    allowWrite: true,
  };
  options.signal = roundSignal(toolCtx);
  const tools = guildTools(input.skills ?? [], toolCtx);
  let lastResult: AssistantMessage | null = null;
  const looped = await runAgentLoop({
    toolCtx,
    traces,
    thinkingChunks,
    ask: async ({ wrap, wrapPrompt, steer }) => {
      if (wrapPrompt) {
        transcript.push({
          role: "user",
          content: wrapPrompt,
          timestamp: Date.now(),
        });
      }
      if (steer) {
        transcript.push({
          role: "user",
          content: steer,
          timestamp: Date.now(),
        });
      }
      const extra =
        estimateSendTokens(input.system) +
        estimateSendTokens(JSON.stringify(useTools ? tools : [])) +
        2048;
      const fitted = fitSendWithUsage(transcript, extra, {
        wrap,
        roomId: toolCtx.roomId,
        contextWindow: model.contextWindow,
      });
      if (fitted.length !== transcript.length || fitted[0] !== transcript[0]) {
        transcript.splice(0, transcript.length, ...fitted);
      }
      let result: AssistantMessage;
      try {
        result = await withTransientRetries(
          async () => {
            const abortGuard = abortWhen(options.signal);
            const got = await Promise.race([
              streamOAuthMessage(
                models,
                model,
                {
                  systemPrompt: input.system,
                  messages: transcript,
                  ...(useTools && !wrap ? { tools } : {}),
                },
                options,
                toolCtx,
                traces,
              ),
              abortGuard.promise,
            ]).finally(() => abortGuard.cleanup());
            if (got.stopReason === "aborted") {
              const err = new Error("aborted");
              err.name = "AbortError";
              throw err;
            }
            if (got.stopReason === "error") {
              throw new Error(
                formatOAuthError(sub.id, got.errorMessage) ||
                  `${sub.id} request failed`,
              );
            }
            const text = contentText(got.content).trim();
            const toolCalls =
              got.stopReason === "toolUse"
                ? got.content.filter(
                    (part): part is Extract<typeof part, { type: "toolCall" }> =>
                      part.type === "toolCall",
                  )
                : [];
            if (!toolCalls.length && !text && traces.length === 0) {
              throw new Error(`${sub.id} returned an empty reply`);
            }
            return got;
          },
          {
            signal: options.signal,
            onRetry: () => {
              emitProgress(
                toolCtx,
                traces,
                thinkingChunks.join("\n\n") || "連線中斷，重試中…",
              );
            },
          },
        );
      } catch (err) {
        if (err instanceof StreamIdleError) {
          return {
            calls: [],
            text: err.message,
            thinking: thinkingChunks.join("\n\n"),
          };
        }
        throw err;
      }
      if (result.stopReason === "aborted" || toolCtx.signal?.aborted || options.signal?.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      }
      if (result.stopReason === "error") {
        throw new Error(
          formatOAuthError(sub.id, result.errorMessage) ||
            `${sub.id} request failed`,
        );
      }
      const roundUsage = fromPiUsage(result.usage);
      addUsage(usage, roundUsage);
      noteProviderUsage(toolCtx.roomId, transcript, {
        input: promptTokensOf(roundUsage),
        output: roundUsage.output,
      });
      lastResult = result;
      const think = thinkingText(result);
      const calls =
        result.stopReason === "toolUse"
          ? result.content.filter(
              (part): part is Extract<typeof part, { type: "toolCall" }> =>
                part.type === "toolCall",
            )
          : [];
      const text = contentText(result.content).trim();
      if (!calls.length && !text && traces.length === 0) {
        throw new Error(`${sub.id} returned an empty reply`);
      }
      return {
        calls: calls.map((call) => ({
          id: call.id,
          name: call.name,
          args: (call.arguments ?? {}) as Record<string, unknown>,
        })),
        text,
        thinking: think,
      };
    },
    onRetry: (late) => {
      if (lastResult) transcript.push(lastResult);
      transcript.push({
        role: "user",
        content: late,
        timestamp: Date.now(),
      });
    },
    onTools: (calls, outcomes) => {
      if (lastResult) transcript.push(lastResult);
      for (let i = 0; i < calls.length; i++) {
        transcript.push({
          role: "toolResult",
          toolCallId: calls[i].id,
          toolName: calls[i].name,
          content: [{ type: "text", text: outcomes[i]?.text ?? "" }],
          isError: outcomes[i]?.isError,
          timestamp: Date.now(),
        });
      }
    },
  });
  if (!looped) return finish(TOOL_LOOP_EXHAUSTED);
  return finish(looped.text, looped.beats);
}

function stubAssistant(
  model: { api: AssistantMessage["api"]; provider: string; id: string },
  text: string,
  timestamp: number,
): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp,
  };
}
