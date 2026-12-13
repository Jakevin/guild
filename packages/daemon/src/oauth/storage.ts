import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  Credential,
  CredentialInfo,
  CredentialStore,
  OAuthCredential,
} from "@earendil-works/pi-ai";
import { defaultDataDir } from "../store.ts";
import { CATALOG_IDS } from "./registry.ts";

export function oauthPath(dataDir: string): string {
  return join(dataDir, "oauth.json");
}

export function readJsonObject(path: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* missing or invalid */
  }
  return {};
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseExpiry(rec: Record<string, unknown>): number {
  for (const n of [rec.expires, rec.expiresAt, rec.expires_at]) {
    if (typeof n === "number" && Number.isFinite(n) && n > 0) {
      return n > 1e12 ? n : n * 1000;
    }
    if (typeof n === "string" && n.trim()) {
      const t = Date.parse(n);
      if (!Number.isNaN(t)) return t;
    }
  }
  return Date.now() + 3600_000;
}

function asCredential(raw: unknown): Credential | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  if (rec.type === "api_key" && typeof rec.key === "string") {
    return rec as Credential;
  }
  if (rec.type === "oauth" && typeof rec.access === "string") {
    const typed = rec as OAuthCredential;
    const expires = parseExpiry(rec);
    if (expires !== typed.expires) {
      return { ...typed, expires };
    }
    return typed;
  }
  const grokCliKey =
    typeof rec.key === "string" &&
    rec.key &&
    (typeof rec.refresh_token === "string" ||
      typeof rec.refresh === "string" ||
      rec.auth_mode === "oidc");
  const access = String(
    (typeof rec.access === "string" && rec.access) ||
      (typeof rec.accessToken === "string" && rec.accessToken) ||
      (typeof rec.access_token === "string" && rec.access_token) ||
      (grokCliKey ? rec.key : "") ||
      "",
  );
  if (!access) return undefined;
  const refresh =
    (typeof rec.refresh === "string" && rec.refresh) ||
    (typeof rec.refreshToken === "string" && rec.refreshToken) ||
    (typeof rec.refresh_token === "string" && rec.refresh_token) ||
    "";
  const cred: OAuthCredential = {
    type: "oauth",
    access,
    refresh,
    expires: parseExpiry(rec),
  };
  if (typeof rec.accountId === "string") cred.accountId = rec.accountId;
  if (Array.isArray(rec.availableModelIds)) {
    cred.availableModelIds = rec.availableModelIds.filter(
      (item): item is string => typeof item === "string",
    );
  }
  return cred;
}

export function oauthCredentialFromUnknown(raw: unknown): Credential | undefined {
  return asCredential(raw);
}

export function xaiFromGrokAuthFile(
  raw: unknown,
): OAuthCredential | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const direct = asCredential(rec);
  if (direct?.type === "oauth") return direct;
  for (const [key, value] of Object.entries(rec)) {
    if (
      !key.includes("auth.x.ai") &&
      !(
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        ("refresh_token" in value || "key" in value)
      )
    ) {
      continue;
    }
    const cred = asCredential(value);
    if (cred?.type === "oauth") return cred;
  }
  return undefined;
}

function takeBetterOAuth(
  current: Credential | undefined,
  incoming: Credential | undefined,
): Credential | undefined {
  if (!incoming || incoming.type !== "oauth") return current;
  if (!current || current.type !== "oauth") return incoming;
  const now = Date.now();
  const incomingOk = incoming.expires > now;
  const currentOk = current.expires > now;
  if (incomingOk && !currentOk) return incoming;
  if (incoming.expires > current.expires + 5000) return incoming;
  return current;
}

function hydrateAuthFile(
  path: string,
  seedPaths: string[],
): Record<string, Credential> {
  const file: Record<string, Credential> = {};
  const incoming = readJsonObject(path);
  let dirty = false;
  for (const [id, raw] of Object.entries(incoming)) {
    const cred = asCredential(raw);
    if (!cred) continue;
    file[id] = cred;
    if (!(raw && typeof raw === "object" && (raw as { type?: string }).type)) {
      dirty = true;
    }
  }
  for (const seed of seedPaths) {
    const extra = readJsonObject(seed);
    for (const id of CATALOG_IDS) {
      const cred = asCredential(extra[id]);
      if (!cred || cred.type !== "oauth") continue;
      const better = takeBetterOAuth(file[id], cred);
      if (better && better !== file[id]) {
        file[id] = better;
        dirty = true;
      }
    }
    const grokXai = xaiFromGrokAuthFile(extra);
    if (grokXai) {
      const better = takeBetterOAuth(file.xai, grokXai);
      if (better && better !== file.xai) {
        file.xai = better;
        dirty = true;
      }
    }
  }
  if (dirty) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  }
  return file;
}

