import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AuxRole,
  LlmApi,
  ModelEntry,
  ModelRef,
  ModelsFile,
  ProviderEntry,
} from "@guild/protocol";
import { ANTIGRAVITY_PICKER_ID, isAntigravityProvider } from "../antigravity.ts";
import { CLINE_PASS_PROVIDER_ID, clinePassProvider } from "../cline-pass.ts";
import { COMMANDCODE_PICKER_ID, isCommandCodeProvider } from "../commandcode.ts";
import { StoreError } from "../errors.ts";
import {
  FREE_MODEL_ID,
  FREE_PROVIDER_ID,
  freeProvider,
  isFreeProvider,
} from "../free-model.ts";
import { WEB_BRIDGE_PICKER_IDS } from "../freebuff-chat.ts";
import { OAUTH_PICKER_IDS } from "../oauth.ts";
import {
  OPENCODE_FREE_DEFAULT_MODEL,
  OPENCODE_FREE_PROVIDER_ID,
  openCodeFreeProvider,
} from "../opencode-free.ts";
import { sanitizeEffort, sanitizeModelReasoning } from "../reasoning-catalog.ts";
import { GROUP_PROVIDER_ID, isRouteMode } from "../route-group.ts";

export const DEFAULT_MODELS: ModelsFile = {
  default: {
    provider: OPENCODE_FREE_PROVIDER_ID,
    model: OPENCODE_FREE_DEFAULT_MODEL,
  },
  reasoning: "medium",
  fast: false,
  aux: {},
  recent: [],
  providers: {
    [OPENCODE_FREE_PROVIDER_ID]: openCodeFreeProvider(),
    [FREE_PROVIDER_ID]: freeProvider(),
    openai: {
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      api: "openai-completions",
      apiKey: "$OPENAI_API_KEY",
      models: [
        { id: "gpt-4.1-mini", name: "GPT-4.1 mini" },
        { id: "gpt-4.1", name: "GPT-4.1" },
      ],
    },
    xai: {
      name: "xAI",
      baseUrl: "https://api.x.ai/v1",
      api: "openai-completions",
      apiKey: "$XAI_API_KEY",
      models: [
        { id: "grok-4.6", name: "Grok 4.6" },
        { id: "grok-4.5", name: "Grok 4.5" },
        { id: "grok-4.3", name: "Grok 4.3" },
      ],
    },
    anthropic: {
      name: "Anthropic",
      baseUrl: "https://api.anthropic.com",
      api: "anthropic-messages",
      apiKey: "$ANTHROPIC_API_KEY",
      models: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
    },
    ollama: {
      name: "Ollama",
      baseUrl: "http://localhost:11434/v1",
      api: "openai-completions",
      apiKey: "ollama",
      models: [{ id: "llama3.1:8b", name: "Llama 3.1 8B" }],
    },
    openrouter: {
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      api: "openai-completions",
      apiKey: "$OPENROUTER_API_KEY",
      models: [
        { id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4" },
        { id: "openai/gpt-4.1-mini", name: "GPT-4.1 mini" },
      ],
    },
    [CLINE_PASS_PROVIDER_ID]: clinePassProvider(),
  },
};

export function modelsPath(dataDir: string): string {
  return join(dataDir, "models.json");
}

export function seedModelsFile(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
  if (existsSync(modelsPath(dataDir))) return;
  writeModelsFile(dataDir, DEFAULT_MODELS);
}

export function readModelsFile(dataDir: string): ModelsFile {
  seedModelsFile(dataDir);
  try {
    const raw = readFileSync(modelsPath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as ModelsFile;
    if (!parsed || typeof parsed !== "object" || !parsed.providers) {
      return withFreeGroup(structuredClone(DEFAULT_MODELS));
    }
    if (Object.keys(parsed.providers).length === 0) return parsed;
    return withFreeGroup(withFreeModel(withClinePass(withOpenCodeFree(parsed))));
  } catch {
    return withFreeGroup(structuredClone(DEFAULT_MODELS));
  }
}

export function withClinePass(file: ModelsFile): ModelsFile {
  if (file.providers[CLINE_PASS_PROVIDER_ID]) return file;
  return {
    ...file,
    providers: {
      ...file.providers,
      [CLINE_PASS_PROVIDER_ID]: clinePassProvider(),
    },
  };
}

function pinOpenCodeFree(file: ModelsFile): ModelsFile {
  const current = file.providers[OPENCODE_FREE_PROVIDER_ID];
  if (!current) return file;
  const keys = Object.keys(file.providers);
  if (keys[0] === OPENCODE_FREE_PROVIDER_ID) return file;
  const rest: ModelsFile["providers"] = {};
  for (const [id, provider] of Object.entries(file.providers)) {
    if (id === OPENCODE_FREE_PROVIDER_ID) continue;
    rest[id] = provider;
  }
  return {
    ...file,
    providers: {
      [OPENCODE_FREE_PROVIDER_ID]: current,
      ...rest,
    },
  };
}

function withFreeModel(file: ModelsFile): ModelsFile {
  const providers: ModelsFile["providers"] = {};
  let placed = false;
  for (const [id, provider] of Object.entries(file.providers)) {
    if (isFreeProvider(id) && id !== FREE_PROVIDER_ID) continue;
    providers[id] = id === FREE_PROVIDER_ID ? freeProvider() : provider;
    if (id === OPENCODE_FREE_PROVIDER_ID && !file.providers[FREE_PROVIDER_ID]) {
      providers[FREE_PROVIDER_ID] = freeProvider();
      placed = true;
    }
  }
  if (!providers[FREE_PROVIDER_ID]) {
    if (!placed) providers[FREE_PROVIDER_ID] = freeProvider();
  }
  return { ...file, providers };
}

/** One Free routing group: every OpenCode Free model, plus the Kilo auto route. */
function withFreeGroup(file: ModelsFile): ModelsFile {
  const builtin: ModelRef[] = [];
  for (const model of file.providers[OPENCODE_FREE_PROVIDER_ID]?.models ?? []) {
    const id = String(model?.id || "").trim();
    if (id) builtin.push({ provider: OPENCODE_FREE_PROVIDER_ID, model: id });
  }
  if (file.providers[FREE_PROVIDER_ID]?.models.some((model) => model.id === FREE_MODEL_ID)) {
    builtin.push({ provider: FREE_PROVIDER_ID, model: FREE_MODEL_ID });
  }
  if (!builtin.length) return file;
  const groups = file.groups ?? {};
  const key = groups.free
    ? "free"
    : Object.keys(groups).find(
        (id) => String(groups[id]?.name || "").trim().toLowerCase() === "free",
      );
  if (!key) {
    return {
      ...file,
      groups: { ...groups, free: { name: "Free", routing: "smart", members: builtin } },
    };
  }
  const group = groups[key]!;
  const have = new Set(
    (group.members ?? []).map((member) => `${member.provider}\n${member.model}`),
  );
  const missing = builtin.filter((member) => !have.has(`${member.provider}\n${member.model}`));
  if (!missing.length) return file;
  return {
    ...file,
    groups: {
      ...groups,
      [key]: { ...group, members: [...(group.members ?? []), ...missing] },
    },
  };
}

export function withOpenCodeFree(file: ModelsFile): ModelsFile {
  if (file.providers[OPENCODE_FREE_PROVIDER_ID]) return pinOpenCodeFree(file);
  return pinOpenCodeFree({
    ...file,
    providers: {
      [OPENCODE_FREE_PROVIDER_ID]: openCodeFreeProvider(),
      ...file.providers,
    },
  });
}

export function writeModelsFile(dataDir: string, file: ModelsFile): ModelsFile {
  const cleaned = withFreeGroup(pinOpenCodeFree(sanitizeModels(file)));
  const path = modelsPath(dataDir);
  writeFileSync(path, `${JSON.stringify(cleaned, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return cleaned;
}

export function shownIdsOf(file: ModelsFile, pickerId: string): string[] | null {
  const ids = file.shown?.[pickerId];
  return Array.isArray(ids) ? ids : null;
}

export function filterShownModels<T extends { id: string }>(
  models: T[],
  shownIds: string[] | null,
): T[] {
  if (!shownIds) return models;
  const allow = new Set(shownIds);
  return models.filter((row) => allow.has(row.id));
}

export function setShownModels(
  dataDir: string,
  pickerId: string,
  shownIds: string[] | null,
): ModelsFile {
  const existing = readModelsFile(dataDir);
  const shown = { ...(existing.shown ?? {}) };
  const id = String(pickerId || "").trim();
  if (!id) return existing;
  if (shownIds == null) delete shown[id];
  else shown[id] = shownIds;
  return writeModelsFile(dataDir, { ...existing, shown });
}

export function mergeModelsFile(
  dataDir: string,
  incoming: Partial<ModelsFile>,
): ModelsFile {
  const existing = readModelsFile(dataDir);
  const next: ModelsFile = {
    default: incoming.default !== undefined ? incoming.default : existing.default,
    reasoning: incoming.reasoning ?? existing.reasoning ?? "medium",
    fast: incoming.fast ?? existing.fast ?? false,
    aux: incoming.aux !== undefined ? incoming.aux : existing.aux,
    recent: incoming.recent !== undefined ? incoming.recent : existing.recent,
    providers: incoming.providers ? {} : existing.providers,
    shown: incoming.shown !== undefined ? incoming.shown : existing.shown,
    groups: incoming.groups !== undefined ? incoming.groups : existing.groups,
  };
  if (incoming.default) {
    next.recent = pushRecent(existing.recent, incoming.default);
  }
  if (!incoming.providers) {
    return writeModelsFile(dataDir, next);
  }
  const providersIn: ModelsFile["providers"] = {};
  for (const [id, provider] of Object.entries(incoming.providers)) {
    const prev = existing.providers[id];
    const incomingKey = String(provider.apiKey ?? "").trim();
    const prevKey = prev?.apiKey ?? "";
    const apiKey =
      !incomingKey || (prevKey && incomingKey === maskApiKey(prevKey))
        ? prevKey || incomingKey
        : incomingKey;
    const { keys: incomingKeys, ...rest } = provider;
    const keys = mergeSpareKeys(incomingKeys, prev?.keys);
    providersIn[id] = { ...rest, apiKey, ...(keys ? { keys } : {}) };
  }
  next.providers = providersIn;
  return writeModelsFile(dataDir, withFreeModel(withOpenCodeFree(next)));
}

function mergeSpareKeys(
  incoming: string[] | undefined,
  prev: string[] | undefined,
): string[] | undefined {
  if (incoming === undefined) return prev?.length ? prev : undefined;
  const previous = prev ?? [];
  const merged: string[] = [];
  for (const raw of incoming) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) continue;
    const kept = previous.find((key) => key === trimmed || maskApiKey(key) === trimmed);
    const next = kept || trimmed;
    if (!merged.includes(next)) merged.push(next);
  }
  return merged.length ? merged : undefined;
}

function pushRecent(list: ModelRef[] | undefined, ref: ModelRef): ModelRef[] {
  const next = [
    ref,
    ...(list ?? []).filter(
      (item) => !(item.provider === ref.provider && item.model === ref.model),
    ),
  ];
  return next.slice(0, 8);
}

export function maskApiKey(value: string): string {
  const key = String(value || "");
  if (key.length <= 10) return key;
  return key.slice(0, 5) + "…" + key.slice(-5);
}

export function resolveApiKey(
  raw: string | undefined,
  env: NodeJS.ProcessEnv,
): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  if (value.startsWith("$")) return (env[value.slice(1)] ?? "").trim();
  return value;
}

function sanitizeModels(file: ModelsFile): ModelsFile {
  const providers: Record<string, ProviderEntry> = {};
  const incoming = file.providers ?? {};
  for (const [rawId, provider] of Object.entries(incoming)) {
    const id = rawId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!id) continue;
    if (!provider || typeof provider !== "object") continue;
    const baseUrl = String(provider.baseUrl ?? "").trim();
    if (!baseUrl) {
      throw new StoreError(400, `provider ${id} needs baseUrl`);
    }
    const api: LlmApi =
      provider.api === "anthropic-messages"
        ? "anthropic-messages"
        : provider.api === "openai-responses"
          ? "openai-responses"
          : "openai-completions";
    const models: ModelEntry[] = (provider.models ?? [])
      .filter((model) => model && typeof model.id === "string" && model.id.trim())
      .map((model) => {
        const reasoning = sanitizeModelReasoning(model.reasoning);
        return {
          id: model.id.trim(),
          name: model.name?.trim() || undefined,
          ...(reasoning ? { reasoning } : {}),
        };
      });
    if (models.length === 0) {
      throw new StoreError(400, `provider ${id} needs at least one model`);
    }
    providers[id] = {
      name: provider.name?.trim() || id,
      baseUrl: baseUrl.replace(/\/+$/, ""),
      api,
      apiKey: provider.apiKey?.trim() || undefined,
      ...spareKeys(provider.apiKey, provider.keys),
      models,
    };
  }
  const oauthModels = (provider: string, model: string): boolean => {
    return OAUTH_PICKER_IDS.has(provider) && Boolean(model);
  };
  const memberRef = (ref: ModelRef | null | undefined): ModelRef | null => {
    if (!ref?.provider || !ref.model || ref.provider === GROUP_PROVIDER_ID) return null;
    if (OAUTH_PICKER_IDS.has(ref.provider) && oauthModels(ref.provider, ref.model)) {
      return { provider: ref.provider, model: ref.model };
    }
    if (WEB_BRIDGE_PICKER_IDS.has(ref.provider) && Boolean(ref.model)) {
      return { provider: ref.provider, model: ref.model };
    }
    if (isCommandCodeProvider(ref.provider) && Boolean(ref.model)) {
      return { provider: COMMANDCODE_PICKER_ID, model: ref.model };
    }
    if (isAntigravityProvider(ref.provider) && Boolean(ref.model)) {
      return { provider: ANTIGRAVITY_PICKER_ID, model: ref.model };
    }
    if (providers[ref.provider]?.models.some((model) => model.id === ref.model)) {
      return { provider: ref.provider, model: ref.model };
    }
    return null;
  };
  const groups: NonNullable<ModelsFile["groups"]> = {};
  for (const [rawId, group] of Object.entries(file.groups ?? {})) {
    const id = rawId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!id || !group || typeof group !== "object") continue;
    const members = (group.members ?? [])
      .map((ref) => memberRef(ref))
      .filter((ref): ref is ModelRef => Boolean(ref));
    if (!members.length) continue;
    groups[id] = {
      name: group.name?.trim() || id,
      routing: group.routing && isRouteMode(group.routing) ? group.routing : "smart",
      members,
    };
  }
  const validRef = (ref: ModelRef | null | undefined): ModelRef | null => {
    if (!ref?.provider || !ref.model) return null;
    if (ref.provider === GROUP_PROVIDER_ID && groups[ref.model]) {
      return { provider: GROUP_PROVIDER_ID, model: ref.model };
    }
    return memberRef(ref);
  };
  const aux: ModelsFile["aux"] = {};
  for (const [role, ref] of Object.entries(file.aux ?? {})) {
    aux[role as AuxRole] = validRef(ref as ModelRef | null);
  }
  const reasoning = sanitizeEffort(file.reasoning);
  const recent = (file.recent ?? [])
    .map((ref) => validRef(ref))
    .filter((ref): ref is ModelRef => Boolean(ref))
    .slice(0, 8);
  return {
    default: validRef(file.default ?? null),
    reasoning,
    fast: Boolean(file.fast),
    aux,
    recent,
    providers,
    shown: sanitizeShown(file.shown),
    ...(Object.keys(groups).length ? { groups } : {}),
  };
}

function spareKeys(
  apiKey: string | undefined,
  keys: string[] | undefined,
): { keys: string[] } | Record<string, never> {
  const primary = apiKey?.trim() || "";
  const spare = (keys ?? [])
    .map((item) => String(item ?? "").trim())
    .filter((item) => item && item !== primary)
    .filter((item, index, all) => all.indexOf(item) === index);
  return spare.length ? { keys: spare } : {};
}

function sanitizeShown(raw: ModelsFile["shown"]): ModelsFile["shown"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const shown: Record<string, string[]> = {};
  for (const [id, ids] of Object.entries(raw)) {
    const key = String(id || "").trim();
    if (!key || !Array.isArray(ids)) continue;
    shown[key] = ids.filter((item) => typeof item === "string" && item.trim());
  }
  return Object.keys(shown).length ? shown : undefined;
}
