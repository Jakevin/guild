import type { AuxRole, ModelRef } from "@guild/protocol";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ANTIGRAVITY_PICKER_ID,
  antigravityStatus,
  isAntigravityProvider,
  isAgyReady,
  routeId,
} from "../antigravity.ts";
import {
  COMMANDCODE_PICKER_ID,
  COMMANDCODE_PROVIDER_API_BASE,
  apiForModelId,
  commandCodeRequestHeaders,
  commandCodeStatus,
  isCommandCodeProvider,
  resolveCommandCodeAuth,
} from "../commandcode.ts";
import {
  FREE_MODEL_ID,
  FREE_PROVIDER_ID,
  isFreeProvider,
} from "../free-model.ts";
import {
  FREEBUFF_CHAT_DEFAULT_MODEL,
  FREEBUFF_CHAT_PICKER_ID,
  WEB_BRIDGE_PICKER_IDS,
  sessionUsable,
} from "../freebuff-chat.ts";
import {
  listSubscriptions,
  storedAccessToken,
  subscriptionByPicker,
} from "../oauth.ts";
import {
  OPENCODE_FREE_PROVIDER_ID,
  isKeylessProvider,
} from "../opencode-free.ts";
import { GROUP_PROVIDER_ID, planRouteSteps, readRouteState } from "../route-group.ts";
import { readModelsFile, resolveApiKey } from "./models-store.ts";
import { CONFIGURABLE_AUX, type LlmTarget } from "./types.ts";

function oauthTarget(
  dataDir: string,
  providerId: string,
  modelId?: string,
): LlmTarget | null {
  const sub = subscriptionByPicker(providerId);
  if (!sub) return null;
  if (!storedAccessToken(dataDir, sub.id)) return null;
  const model =
    modelId ||
    listSubscriptions(dataDir).find((item) => item.id === sub.id)?.models[0]
      ?.id ||
    "";
  if (!model) return null;
  return {
    providerId,
    model,
    baseUrl: "pi-ai",
    apiKey: "oauth",
    api: "openai-completions",
  };
}

function isChatRole(role?: AuxRole | "chat"): boolean {
  return role == null || role === "chat";
}

function envFallback(env: NodeJS.ProcessEnv): LlmTarget | null {
  if (env.XAI_API_KEY) {
    return {
      providerId: "xai",
      model: env.XAI_MODEL ?? "grok-4-fast",
      baseUrl: (env.XAI_API_URL ?? "https://api.x.ai/v1").replace(
        /\/chat\/completions$/,
        "",
      ),
      apiKey: env.XAI_API_KEY,
      api: "openai-completions",
    };
  }
  if (env.OPENAI_API_KEY) {
    return {
      providerId: "openai",
      model: env.OPENAI_MODEL ?? "gpt-4.1-mini",
      baseUrl: (env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(
        /\/chat\/completions$/,
        "",
      ),
      apiKey: env.OPENAI_API_KEY,
      api: "openai-completions",
    };
  }
  return null;
}

export function resolveLlm(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  role?: AuxRole | "chat",
  prefer?: ModelRef | null,
): LlmTarget | null {
  const file = readModelsFile(dataDir);
  const selected: ModelRef | null | undefined =
    prefer ??
    (role && CONFIGURABLE_AUX.has(role as AuxRole)
      ? file.aux?.[role as AuxRole]
      : undefined) ??
    file.default;
  const tryProvider = (
    id: string,
    modelId: string | undefined,
    callSite: "selected" | "fallback",
  ): LlmTarget | null => {
    const providerId = isFreeProvider(id)
      ? FREE_PROVIDER_ID
      : isKeylessProvider(id)
        ? OPENCODE_FREE_PROVIDER_ID
        : id;
    if (WEB_BRIDGE_PICKER_IDS.has(id) || WEB_BRIDGE_PICKER_IDS.has(providerId)) {
      if (!isChatRole(role)) return null;
      if (callSite !== "selected") return null;
      return {
        providerId: FREEBUFF_CHAT_PICKER_ID,
        model: modelId || FREEBUFF_CHAT_DEFAULT_MODEL,
        baseUrl: "freebuff-chat",
        apiKey: "session",
        api: "openai-completions",
        transport: "web-bridge",
        sessionReady: sessionUsable(dataDir),
      };
    }
    if (isAntigravityProvider(id) || isAntigravityProvider(providerId)) {
      if (!isChatRole(role)) return null;
      if (!isAgyReady()) return null;
      const model =
        modelId ||
        antigravityStatus(dataDir).models[0]?.id ||
        ANTIGRAVITY_DEFAULT_MODEL;
      return {
        providerId: ANTIGRAVITY_PICKER_ID,
        model: routeId(model),
        baseUrl: "agy",
        apiKey: "agy",
        api: "openai-completions",
        transport: "antigravity",
      };
    }
    if (isCommandCodeProvider(id) || isCommandCodeProvider(providerId)) {
      const auth = resolveCommandCodeAuth(dataDir, env);
      if (!auth.token) return null;
      const model =
        modelId ||
        commandCodeStatus(dataDir, env).models[0]?.id ||
        "deepseek/deepseek-v4-flash";
      const api = apiForModelId(model);
      return {
        providerId: COMMANDCODE_PICKER_ID,
        model,
        baseUrl: COMMANDCODE_PROVIDER_API_BASE,
        apiKey: auth.token,
        api,
        transport: "commandcode",
        headers: commandCodeRequestHeaders(auth.token),
      };
    }
    const oauth = oauthTarget(dataDir, id, modelId);
    if (oauth) return oauth;
    const provider = file.providers[providerId];
    if (!provider) return null;
    const apiKey = resolveApiKey(provider.apiKey, env);
    if (!apiKey && !isKeylessProvider(providerId) && !isFreeProvider(providerId)) {
      return null;
    }
    const model = isFreeProvider(providerId)
      ? FREE_MODEL_ID
      : modelId || provider.models[0]?.id || "";
    if (!model) return null;
    return {
      providerId,
      model,
      baseUrl: provider.baseUrl.replace(/\/+$/, ""),
      apiKey,
      api: provider.api,
    };
  };
  if (selected?.provider === GROUP_PROVIDER_ID) {
    const steps = planRouteSteps({
      file,
      state: readRouteState(dataDir),
      ref: selected,
      resolveKey: (raw) => resolveApiKey(raw, env),
    });
    for (const step of steps) {
      const hit = tryProvider(step.ref.provider, step.ref.model, "selected");
      if (!hit) continue;
      if (step.apiKey) hit.apiKey = step.apiKey;
      return hit;
    }
    return null;
  }
  if (selected?.provider) {
    if (isAntigravityProvider(selected.provider) && !isAgyReady()) return null;
    const hit = tryProvider(selected.provider, selected.model, "selected");
    if (hit) return hit;
  }
  if (file.default?.provider) {
    const hit = tryProvider(file.default.provider, file.default.model, "fallback");
    if (hit) return hit;
  }
  for (const id of Object.keys(file.providers)) {
    const hit = tryProvider(id, undefined, "fallback");
    if (hit) return hit;
  }
  return envFallback(env);
}
