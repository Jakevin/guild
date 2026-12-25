import { completeAntigravity } from "../antigravity-generate.ts";
import {
  CommandCodeUpgradeRequired,
  commandCodeUsesGenerate,
  isCommandCodeUpgradeRequired,
  markCommandCodeGenerate,
} from "../commandcode.ts";
import { completeCommandCodeGenerate } from "../commandcode-generate.ts";
import { runAgentLoop } from "../harness.ts";
import {
  LlmHttpError,
  STREAM_IDLE_TIMEOUT_MS,
  StreamIdleError,
  parseRetryAfterMs,
  startStreamIdle,
  withTransientRetries,
} from "../oauth.ts";
import { isKeylessProvider, usesZenResponses } from "../opencode-free.ts";
import { classifyHttpFailure, type LlmFailureKind } from "../route-group.ts";
import { estimateSendTokens, fitSendWithUsage } from "../send-budget.ts";
import {
  emitProgress,
  openaiTools,
  roundSignal,
  throwIfAborted,
  truncatedToolArgs,
  type ToolContext,
  type ToolTrace,
} from "../tools.ts";
import {
  addUsage,
  blankUsage,
  fromAnthropicUsage,
  promptTokensOf,
  withDuration,
} from "../usage.ts";
import { noteProviderUsage } from "../usage-anchor.ts";
import {
  completeCodex,
  completeOpenAi,
  completeOpenAiTools,
  completeZenResponses,
  completeZenResponsesTools,
  llmFetch,
} from "./stream-openai.ts";
import type { DispatchResult, LlmTarget } from "./types.ts";

function wrapText(text: string | null): DispatchResult | null {
  return text ? { text, traces: [], thinking: "" } : null;
}

function anthropicHeaders(target: LlmTarget): Record<string, string> {
  const oauth =
    target.providerId === "anthropic-oauth" ||
    target.apiKey.includes("sk-ant-oat");
  const headers: Record<string, string> = {
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
    ...(target.headers ?? {}),
  };
  if (oauth) {
    headers.authorization = `Bearer ${target.apiKey}`;
    headers["anthropic-beta"] = "claude-code-20250219,oauth-2025-04-20";
    headers["user-agent"] = "claude-cli/2.0.0";
    headers["x-app"] = "cli";
  } else if (!headers.authorization && !headers.Authorization) {
    headers["x-api-key"] = target.apiKey;
  }
  return headers;
}

