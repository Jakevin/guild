import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelEntryLite } from "../registry.ts";
import { asRecord } from "../storage.ts";

/** SuperGrok / X Premium+ is billed on the Grok CLI proxy, not api.x.ai. */
export const GROK_CLI_PROXY = "https://cli-chat-proxy.grok.com/v1";
export const GROK_CATALOG_TTL_MS = 5 * 60_000;
export const grokCatalogAt = new Map<string, { at: number; models: ModelEntryLite[] }>();

function grokCliVersion(): string {
  try {
    const raw = JSON.parse(
      readFileSync(join(homedir(), ".grok", "version.json"), "utf8"),
    ) as { version?: string };
    if (typeof raw.version === "string" && raw.version.trim()) {
      return raw.version.trim();
    }
  } catch {
    /* ignore */
  }
  return "1.0.5";
}

export function grokCliHeaders(): Record<string, string> {
  const version = grokCliVersion();
  return {
    "X-XAI-Token-Auth": "xai-grok-cli",
    "x-grok-client-identifier": "grok-shell",
    "x-grok-client-version": version,
    "User-Agent": `xai-grok-cli/${version}`,
  };
}

function grokRowVisible(row: Record<string, unknown>): boolean {
  if (row.hidden === true) return false;
  if (row.supported_in_api === false) return false;
  return true;
}

function grokEntry(id: unknown, name: unknown): ModelEntryLite | null {
  const modelId = typeof id === "string" ? id.trim() : "";
  if (!modelId) return null;
  const modelName =
    typeof name === "string" && name.trim() ? name.trim() : modelId;
  return { id: modelId, name: modelName };
}

/** CLI cache (`models` + `info`) and OpenAI-style `{ data: [...] }`. */
export function parseGrokModelCatalog(raw: unknown): ModelEntryLite[] {
  const out: ModelEntryLite[] = [];
  const push = (entry: ModelEntryLite | null) => {
    if (!entry || out.some((row) => row.id === entry.id)) return;
    out.push(entry);
  };
  const rec = asRecord(raw);
  const data =
    rec && Array.isArray(rec.data) ? rec.data : Array.isArray(raw) ? raw : null;
  if (data) {
    for (const item of data) {
      const row = asRecord(item);
      if (!row || !grokRowVisible(row)) continue;
      push(grokEntry(row.id, row.name));
    }
    return out;
  }
  const bag = rec ? asRecord(rec.models) : undefined;
  if (!bag) return out;
  for (const [key, value] of Object.entries(bag)) {
    const wrap = asRecord(value);
    if (!wrap) continue;
    const info = asRecord(wrap.info) ?? wrap;
    if (!grokRowVisible(info)) continue;
    push(grokEntry(info.id || info.model || key, info.name));
  }
  return out;
}

export function readGrokCliModelCache(): ModelEntryLite[] {
  try {
    return parseGrokModelCatalog(
      JSON.parse(
        readFileSync(join(homedir(), ".grok", "models_cache.json"), "utf8"),
      ),
    );
  } catch {
    return [];
  }
}

export function mergeLiveModels<T extends { id: string; name: string }>(
  base: readonly T[],
  extra: ModelEntryLite[],
  templateId?: string,
): T[] {
  if (!extra.length) return [...base];
  const template =
    (templateId ? base.find((model) => model.id === templateId) : undefined) ??
    base.find((model) => model.id === "grok-4.6") ??
    base[0];
  if (!template) return [...base];
  const byId = new Map(base.map((model) => [model.id, model]));
  const used = new Set<string>();
  const merged: T[] = [];
  for (const row of extra) {
    if (!row.id || used.has(row.id)) continue;
    used.add(row.id);
    const existing = byId.get(row.id);
    merged.push(
      existing
        ? { ...existing, name: row.name || existing.name }
        : { ...template, id: row.id, name: row.name || row.id },
    );
  }
  for (const model of base) {
    if (!used.has(model.id)) merged.push(model);
  }
  return merged;
}

export function withGrokSubscriptionProxy<T extends { id: string }>(
  provider: T,
  dataDir = "",
): T {
  if (provider.id !== "xai") return provider;
  const stock = provider as T & {
    baseUrl?: string;
    headers?: Record<string, string>;
    getModels?: () => readonly {
      id: string;
      name: string;
      baseUrl?: string;
      headers?: Record<string, string>;
    }[];
  };
  const headers = grokCliHeaders();
  const originalGetModels = stock.getModels?.bind(stock);
  return {
    ...stock,
    name: "xAI Grok",
    baseUrl: GROK_CLI_PROXY,
    headers: { ...stock.headers, ...headers },
    getModels() {
      const models = originalGetModels ? originalGetModels() : [];
      const extra = dataDir ? grokCatalogAt.get(dataDir)?.models ?? [] : [];
      return mergeLiveModels(models, extra).map((model) => ({
        ...model,
        baseUrl: GROK_CLI_PROXY,
        headers: { ...headers, ...(model.headers ?? {}) },
      }));
    },
  };
}
