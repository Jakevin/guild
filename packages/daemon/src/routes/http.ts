import type { IncomingMessage, ServerResponse } from "node:http";
import type { LibraryKind, ModelRef } from "@guild/protocol";
import { StoreError } from "../errors.ts";
import { isFreebuffChatEnabled, stripWebBridgePicker } from "../freebuff-chat.ts";
import type { HandlerExtras } from "../handlers/types.ts";
import { publicModels } from "../llm.ts";
import type { GuildStore } from "../store.ts";

export type RouteContext = {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  path: string;
  store: GuildStore;
  env: NodeJS.ProcessEnv;
  extras: HandlerExtras;
};

const LIBRARY_KINDS = new Set<LibraryKind>([
  "souls",
  "agents",
  "skills",
  "positions",
  "subagents",
]);

/**
 * Same-origin guard. The hall UI is served by this daemon (`http://127.0.0.1:7420/`
 * and the Tailscale address), so it never needs CORS. A request that carries an
 * `Origin` from somewhere else is a foreign page trying to read local files
 * (`/host/read`), so it is refused before any route runs.
 */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** Tailscale MagicDNS names: `machine.tailnet.ts.net`. */
const MAGIC_DNS_SUFFIX = ".ts.net";

function headerLine(value: string | string[] | undefined): string {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" ? first.trim() : "";
}

function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase().replace(/\.$/, "");
  return LOCAL_HOSTS.has(lower) ? "127.0.0.1" : lower;
}

/** Host header is an authority, not a URL: `127.0.0.1:7420`, `[::1]:7420`, `bot.local`. */
function hostPortOf(authority: string): { host: string; port: string } {
  const value = authority.trim();
  if (!value) return { host: "", port: "" };
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    const host = end === -1 ? value : value.slice(0, end + 1);
    const rest = end === -1 ? "" : value.slice(end + 1);
    const colon = rest.indexOf(":");
    return { host, port: colon === -1 ? "" : rest.slice(colon + 1) };
  }
  const colon = value.indexOf(":");
  if (colon === -1) return { host: value, port: "" };
  return { host: value.slice(0, colon), port: value.slice(colon + 1) };
}

/** Dotted-quad octets, or null when this is not an IPv4 literal. */
function ipv4Octets(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/**
 * True only for authorities that cannot be a public name: loopback, RFC1918,
 * CGNAT / Tailscale 100.64/10, and MagicDNS `*.ts.net`. A rebinding page
 * (`evil.com` resolving to 127.0.0.1) matches Origin against Host, so the
 * authority itself has to be checked too.
 */
export function isLocalAuthority(raw: string): boolean {
  let host = String(raw || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (LOCAL_HOSTS.has(host)) return true;
  if (host.endsWith(MAGIC_DNS_SUFFIX) && host.length > MAGIC_DNS_SUFFIX.length) {
    return true;
  }
  if (host.endsWith(".local") && host.length > ".local".length) return true;
  const ip = ipv4Octets(host);
  if (!ip) return false;
  const [a, b] = ip;
  if (a === 127 || a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function sameOrigin(req: IncomingMessage): boolean {
  const host = headerLine(req.headers.host);
  if (host) {
    const wanted = hostPortOf(host);
    if (!isLocalAuthority(wanted.host)) return false;
  }
  const fetchSite = headerLine(req.headers["sec-fetch-site"]).toLowerCase();
  if (fetchSite === "cross-site") return false;
  const raw = headerLine(req.headers.origin);
  if (!raw) return true;
  if (!host) return false;
  let origin: URL;
  try {
    origin = new URL(raw);
  } catch {
    return false;
  }
  const secure = origin.protocol === "https:";
  if (!secure && origin.protocol !== "http:") return false;
  const wanted = hostPortOf(host);
  // Origin == Host is not enough: DNS rebinding makes a public name resolve to
  // this machine, so both authorities must be loopback / private.
  if (!isLocalAuthority(wanted.host) || !isLocalAuthority(origin.hostname)) {
    return false;
  }
  return (
    normalizeHost(wanted.host) === normalizeHost(origin.hostname) &&
    (wanted.port || (secure ? "443" : "80")) ===
      (origin.port || (secure ? "443" : "80"))
  );
}

export function send(
  res: ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "content-type": type,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...extra,
  });
  res.end(body);
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(body));
}

export function requestUrl(req: IncomingMessage): URL {
  return new URL(req.url ?? "/", "http://127.0.0.1");
}

export function pathname(req: IncomingMessage): string {
  return requestUrl(req).pathname.replace(/\/+$/, "") || "/";
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) {
      throw new StoreError(413, "body too large");
    }
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new StoreError(400, "invalid JSON");
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new StoreError(400, "JSON object required");
}

export function str(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") return "";
  return value;
}

export function modelRefFrom(value: unknown): ModelRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const provider = str(rec, "provider").trim();
  const model = str(rec, "model").trim();
  if (!provider || !model) return null;
  const reasoning = str(rec, "reasoning").trim();
  return reasoning ? { provider, model, reasoning } : { provider, model };
}

export function strList(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string" && value) return [value];
  return [];
}

export function freebuffHttpDisabled(
  extras: HandlerExtras,
  env: NodeJS.ProcessEnv,
): boolean {
  return extras.freebuff === false || !isFreebuffChatEnabled(env);
}

export function modelsPayload(
  dataDir: string,
  extras: HandlerExtras,
  env: NodeJS.ProcessEnv,
) {
  const body = publicModels(dataDir, env);
  if (freebuffHttpDisabled(extras, env)) return stripWebBridgePicker(body);
  return body;
}

export function extrasWithMentions(
  extras: HandlerExtras,
  body: Record<string, unknown>,
): HandlerExtras {
  const mentions = strList(body, "mentions")
    .map((id) => id.trim())
    .filter(Boolean);
  return mentions.length ? { ...extras, mentions } : extras;
}

export function skillPickCatalog(
  record: Record<string, unknown>,
): { id: string; name: string; description?: string; tags?: string[]; slug?: string }[] {
  const raw = record.skills;
  if (!Array.isArray(raw)) return [];
  const out: {
    id: string;
    name: string;
    description?: string;
    tags?: string[];
    slug?: string;
  }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = str(rec, "id").trim();
    const name = str(rec, "name").trim();
    if (!id || !name) continue;
    out.push({
      id,
      name,
      description: str(rec, "description"),
      slug: str(rec, "slug"),
      tags: strList(rec, "tags"),
    });
  }
  return out;
}

export function draft(
  record: Record<string, unknown>,
  key: string,
): { name: string; body: string } | undefined {
  const value = record[key];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const nested = value as Record<string, unknown>;
  const name = str(nested, "name");
  const body = str(nested, "body");
  if (!body.trim()) return undefined;
  return { name, body };
}

export function libraryKindFromPath(path: string): LibraryKind | null {
  const match = /^\/library\/(souls|agents|skills|positions|subagents)$/.exec(path);
  if (!match) return null;
  const kind = match[1];
  if (!LIBRARY_KINDS.has(kind as LibraryKind)) return null;
  return kind as LibraryKind;
}