async function completeAnthropicTools(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
  ctx: ToolContext,
  effort?: string,
): Promise<DispatchResult | null> {
  type Part =
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
    | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
  type Msg = { role: "user" | "assistant"; content: string | Part[] };
  const msgs: Msg[] = messages.map((item) => ({
    role: item.role,
    content: item.content,
  }));
  const tools = openaiTools(ctx.skills ?? [], ctx).map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters,
  }));
  const cachedTools = tools.map((tool, index) =>
    index === tools.length - 1
      ? { ...tool, cache_control: { type: "ephemeral" as const } }
      : tool,
  );
  const systemBlocks = system
    ? [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }]
    : undefined;
  const headers = anthropicHeaders(target);
  const traces: ToolTrace[] = [];
  const usage = blankUsage();
  const started = Date.now();
  let lastParts: Part[] = [];
  let lastFailureKind: LlmFailureKind | undefined;
  const looped = await runAgentLoop({
    toolCtx: ctx,
    traces,
    nullIfNoTraces: true,
    ask: async ({ wrap, wrapPrompt, steer }) => {
      lastFailureKind = undefined;
      if (wrapPrompt) msgs.push({ role: "user", content: wrapPrompt });
      if (steer) msgs.push({ role: "user", content: steer });
      const extra =
        estimateSendTokens(system) +
        estimateSendTokens(JSON.stringify(tools)) +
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
            const res = await llmFetch(target)(
              `${target.baseUrl.replace(/\/v1$/, "")}/v1/messages`,
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  model: target.model,
                  max_tokens: 16_384,
                  ...(systemBlocks ? { system: systemBlocks } : {}),
                  messages: msgs,
                  ...(wrap ? {} : { tools: cachedTools }),
                  ...(effort && effort !== "none" ? { output_config: { effort } } : {}),
                }),
                signal: idle.signal,
              },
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
          stop_reason?: string;
          content?: Part[];
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            cache_read_input_tokens?: number;
            cache_creation_input_tokens?: number;
          };
        };
        const parts = data.content ?? [];
        lastParts = parts;
        const roundUsage = fromAnthropicUsage(data.usage);
        addUsage(usage, roundUsage);
        noteProviderUsage(ctx.roomId, msgs, {
          input: promptTokensOf(roundUsage),
          output: roundUsage.output,
        });
        const truncated = data.stop_reason === "max_tokens";
        const uses = parts.filter(
          (part): part is Extract<Part, { type: "tool_use" }> =>
            part.type === "tool_use",
        );
        const textPart = parts.find((part) => part.type === "text");
        const body =
          textPart && textPart.type === "text" ? textPart.text.trim() : "";
        return {
          calls: uses.map((call) => ({
            id: call.id,
            name: call.name,
            args: truncated ? truncatedToolArgs() : (call.input ?? {}),
          })),
          text: body,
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
      if (lastParts.length) msgs.push({ role: "assistant", content: lastParts });
      msgs.push({ role: "user", content: late });
    },
    onTools: (calls, outcomes) => {
      if (lastParts.length) msgs.push({ role: "assistant", content: lastParts });
      msgs.push({
        role: "user",
        content: calls.map((call, i) => ({
          type: "tool_result" as const,
          tool_use_id: call.id,
          content: outcomes[i]?.text ?? "",
          is_error: outcomes[i]?.isError,
        })),
      });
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

async function completeAnthropic(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
): Promise<string | null> {
  const base = target.baseUrl.replace(/\/v1$/, "");
  const headers = anthropicHeaders(target);
  const response = await llmFetch(target)(`${base}/v1/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: target.model,
      max_tokens: 1024,
      system,
      messages,
    }),
    signal: AbortSignal.timeout(STREAM_IDLE_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const data = (await response.json()) as {
    content?: { type?: string; text?: string }[];
  };
  const text = data.content?.find((part) => part.type === "text")?.text;
  return text?.trim() || null;
}

async function commandCodeAwareFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status === 403) {
    let body: unknown;
    try {
      body = await res.clone().json();
    } catch {
      body = undefined;
    }
    if (isCommandCodeUpgradeRequired({ status: 403, body })) {
      throw new CommandCodeUpgradeRequired();
    }
  }
  return res;
}

async function completeCommandCode(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
  temperature: number,
  tools: boolean,
  ctx: ToolContext,
  effort?: string,
): Promise<DispatchResult | null> {
  if (commandCodeUsesGenerate(target.apiKey)) {
    return completeCommandCodeGenerate({
      apiKey: target.apiKey,
      model: target.model,
      system,
      messages,
      temperature,
      tools,
      ctx,
      contextWindow: target.contextWindow,
      effort,
    });
  }
  const viaProvider: LlmTarget = { ...target, fetch: commandCodeAwareFetch };
  try {
    if (target.api === "anthropic-messages") {
      return tools
        ? await completeAnthropicTools(viaProvider, system, messages, ctx, effort)
        : wrapText(await completeAnthropic(viaProvider, system, messages));
    }
    return tools
      ? await completeOpenAiTools(viaProvider, system, messages, temperature, ctx, effort)
      : wrapText(await completeOpenAi(viaProvider, system, messages, temperature, effort));
  } catch (error) {
    if (!(error instanceof CommandCodeUpgradeRequired)) throw error;
    markCommandCodeGenerate(target.apiKey);
    return completeCommandCodeGenerate({
      apiKey: target.apiKey,
      model: target.model,
      system,
      messages,
      temperature,
      tools,
      ctx,
      contextWindow: target.contextWindow,
      effort,
    });
  }
}

export async function dispatchComplete(
  target: LlmTarget,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
  temperature: number,
  tools: boolean,
  ctx: ToolContext,
  effort?: string,
): Promise<DispatchResult | null> {
  if (target.transport === "antigravity") {
    return completeAntigravity({
      model: target.model,
      system,
      messages,
      ctx,
    });
  }
  if (target.transport === "commandcode") {
    return completeCommandCode(target, system, messages, temperature, tools, ctx, effort);
  }
  if (isKeylessProvider(target.providerId) && usesZenResponses(target.model)) {
    return tools
      ? completeZenResponsesTools(target, system, messages, ctx, effort)
      : wrapText(await completeZenResponses(target, system, messages, effort));
  }
  if (target.api === "openai-responses") {
    const text = await completeCodex(target, system, messages);
    return text ? { text, traces: [], thinking: "" } : null;
  }
  if (target.api === "anthropic-messages") {
    return tools
      ? completeAnthropicTools(target, system, messages, ctx, effort)
      : wrapText(await completeAnthropic(target, system, messages));
  }
  return tools
    ? completeOpenAiTools(target, system, messages, temperature, ctx, effort)
    : wrapText(await completeOpenAi(target, system, messages, temperature, effort));
}