export class FileCredentialStore implements CredentialStore {
  private cache: Record<string, Credential> | undefined;
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(
    readonly path: string,
    private readonly seedPaths: string[],
  ) {}

  private load(): Record<string, Credential> {
    const cached = this.cache;
    if (cached) {
      const xai = cached.xai;
      if (xai?.type !== "oauth" || Date.now() + 60_000 < xai.expires) {
        return cached;
      }
    }
    this.cache = hydrateAuthFile(this.path, this.seedPaths);
    return this.cache;
  }

  private save(next: Record<string, Credential>): void {
    this.cache = next;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, `${JSON.stringify(next, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  private enqueue<T>(providerId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(providerId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    this.chains.set(providerId, run.then(() => undefined, () => undefined));
    return run;
  }

  async read(providerId: string): Promise<Credential | undefined> {
    return this.load()[providerId];
  }

  async list(): Promise<readonly CredentialInfo[]> {
    return Object.entries(this.load()).map(([providerId, credential]) => ({
      providerId,
      type: credential.type,
    }));
  }

  modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    return this.enqueue(providerId, async () => {
      const file = { ...this.load() };
      const next = await fn(file[providerId]);
      if (next === undefined) return file[providerId];
      file[providerId] = next;
      this.save(file);
      return next;
    });
  }

  delete(providerId: string): Promise<void> {
    return this.enqueue(providerId, async () => {
      const file = { ...this.load() };
      if (file[providerId] === undefined) return;
      delete file[providerId];
      this.save(file);
    });
  }

  peek(providerId: string): Credential | undefined {
    return this.load()[providerId];
  }
}

const storesByDir = new Map<string, FileCredentialStore>();

function oauthSeedPaths(dataDir: string): string[] {
  if (resolve(dataDir) !== resolve(defaultDataDir())) return [];
  return [
    join(homedir(), ".pi", "agent", "auth.json"),
    join(homedir(), ".dsh", "pi-ai-oauth.json"),
    join(homedir(), ".grok", "auth.json"),
  ];
}

export function getCredentialStore(dataDir: string): FileCredentialStore {
  const existing = storesByDir.get(dataDir);
  if (existing) return existing;
  const store = new FileCredentialStore(oauthPath(dataDir), oauthSeedPaths(dataDir));
  storesByDir.set(dataDir, store);
  return store;
}

export function importHintFor(id: string): string | null {
  const pi = join(homedir(), ".pi", "agent", "auth.json");
  const grok = join(homedir(), ".grok", "auth.json");
  const dsh = join(homedir(), ".dsh", "pi-ai-oauth.json");
  try {
    if (asCredential(readJsonObject(pi)[id])) return "偵測到 ~/.pi/agent/auth.json";
  } catch {
    /* ignore */
  }
  if (id === "xai") {
    try {
      if (xaiFromGrokAuthFile(readJsonObject(grok))) {
        return "偵測到 ~/.grok/auth.json";
      }
    } catch {
      /* ignore */
    }
  }
  try {
    if (asCredential(readJsonObject(dsh)[id])) return "偵測到 ~/.dsh/pi-ai-oauth.json";
  } catch {
    /* ignore */
  }
  return null;
}

export function hasOAuth(dataDir: string, id: string): boolean {
  const cred = getCredentialStore(dataDir).peek(id);
  return Boolean(cred && cred.type === "oauth" && cred.access);
}

export function oauthUsable(dataDir: string, id: string): boolean {
  const cred = getCredentialStore(dataDir).peek(id);
  if (!cred || cred.type !== "oauth" || !cred.access) return false;
  if (Date.now() < cred.expires) return true;
  return Boolean(cred.refresh);
}

export function storedAccessToken(dataDir: string, id: string): string | null {
  const cred = getCredentialStore(dataDir).peek(id);
  if (cred?.type === "oauth" && cred.access) return cred.access;
  return null;
}

export function storedModelIds(dataDir: string, id: string): string[] | undefined {
  const cred = getCredentialStore(dataDir).peek(id);
  if (cred?.type !== "oauth" || !Array.isArray(cred.availableModelIds)) {
    return undefined;
  }
  return cred.availableModelIds.filter((item) => typeof item === "string");
}
