import type { AuxRole, ChatUsage, ModelRef } from "@guild/protocol";
import { isFreeProvider, freeWireModel } from "../free-model.ts";
import {
  completeFreebuffChat,
  formatFreebuffError,
  isWebBridgeTarget,
  type FreebuffLeaseParts,
} from "../freebuff-chat.ts";
import type { LoopBeat } from "../harness.ts";
import {
  OAUTH_PICKER_IDS,
  completeOAuth,
  formatOAuthError,
} from "../oauth.ts";
import { clampEffort, resolveReasoning } from "../reasoning-catalog.ts";
import {
  GROUP_PROVIDER_ID,
  isRouteFailure,
  noteRouteRest,
  noteRouteSuccess,
  planRouteSteps,
  readRouteState,
} from "../route-group.ts";
import type { SkillRef, ToolContext, ToolTrace } from "../tools.ts";
import { dispatchComplete } from "./adapters.ts";
import { readModelsFile, resolveApiKey } from "./models-store.ts";
import { resolveLlm } from "./resolve.ts";
import { CONFIGURABLE_AUX } from "./types.ts";

async function completeResolved(
  input: {
    dataDir: string;
    env?: NodeJS.ProcessEnv;
    system: string;
    messages: { role: "user" | "assistant"; content: string }[];
    temperature?: number;
    role?: AuxRole | "chat";
    prefer?: ModelRef | null;
    /** Per-turn effort when the seat did not pin reasoning. Lane only, not a new fuse. */
    laneEffort?: string;
    tools?: boolean;
    /** Force low/minimal effort (classifier seat never thinks). */
    fast?: boolean;
    skills?: SkillRef[];
    toolCtx?: ToolContext;
    lease?: FreebuffLeaseParts;
  },
  keyOverride?: string,
): Promise<{
  text: string;
  provider: string;
  model: string;
  traces: ToolTrace[];
  thinking: string;
  beats?: LoopBeat[];
  usage?: ChatUsage;
} | null> {
  const env = input.env ?? process.env;
  const target = resolveLlm(input.dataDir, env, input.role, input.prefer);
  if (!target) return null;
  if (keyOverride) target.apiKey = keyOverride;
  const useTools = input.tools ?? input.role === "chat";
  const toolCtx: ToolContext = input.toolCtx ?? {
    skills: input.skills,
    dataDir: input.dataDir,
    env,
    spawnDepth: 0,
    allowWrite: true,
  };
  const file = readModelsFile(input.dataDir);
  const stored = file.providers[target.providerId]?.models.find(
    (model) => model.id === target.model,
  )?.reasoning;
  const fast = Boolean(file.fast) || Boolean(input.fast) || input.role === "classifier";
  const effort = clampEffort(
    fast
      ? "low"
      : input.prefer?.reasoning || input.laneEffort || file.reasoning,
    resolveReasoning(target.providerId, target.model, target.baseUrl, stored),
    fast,
  );
  if (isWebBridgeTarget(target)) {
    try {
      return await completeFreebuffChat({
        dataDir: input.dataDir,
        target,
        system: input.system,
        messages: input.messages,
        toolCtx,
        signal: toolCtx.signal,
        lease: input.lease,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      return {
        text: formatFreebuffError(error),
        provider: target.providerId,
        model: target.model,
        traces: toolCtx.traces ?? [],
        thinking: "",
        usage: { provider: target.providerId, model: target.model },
      };
    }
  }
  if (OAUTH_PICKER_IDS.has(target.providerId)) {
    try {
      return await completeOAuth({
        dataDir: input.dataDir,
        pickerId: target.providerId,
        model: target.model,
        system: input.system,
        messages: input.messages,
        temperature: input.temperature ?? 0.4,
        reasoning: effort,
        tools: useTools,
        skills: input.skills,
        toolCtx,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      const message = error instanceof Error ? error.message : String(error);
      return {
        text: formatOAuthError(
          target.providerId.replace(/-oauth$/, ""),
          message,
        ),
        provider: target.providerId,
        model: target.model,
        traces: toolCtx.traces ?? [],
        thinking: "",
        usage: { provider: target.providerId, model: target.model },
      };
    }
  }
  try {
    const wire = isFreeProvider(target.providerId)
      ? { ...target, model: freeWireModel(target.providerId, target.model) }
      : target;
    const done = await dispatchComplete(
      wire,
      input.system,
      input.messages,
      input.temperature ?? 0.4,
      useTools,
      toolCtx,
      effort,
    );
    if (!done) return null;
    return {
      text: done.text,
      provider: target.providerId,
      model: target.model,
      traces: done.traces,
      thinking: done.thinking,
      ...(done.beats ? { beats: done.beats } : {}),
      usage: {
        ...(done.usage ?? {}),
        provider: target.providerId,
        model: target.model,
      },
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    const traces = toolCtx.traces ?? [];
    const message = error instanceof Error ? error.message : String(error);
    const label =
      target.transport === "commandcode"
        ? "Command Code"
        : target.transport === "antigravity"
          ? "Antigravity"
          : "";
    if (!traces.length && !label) {
      return {
        text: `模型請求失敗：${message}`,
        provider: target.providerId,
        model: target.model,
        traces,
        thinking: "",
        usage: { provider: target.providerId, model: target.model },
      };
    }
    return {
      text: label ? `模型請求失敗：${label}: ${message}` : `模型請求失敗：${message}`,
      provider: target.providerId,
      model: target.model,
      traces,
      thinking: "",
      usage: { provider: target.providerId, model: target.model },
    };
  }
}

type LlmResult = Awaited<ReturnType<typeof completeResolved>>;

export async function llmComplete(input: {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  temperature?: number;
  role?: AuxRole | "chat";
  prefer?: ModelRef | null;
  laneEffort?: string;
  tools?: boolean;
  fast?: boolean;
  skills?: SkillRef[];
  toolCtx?: ToolContext;
  lease?: FreebuffLeaseParts;
}): Promise<LlmResult> {
  const env = input.env ?? process.env;
  const file = readModelsFile(input.dataDir);
  const selected =
    input.prefer ??
    (input.role && CONFIGURABLE_AUX.has(input.role as AuxRole)
      ? file.aux?.[input.role as AuxRole]
      : undefined) ??
    file.default;
  const steps = selected?.provider
    ? planRouteSteps({
        file,
        state: readRouteState(input.dataDir),
        ref: selected,
        roomId: input.toolCtx?.roomId,
        resolveKey: (raw) => resolveApiKey(raw, env),
      })
    : [];
  const failover = steps.length > 1 || selected?.provider === GROUP_PROVIDER_ID;
  if (failover) {
    let last: LlmResult = null;
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]!;
      try {
        const done = await completeResolved({ ...input, prefer: step.ref }, step.apiKey);
        if (!done) continue;
        const failed = isRouteFailure(done.text, done.traces);
        if (failed && index < steps.length - 1) {
          noteRouteRest(input.dataDir, step.slot);
          last = done;
          continue;
        }
        if (!failed) {
          noteRouteSuccess(
            input.dataDir,
            step,
            input.toolCtx?.roomId,
            step.groupId ? (file.groups?.[step.groupId]?.members.length ?? 0) : 0,
          );
        }
        return done;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        noteRouteRest(input.dataDir, step.slot);
        const message = error instanceof Error ? error.message : String(error);
        last = {
          text: `模型請求失敗：${message}`,
          provider: step.ref.provider,
          model: step.ref.model,
          traces: input.toolCtx?.traces ?? [],
          thinking: "",
          usage: { provider: step.ref.provider, model: step.ref.model },
        };
      }
    }
    if (last || selected?.provider === GROUP_PROVIDER_ID) return last;
  }
  return completeResolved(input);
}
