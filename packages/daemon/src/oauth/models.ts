import { createModels, type MutableModels } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { StoreError } from "../errors.ts";
import {
  CATALOG_IDS,
  SUBSCRIPTIONS,
  subscriptionById,
  type ModelEntryLite,
  type OAuthStatus,
  type SubscriptionFlow,
} from "./registry.ts";
import {
  asRecord,
  getCredentialStore,
  hasOAuth,
  importHintFor,
  oauthUsable,
  storedAccessToken,
  storedModelIds,
} from "./storage.ts";
import {
  codexModelsUrl,
  chatgptAccountIdFromToken,
  codexCatalogAt,
  parseCodexModelCatalog,
  readCodexCliModelCache,
  withCodexCatalog,
} from "./providers/codex.ts";
import {
  COPILOT_CATALOG_TTL_MS,
  copilotAllowedIds,
  copilotAuthHeaders,
  copilotAutoOnly,
  copilotCatalogAt,
  copilotSkuFromToken,
  parseCopilotPickerIds,
} from "./providers/copilot.ts";
import {
  GROK_CATALOG_TTL_MS,
  GROK_CLI_PROXY,
  grokCatalogAt,
  grokCliHeaders,
  parseGrokModelCatalog,
  readGrokCliModelCache,
  withGrokSubscriptionProxy,
} from "./providers/xai.ts";

export type LoginWatch = {
  provider: string;
  status: "waiting" | "ok" | "error";
  detail?: string;
  openUrl?: string;
  userCode?: string;
  flow: SubscriptionFlow;
  resolvePrompt?: (value: string) => void;
};

export const watches = new Map<string, LoginWatch>();

const modelsByDir = new Map<string, MutableModels>();
let providerCache: ReturnType<typeof builtinProviders> | undefined;

export function catalogProviders(dataDir = "") {
  if (!providerCache) providerCache = builtinProviders();
  return CATALOG_IDS.map((id) => providerCache!.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
    .map((p) => withCodexCatalog(withGrokSubscriptionProxy(p, dataDir), dataDir));
}

export function piModels(dataDir: string): MutableModels {
  const hit = modelsByDir.get(dataDir);
  if (hit) return hit;
  const models = createModels({ credentials: getCredentialStore(dataDir) });
  for (const provider of catalogProviders(dataDir)) models.setProvider(provider);
  modelsByDir.set(dataDir, models);
  return models;
}

/** Static pi-ai ids lag the subscription proxy. Pull `/v1/models`, then the CLI cache. */
export async function refreshXaiCatalog(
  dataDir: string,
  opts: { force?: boolean; load?: () => Promise<unknown> } = {},
): Promise<void> {
  if (!oauthUsable(dataDir, "xai")) return;
  const prev = grokCatalogAt.get(dataDir);
  if (
    !opts.force &&
    prev &&
    prev.models.length > 0 &&
    Date.now() - prev.at < GROK_CATALOG_TTL_MS
  ) {
    return;
  }
  let models: ModelEntryLite[] = [];
  try {
    if (opts.load) {
      models = parseGrokModelCatalog(await opts.load());
    } else {
      const token = (await piModels(dataDir).getAuth("xai"))?.auth.apiKey;
      if (token) {
        const response = await fetch(`${GROK_CLI_PROXY}/models`, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            ...grokCliHeaders(),
          },
          signal: AbortSignal.timeout(4_000),
        });
        if (response.ok) models = parseGrokModelCatalog(await response.json());
      }
    }
  } catch {
    models = [];
  }
  if (!models.length) models = readGrokCliModelCache();
  if (!models.length) return;
  grokCatalogAt.set(dataDir, { at: Date.now(), models });
}

