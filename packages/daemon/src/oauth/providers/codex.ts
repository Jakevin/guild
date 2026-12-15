import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelEntryLite } from "../registry.ts";
import { asRecord } from "../storage.ts";
import { mergeLiveModels } from "./xai.ts";

const CODEX_MODELS_BASE = "https://chatgpt.com/backend-api/codex/models";
export const CODEX_CLIENT_VERSION = "0.999.0";
export const CODEX_MODELS_URL = `${CODEX_MODELS_BASE}?client_version=${CODEX_CLIENT_VERSION}`;
export const codexCatalogAt = new Map<string, { at: number; models: ModelEntryLite[] }>();

function readCodexCliClientVersion(): string {
  try {
    const raw = asRecord(
      JSON.parse(readFileSync(join(homedir(), ".codex", "models_cache.json"), "utf8")),
    );
    return typeof raw?.client_version === "string" ? raw.client_version.trim() : "";
  } catch {
    return "";
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

export function codexClientVersion(cacheVersion?: string): string {
  const override = process.env.GUILD_CODEX_CLIENT_VERSION?.trim();
  if (override) return override;
  const candidate = cacheVersion?.trim() || readCodexCliClientVersion();
  if (/^\d+\.\d+\.\d+/.test(candidate) && compareSemver(candidate, CODEX_CLIENT_VERSION) > 0) {
    return candidate;
  }
  return CODEX_CLIENT_VERSION;
}

export function codexModelsUrl(cacheVersion?: string): string {
  return `${CODEX_MODELS_BASE}?client_version=${encodeURIComponent(codexClientVersion(cacheVersion))}`;
}

export function parseCodexModelCatalog(raw: unknown): ModelEntryLite[] {
  const rec = asRecord(raw);
  const list = rec && Array.isArray(rec.models) ? rec.models : Array.isArray(raw) ? raw : null;
  if (!list) return [];
  const out: ModelEntryLite[] = [];
  for (const item of list) {
    const row = asRecord(item);
    if (!row) continue;
    if (row.visibility === "hide" || row.hidden === true) continue;
    if (row.supported_in_api === false) continue;
    const id =
      typeof row.slug === "string"
        ? row.slug.trim()
        : typeof row.id === "string"
          ? row.id.trim()
          : "";
    if (!id || out.some((entry) => entry.id === id)) continue;
    const name =
      typeof row.display_name === "string" && row.display_name.trim()
        ? row.display_name.trim()
        : id;
    out.push({ id, name });
  }
  return out;
}

export function readCodexCliModelCache(): ModelEntryLite[] {
  try {
    return parseCodexModelCatalog(
      JSON.parse(readFileSync(join(homedir(), ".codex", "models_cache.json"), "utf8")),
    );
  } catch {
    return [];
  }
}

export function chatgptAccountIdFromToken(accessToken: string): string {
  try {
    const payload = accessToken.split(".")[1];
    if (!payload) return "";
    const rec = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    const auth = asRecord(rec["https://api.openai.com/auth"]);
    const id = auth?.chatgpt_account_id;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

export function withCodexCatalog<T extends { id: string }>(
  provider: T,
  dataDir = "",
): T {
  if (provider.id !== "openai-codex") return provider;
  const stock = provider as T & {
    getModels?: () => readonly { id: string; name: string }[];
  };
  const originalGetModels = stock.getModels?.bind(stock);
  return {
    ...stock,
    getModels() {
      const models = originalGetModels ? originalGetModels() : [];
      const extra = dataDir ? codexCatalogAt.get(dataDir)?.models ?? [] : [];
      return mergeLiveModels(models, extra, "gpt-5.6-sol");
    },
  };
}