/** Static pi-ai ids lag ChatGPT Codex. Pull `/codex/models`, then the CLI cache. */
export async function refreshCodexCatalog(
  dataDir: string,
  opts: { force?: boolean; load?: () => Promise<unknown> } = {},
): Promise<void> {
  if (!oauthUsable(dataDir, "openai-codex")) return;
  const prev = codexCatalogAt.get(dataDir);
  if (
    !opts.force &&
    prev &&
    prev.models.length > 0 &&
    Date.now() - prev.at < GROK_CATALOG_TTL_MS
  ) {
    return;
  }
  let models: ModelEntryLite[] = [];
  try {
    if (opts.load) {
      models = parseCodexModelCatalog(await opts.load());
    } else {
      const token = (await piModels(dataDir).getAuth("openai-codex"))?.auth.apiKey;
      if (token) {
        const account = chatgptAccountIdFromToken(token);
        const response = await fetch(codexModelsUrl(), {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            originator: "guild",
            ...(account ? { "chatgpt-account-id": account } : {}),
          },
          signal: AbortSignal.timeout(4_000),
        });
        if (response.ok) models = parseCodexModelCatalog(await response.json());
      }
    }
  } catch {
    models = [];
  }
  if (!models.length) models = readCodexCliModelCache();
  if (!models.length) return;
  codexCatalogAt.set(dataDir, { at: Date.now(), models });
}

/** Refresh github-copilot availableModelIds from Copilot's picker, not the full catalog. */
export async function refreshCopilotCatalog(
  dataDir: string,
  force = false,
): Promise<void> {
  const store = getCredentialStore(dataDir);
  const cred = store.peek("github-copilot");
  if (cred?.type !== "oauth") return;
  const prev = copilotCatalogAt.get(dataDir) ?? 0;
  if (
    !force &&
    Date.now() - prev < COPILOT_CATALOG_TTL_MS &&
    Array.isArray(cred.availableModelIds)
  ) {
    return;
  }
  try {
    const resolved = await piModels(dataDir).getAuth("github-copilot");
    const token = resolved?.auth.apiKey;
    const baseUrl = (resolved?.auth.baseUrl || "").replace(/\/+$/, "");
    if (!token || !baseUrl) return;
    const response = await fetch(`${baseUrl}/models`, {
      headers: copilotAuthHeaders(token),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    const ids = parseCopilotPickerIds(
      await response.json(),
      baseUrl.includes("api.individual.githubcopilot.com"),
      copilotSkuFromToken(token),
    );
    await store.modify("github-copilot", async (current) => {
      if (current?.type !== "oauth") return current;
      return { ...current, availableModelIds: ids };
    });
    copilotCatalogAt.set(dataDir, Date.now());
  } catch {
    /* keep the last stored list */
  }
}

const radiusCatalogAt = new Map<string, number>();
const RADIUS_CATALOG_TTL_MS = 60_000;

export async function refreshRadiusCatalog(
  dataDir: string,
  force = false,
): Promise<void> {
  const store = getCredentialStore(dataDir);
  const cred = store.peek("radius");
  if (cred?.type !== "oauth") return;
  const prev = radiusCatalogAt.get(dataDir) ?? 0;
  const live = piModels(dataDir).getModels("radius");
  if (
    !force &&
    Date.now() - prev < RADIUS_CATALOG_TTL_MS &&
    live.length
  ) {
    return;
  }
  try {
    const models = piModels(dataDir);
    await models.refresh({
      providers: ["radius"],
      allowNetwork: true,
      force: true,
    });
    const ids = models
      .getModels("radius")
      .map((model) => model.id)
      .filter((item) => item.length > 0);
    if (ids.length) {
      await store.modify("radius", async (current) => {
        if (current?.type !== "oauth") return current;
        return { ...current, availableModelIds: ids };
      });
    }
    radiusCatalogAt.set(dataDir, Date.now());
  } catch {
    /* keep the last stored list */
  }
}

export async function refreshOAuthCatalog(
  dataDir: string,
  id: string,
): Promise<ModelEntryLite[]> {
  const def = subscriptionById(id);
  if (!def) throw new StoreError(400, `unknown subscription ${id}`);
  if (def.id === "openai-codex") {
    await refreshCodexCatalog(dataDir, { force: true });
  } else if (def.id === "github-copilot") {
    await refreshCopilotCatalog(dataDir, true);
  } else if (def.id === "xai") {
    await refreshXaiCatalog(dataDir, { force: true });
  } else if (def.id === "radius") {
    await refreshRadiusCatalog(dataDir, true);
  } else if (oauthUsable(dataDir, def.id)) {
    await piModels(dataDir)
      .refresh({ providers: [def.id], allowNetwork: true, force: true })
      .catch(() => {});
  }
  return catalogModels(def.id, dataDir);
}

export type CopilotAutoSession = {
  selectedModel: string;
  sessionToken: string;
};

export async function openCopilotAutoSession(
  dataDir: string,
): Promise<CopilotAutoSession> {
  const resolved = await piModels(dataDir).getAuth("github-copilot");
  const token = resolved?.auth.apiKey;
  const baseUrl = (resolved?.auth.baseUrl || "").replace(/\/+$/, "");
  if (!token || !baseUrl) {
    throw new Error("GitHub Copilot is not logged in");
  }
  const response = await fetch(`${baseUrl}/models/session`, {
    method: "POST",
    headers: {
      ...copilotAuthHeaders(token),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ auto_mode: { enabled: true } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      text || "GitHub Copilot Auto 無法開 session。免費／學生方案只能走 Auto。",
    );
  }
  const body = asRecord(await response.json());
  const selected =
    typeof body?.selected_model === "string" ? body.selected_model : "";
  const sessionToken =
    typeof body?.session_token === "string" ? body.session_token : "";
  if (!selected || !sessionToken) {
    throw new Error("GitHub Copilot Auto 沒有可用模型。");
  }
  return { selectedModel: selected, sessionToken };
}

function catalogModels(id: string, dataDir: string): ModelEntryLite[] {
  if (id === "github-copilot" && copilotAutoOnly(dataDir)) {
    return [{ id: "auto", name: "Auto" }];
  }
  if (id === "radius") {
    try {
      const live = piModels(dataDir).getModels("radius");
      if (live.length) {
        return live.map((model) => ({
          id: model.id,
          name: model.name || model.id,
        }));
      }
    } catch {
      /* catalog not ready */
    }
    const stored = storedModelIds(dataDir, "radius");
    if (stored?.length) {
      return stored.map((modelId) => ({ id: modelId, name: modelId }));
    }
    if (oauthUsable(dataDir, "radius")) void refreshRadiusCatalog(dataDir);
    return [];
  }
  try {
    const models = piModels(dataDir).getModels(id);
    const allowed = id === "github-copilot" ? copilotAllowedIds(dataDir) : undefined;
    const kept = allowed ? models.filter((model) => allowed.includes(model.id)) : models;
    if (kept.length) {
      return kept.map((model) => ({
        id: model.id,
        name: model.name || model.id,
      }));
    }
  } catch {
    /* catalog not ready */
  }
  return [];
}

export function oauthStatus(dataDir: string, id: string): OAuthStatus {
  const def = subscriptionById(id);
  if (!def) throw new StoreError(400, `unknown subscription ${id}`);
  const watch = watches.get(id);
  const connected = hasOAuth(dataDir, id);
  const ready = oauthUsable(dataDir, id);
  const provider = catalogProviders().find((p) => p.id === id);
  return {
    id: def.id,
    pickerId: def.pickerId,
    name: provider?.name || def.name,
    hint: def.hint,
    loginHint: def.loginHint,
    flow: def.flow,
    kind: "oauth",
    connected,
    pending: watch?.status === "waiting",
    ready,
    models: catalogModels(id, dataDir),
    userCode: watch?.userCode,
    verificationUri: watch?.openUrl,
    importHint: importHintFor(id),
    error: watch?.status === "error" ? watch.detail : undefined,
  };
}

export function listSubscriptions(dataDir: string): OAuthStatus[] {
  return SUBSCRIPTIONS.map((def) => oauthStatus(dataDir, def.id));
}

export async function accessToken(
  dataDir: string,
  id: string,
): Promise<{ accessToken: string } | null> {
  const auth = storedAccessToken(dataDir, id);
  if (!auth) return null;
  const resolved = await piModels(dataDir).getAuth(id);
  const key = resolved?.auth.apiKey;
  if (!key) return { accessToken: auth };
  return { accessToken: key };
}

export async function xaiAccessToken(dataDir: string): Promise<string | null> {
  const tokens = await accessToken(dataDir, "xai");
  return tokens?.accessToken ?? null;
}
