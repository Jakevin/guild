import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export const MCP_PROTOCOL_VERSION = "2025-11-25";

export type McpLaunch = {
  command: string;
  args: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  cwd?: string;
  url?: string;
};

export type McpServer = {
  id: string;
  name: string;
  source: "user" | "host";
  host?: string;
  launch: McpLaunch;
  enabled: boolean;
};

export type McpToolRef = {
  callName: string;
  server: string;
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

type McpToolSummary = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
};

type McpToolCallResult = {
  isError?: boolean;
  structuredContent?: unknown;
  content?: McpContentBlock[];
};

type McpContentBlock = {
  type?: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  name?: string;
  description?: string;
  resource?: {
    uri?: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  };
};

type McpClientSession = {
  ensure(): Promise<void>;
  listTools(): Promise<McpToolSummary[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    dataDir?: string,
  ): Promise<{ text: string; isError: boolean }>;
  close(): void;
};

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "application/pdf": "pdf",
  "application/json": "json",
  "text/plain": "txt",
};

function mediaExtForMime(mimeType?: string): string {
  const norm = (mimeType || "").split(";")[0]?.trim().toLowerCase() || "";
  if (MIME_EXT[norm]) return MIME_EXT[norm];
  const sub = norm.split("/")[1]?.replace(/[^a-z0-9]+/g, "") || "";
  return sub && sub.length <= 8 ? sub : "bin";
}

function saveMediaBlob(
  dataDir: string,
  base64: string,
  mimeType?: string,
): { path: string; bytes: number } {
  const buf = Buffer.from(base64, "base64");
  const dir = join(dataDir, "cache", "mcp-media");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore */
  }
  const file = join(dir, `${randomUUID()}.${mediaExtForMime(mimeType)}`);
  writeFileSync(file, buf, { mode: 0o600 });
  chmodSync(file, 0o600);
  return { path: file, bytes: buf.length };
}

export function formatMcpToolResult(
  result: McpToolCallResult,
  dataDir?: string,
): { text: string; isError: boolean } {
  const parts: string[] = [];
  for (const block of result.content || []) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && block.text) {
      parts.push(block.text);
      continue;
    }
    if (block.type === "resource_link") {
      const label = block.name || block.uri || "resource";
      const uriPart = block.name && block.uri ? ` (${block.uri})` : "";
      const mimePart = block.mimeType ? ` [${block.mimeType}]` : "";
      const descPart = block.description ? ` — ${block.description}` : "";
      parts.push(`[resource_link] ${label}${uriPart}${mimePart}${descPart}`);
      continue;
    }
    if (block.type === "resource" && block.resource) {
      const res = block.resource;
      const uri = res.uri || "embedded";
      if (typeof res.text === "string" && res.text) {
        parts.push(`[resource ${uri}]\n${res.text}`);
      } else if (typeof res.blob === "string" && res.blob) {
        const mime = res.mimeType || "application/octet-stream";
        if (dataDir) {
          const saved = saveMediaBlob(dataDir, res.blob, mime);
          parts.push(
            `[resource blob ${uri} ${mime} (${saved.bytes} bytes) saved to ${saved.path}]`,
          );
        } else {
          const bytes = Buffer.from(res.blob, "base64").length;
          parts.push(`[resource blob ${uri} ${mime} (${bytes} bytes)]`);
        }
      } else {
        parts.push(`[resource ${uri}]`);
      }
      continue;
    }
    if ((block.type === "image" || block.type === "audio") && block.data) {
      const mime = block.mimeType || `${block.type}/octet-stream`;
      if (dataDir) {
        const saved = saveMediaBlob(dataDir, block.data, mime);
        parts.push(
          `[${block.type} ${mime} (${saved.bytes} bytes) saved to ${saved.path}]`,
        );
      } else {
        const bytes = Buffer.from(block.data, "base64").length;
        parts.push(`[${block.type} ${mime} (${bytes} bytes)]`);
      }
    }
  }
  if (result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent));
  }
  const text = parts.join("\n").trim();
  return {
    text: text || (result.isError ? "mcp tool failed" : "(empty)"),
    isError: Boolean(result.isError),
  };
}

function isHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function resolveHeaderValue(
  value: string,
  env?: Record<string, string>,
): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, key: string) => {
    if (env && typeof env[key] === "string") return env[key];
    return typeof process.env[key] === "string" ? process.env[key]! : "";
  });
}

type JsonRpcMessage = {
  id?: number | string | null;
  result?: unknown;
  error?: { message?: string; code?: number };
};

function parseRpcPayload(
  raw: unknown,
  expectedId: number,
): JsonRpcMessage | null {
  if (Array.isArray(raw)) {
    const found = raw.find(
      (item) =>
        item &&
        typeof item === "object" &&
        (item as JsonRpcMessage).id === expectedId,
    );
    return (found as JsonRpcMessage) || null;
  }
  if (raw && typeof raw === "object") {
    return raw as JsonRpcMessage;
  }
  return null;
}

async function readSseRpcResult(
  body: ReadableStream<Uint8Array>,
  expectedId: number,
): Promise<JsonRpcMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let dataLines: string[] = [];
  let lastMsg: JsonRpcMessage | null = null;

  const flushEvent = (): JsonRpcMessage | null => {
    if (!dataLines.length) return null;
    const payload = dataLines.join("\n").trim();
    dataLines = [];
    if (!payload || payload === "[DONE]") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return null;
    }
    const msg = parseRpcPayload(parsed, expectedId);
    if (!msg) return null;
    if (msg.id === expectedId) return msg;
    if (msg.id !== undefined) lastMsg = msg;
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "") {
          const hit = flushEvent();
          if (hit) {
            await reader.cancel().catch(() => {});
            return hit;
          }
          continue;
        }
        if (line.startsWith(":")) continue;
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
        }
      }
    }
    buf += decoder.decode();
    if (buf.startsWith("data:")) {
      dataLines.push(buf.slice(5).replace(/^ /, ""));
    }
    const finalHit = flushEvent();
    if (finalHit) return finalHit;
    if (lastMsg) return lastMsg;
    throw new Error("mcp sse stream ended without response");
  } finally {
    reader.releaseLock();
  }
}

class HttpMcpSession implements McpClientSession {
  private readonly url: string;
  private readonly launch: McpLaunch;
  private nextId = 1;
  private sessionId?: string;
  private closed = false;
  private readonly controllers = new Set<AbortController>();
  private readonly ready: Promise<void>;

  constructor(launch: McpLaunch) {
    if (!launch.url || !isHttpUrl(launch.url)) {
      throw new Error("invalid MCP url");
    }
    this.url = launch.url;
    this.launch = launch;
    this.ready = this.handshake();
  }

  private buildHeaders(): Headers {
    const headers = new Headers();
    headers.set("Accept", "application/json, text/event-stream");
    headers.set("Content-Type", "application/json");
    headers.set("MCP-Protocol-Version", MCP_PROTOCOL_VERSION);
    if (this.sessionId) {
      headers.set("Mcp-Session-Id", this.sessionId);
    }
    for (const [key, value] of Object.entries(this.launch.headers || {})) {
      if (typeof value !== "string" || !key.trim()) continue;
      headers.set(key, resolveHeaderValue(value, this.launch.env));
    }
    return headers;
  }

  private async handshake(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "guild", version: "0.0.1" },
    });
    await this.notify("notifications/initialized");
  }

  async ensure(): Promise<void> {
    await this.ready;
  }

  async listTools(): Promise<McpToolSummary[]> {
    await this.ready;
    const result = (await this.request("tools/list", {})) as {
      tools?: McpToolSummary[];
    };
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    dataDir?: string,
  ): Promise<{ text: string; isError: boolean }> {
    await this.ready;
    const result = (await this.request("tools/call", {
      name,
      arguments: args,
    })) as McpToolCallResult;
    return formatMcpToolResult(result || {}, dataDir);
  }

  close(): void {
    this.closed = true;
    for (const ctrl of this.controllers) {
      try {
        ctrl.abort();
      } catch {
        /* ignore */
      }
    }
    this.controllers.clear();
    if (this.sessionId) {
      const headers = this.buildHeaders();
      headers.delete("Accept");
      headers.delete("Content-Type");
      this.sessionId = undefined;
      fetch(this.url, {
        method: "DELETE",
        headers,
      }).catch(() => {});
    }
  }

  private async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8_000);
    this.controllers.add(ctrl);
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: "2.0", method, params }),
        signal: ctrl.signal,
      });
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;
      await res.body?.cancel().catch(() => {});
    } catch {
      /* best-effort notification */
    } finally {
      clearTimeout(timer);
      this.controllers.delete(ctrl);
    }
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) throw new Error("mcp session closed");
    const id = this.nextId++;
    const timeoutMs = method === "tools/call" ? 300_000 : 8_000;
    const ctrl = new AbortController();
    const timer = setTimeout(
      () => ctrl.abort(new Error(`mcp timeout: ${method}`)),
      timeoutMs,
    );
    this.controllers.add(ctrl);
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: ctrl.signal,
      });
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300).trim();
        throw new Error(
          `mcp http ${res.status}${detail ? `: ${detail}` : ""}`,
        );
      }
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      let msg: JsonRpcMessage | null;
      if (ct.includes("text/event-stream") && res.body) {
        msg = await readSseRpcResult(res.body, id);
      } else {
        const json = (await res.json()) as unknown;
        msg = parseRpcPayload(json, id);
      }
      if (!msg) throw new Error(`mcp empty response: ${method}`);
      if (msg.error) {
        throw new Error(msg.error.message || "mcp error");
      }
      return msg.result;
    } finally {
      clearTimeout(timer);
      this.controllers.delete(ctrl);
    }
  }
}

class McpSession implements McpClientSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private buf = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private ready: Promise<void>;

  constructor(launch: McpLaunch) {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === "string") env[key] = value;
    }
    Object.assign(env, launch.env || {});
    env.PYTHONUNBUFFERED = "1";
    this.child = spawn(launch.command, launch.args, {
      cwd: launch.cwd || undefined,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    this.child.stderr.on("data", () => {
      /* MCP logs belong on stderr */
    });
    this.child.stdin.on("error", () => {
      /* ignore EPIPE if child exits early */
    });
    this.child.on("error", (err) => {
      for (const wait of this.pending.values()) wait.reject(err);
      this.pending.clear();
    });
    this.child.on("exit", () => {
      const err = new Error("mcp server exited");
      for (const wait of this.pending.values()) wait.reject(err);
      this.pending.clear();
    });
    this.ready = new Promise((resolve, reject) => {
      this.child.once("error", reject);
      this.handshake().then(resolve, reject);
    });
  }

  private async handshake(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "guild", version: "0.0.1" },
    });
    this.notify("notifications/initialized");
  }

  async ensure(): Promise<void> {
    await this.ready;
  }

  async listTools(): Promise<
    { name: string; description?: string; inputSchema?: Record<string, unknown> }[]
  > {
    await this.ready;
    const result = (await this.request("tools/list", {})) as {
      tools?: {
        name: string;
        description?: string;
        inputSchema?: Record<string, unknown>;
      }[];
    };
    return Array.isArray(result.tools) ? result.tools : [];
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    dataDir?: string,
  ): Promise<{ text: string; isError: boolean }> {
    await this.ready;
    const result = (await this.request("tools/call", {
      name,
      arguments: args,
    })) as McpToolCallResult;
    return formatMcpToolResult(result || {}, dataDir);
  }

  close(): void {
    try {
      this.child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }

  private notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mcp timeout: ${method}`));
      }, method === "tools/call" ? 300_000 : 8_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private write(msg: unknown): void {
    const json = JSON.stringify(msg);
    const payload = Buffer.from(json, "utf8");
    this.child.stdin.write(`Content-Length: ${payload.length}\r\n\r\n`);
    this.child.stdin.write(payload);
  }

  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const framed = this.takeFrame();
      if (framed === null) break;
      this.dispatch(framed);
    }
  }

  private takeFrame(): string | null {
    while (true) {
      const headerEnd = this.buf.indexOf("\r\n\r\n");
      if (headerEnd >= 0) {
        const header = this.buf.subarray(0, headerEnd).toString("utf8");
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          this.buf = this.buf.subarray(headerEnd + 4);
          return null;
        }
        const length = Number(match[1]);
        const start = headerEnd + 4;
        if (this.buf.length < start + length) return null;
        const json = this.buf.subarray(start, start + length).toString("utf8");
        this.buf = this.buf.subarray(start + length);
        return json;
      }
      const nl = this.buf.indexOf("\n");
      if (nl < 0) return null;
      const line = this.buf.subarray(0, nl).toString("utf8").trim();
      this.buf = this.buf.subarray(nl + 1);
      if (line.startsWith("{")) return line;
    }
  }

  private dispatch(raw: string): void {
    let msg: { id?: number; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id !== "number") return;
    const wait = this.pending.get(msg.id);
    if (!wait) return;
    this.pending.delete(msg.id);
    if (msg.error) {
      wait.reject(new Error(msg.error.message || "mcp error"));
      return;
    }
    wait.resolve(msg.result);
  }
}

type InflightSession = {
  session: McpClientSession;
  ready: Promise<McpClientSession>;
};

const sessions = new Map<string, McpClientSession>();
const pendingSessions = new Map<string, InflightSession>();

const REDACTED_ENV_VALUE = "***";

export function mcpPath(dataDir: string): string {
  return join(dataDir, "mcp.json");
}

export function readMcpFile(dataDir: string): Record<string, McpLaunch> {
  const file = mcpPath(dataDir);
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      mcpServers?: Record<string, unknown>;
    };
    return normalizeMap(parsed.mcpServers || {});
  } catch {
    return {};
  }
}

export function writeMcpFile(
  dataDir: string,
  servers: Record<string, McpLaunch>,
): void {
  mkdirSync(dataDir, { recursive: true });
  const file = mcpPath(dataDir);
  writeFileSync(file, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, {
    mode: 0o600,
  });
  chmodSync(file, 0o600);
}

/**
 * The wire shape for HTTP. `launch.env` and `launch.headers` can hold API keys
 * or auth tokens, so every value becomes a placeholder; the keys stay so the UI
 * can still show that they are set.
 * Spawning/fetching keeps using the full launch from `listGuildMcp` / `listActiveMcp`.
 */
export function publicMcpServer(server: McpServer): McpServer {
  const launch: McpLaunch = { ...server.launch };
  const env = server.launch?.env;
  if (env && Object.keys(env).length) {
    launch.env = Object.fromEntries(
      Object.keys(env).map((key) => [key, REDACTED_ENV_VALUE]),
    );
  } else {
    delete launch.env;
  }
  const headers = server.launch?.headers;
  if (headers && Object.keys(headers).length) {
    launch.headers = Object.fromEntries(
      Object.keys(headers).map((key) => [key, REDACTED_ENV_VALUE]),
    );
  } else {
    delete launch.headers;
  }
  return { ...server, launch };
}

export function listGuildMcp(dataDir: string): McpServer[] {
  return Object.entries(readMcpFile(dataDir)).map(([name, launch]) => ({
    id: `guild:${name}`,
    name,
    source: "user" as const,
    launch,
    enabled: true,
  }));
}

export function upsertGuildMcp(
  dataDir: string,
  name: string,
  launch: McpLaunch,
): McpServer {
  const slug = sanitize(name) || "server";
  const url = (launch.url || "").trim();
  const command = (launch.command || "").trim();
  if (url) {
    if (!isHttpUrl(url)) {
      throw new Error("MCP url must be http:// or https://");
    }
  } else if (!command) {
    throw new Error("command or url is required");
  }
  const current = readMcpFile(dataDir);
  current[slug] = {
    command: url ? "" : command,
    args: url ? [] : launch.args || [],
    ...(url ? { url } : {}),
    ...(launch.env && Object.keys(launch.env).length ? { env: launch.env } : {}),
    ...(launch.headers && Object.keys(launch.headers).length
      ? { headers: launch.headers }
      : {}),
    ...(!url && launch.cwd ? { cwd: launch.cwd } : {}),
  };
  writeMcpFile(dataDir, current);
  dropSession(slug);
  return {
    id: `guild:${slug}`,
    name: slug,
    source: "user",
    launch: current[slug],
    enabled: true,
  };
}

export function removeGuildMcp(dataDir: string, name: string): { ok: true } {
  const current = readMcpFile(dataDir);
  const slug = name.replace(/^guild:/, "");
  if (!current[slug]) throw new Error("mcp server not found");
  delete current[slug];
  writeMcpFile(dataDir, current);
  dropSession(slug);
  return { ok: true };
}

export function listHostMcp(home = homedir()): McpServer[] {
  const out: McpServer[] = [];
  const seen = new Set<string>();
  const push = (item: McpServer) => {
    const key = item.name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...item, enabled: true });
  };
  for (const item of readClaudeMcp(join(home, ".claude.json"), "Claude")) {
    push(item);
  }
  for (const item of readJsonMcp(join(home, ".cursor", "mcp.json"), "Cursor")) {
    push(item);
  }
  for (const item of readCodexMcp(join(home, ".codex", "config.toml"), "Codex")) {
    push(item);
  }
  return out;
}

/**
 * Whether host MCP configs (~/.claude.json, ~/.cursor/mcp.json, ~/.codex/config.toml)
 * load automatically alongside {GUILD_HOME}/mcp.json.
 * Defaults on to match README/SECURITY.md and existing tests; set
 * GUILD_ALLOW_HOST_MCP=0 (or false/no/off) to require explicit import.
 */
export function hostMcpEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.GUILD_ALLOW_HOST_MCP ?? "1").trim().toLowerCase();
  if (!raw) return true;
  return raw !== "0" && raw !== "false" && raw !== "no" && raw !== "off";
}

export function listActiveMcp(
  dataDir: string,
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): McpServer[] {
  const guild = listGuildMcp(dataDir);
  if (!hostMcpEnabled(env)) return guild;
  const taken = new Set(guild.map((server) => server.name.toLowerCase()));
  const host = listHostMcp(home).filter(
    (server) => !taken.has(server.name.toLowerCase()),
  );
  return guild.concat(host);
}

export function importHostMcp(dataDir: string, hostId: string): McpServer {
  const hit = listHostMcp().find((item) => item.id === hostId);
  if (!hit) throw new Error("host mcp not found");
  return upsertGuildMcp(dataDir, hit.name, hit.launch);
}

export async function listMcpToolRefs(
  dataDir: string,
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<McpToolRef[]> {
  const listed = await Promise.all(
    listActiveMcp(dataDir, home, env).map(async (server) => {
      if (server.launch.url && !isHttpUrl(server.launch.url) && !server.launch.command) {
        return [];
      }
      try {
        const session = await sessionFor(server);
        const tools = await session.listTools();
        return tools.slice(0, 40).map((tool) => ({
          callName: callName(server.name, tool.name),
          server: server.name,
          tool: tool.name,
          description: `[MCP ${server.name}] ${tool.description || tool.name}`,
          inputSchema: asObjectSchema(tool.inputSchema),
        }));
      } catch {
        return [];
      }
    }),
  );
  return listed.flat().slice(0, 80);
}

export async function callMcpTool(
  dataDir: string,
  call: string,
  args: Record<string, unknown>,
  catalog: McpToolRef[] = [],
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ text: string; isError: boolean }> {
  const ref =
    catalog.find((item) => item.callName === call) || parseCallName(call);
  if (!ref) return { text: `unknown mcp tool: ${call}`, isError: true };
  const server = listActiveMcp(dataDir, home, env).find(
    (item) => item.name === ref.server,
  );
  if (!server) return { text: `mcp server not connected: ${ref.server}`, isError: true };
  try {
    const session = await sessionFor(server);
    return await session.callTool(ref.tool, args, dataDir);
  } catch (error) {
    dropSession(server.name);
    return {
      text: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}

export function callName(server: string, tool: string): string {
  const raw = `mcp__${sanitize(server)}__${sanitize(tool)}`;
  return raw.slice(0, 64);
}

function parseCallName(
  call: string,
): { server: string; tool: string; callName: string } | null {
  if (!call.startsWith("mcp__")) return null;
  const rest = call.slice("mcp__".length);
  const idx = rest.indexOf("__");
  if (idx <= 0) return null;
  return {
    server: rest.slice(0, idx),
    tool: rest.slice(idx + 2),
    callName: call,
  };
}

async function sessionFor(server: McpServer): Promise<McpClientSession> {
  const hit = sessions.get(server.name);
  if (hit) return hit;
  const inflight = pendingSessions.get(server.name);
  if (inflight) return inflight.ready;
  const session: McpClientSession =
    server.launch.url && (!server.launch.command || isHttpUrl(server.launch.url))
      ? new HttpMcpSession(server.launch)
      : new McpSession(server.launch);
  let entry!: InflightSession;
  const ready = (async () => {
    try {
      await session.ensure();
    } catch (error) {
      session.close();
      throw error;
    }
    if (pendingSessions.get(server.name) !== entry) {
      session.close();
      throw new Error("mcp session dropped");
    }
    sessions.set(server.name, session);
    return session;
  })();
  entry = { session, ready };
  pendingSessions.set(server.name, entry);
  try {
    return await ready;
  } finally {
    if (pendingSessions.get(server.name) === entry) {
      pendingSessions.delete(server.name);
    }
  }
}

function dropSession(name: string): void {
  const inflight = pendingSessions.get(name);
  pendingSessions.delete(name);
  const hit = sessions.get(name);
  if (hit) sessions.delete(name);
  if (inflight && inflight.session !== hit) inflight.session.close();
  if (hit) hit.close();
}

export function closeMcpSessions(): void {
  const names = new Set([...sessions.keys(), ...pendingSessions.keys()]);
  for (const name of names) dropSession(name);
}

function asObjectSchema(
  schema: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (schema && schema.type === "object") return schema;
  return { type: "object", properties: {} };
}

function sanitize(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
}

function normalizeMap(raw: Record<string, unknown>): Record<string, McpLaunch> {
  const out: Record<string, McpLaunch> = {};
  for (const [name, value] of Object.entries(raw)) {
    const launch = asLaunch(value);
    if (launch) out[sanitize(name) || name] = launch;
  }
  return out;
}

function asLaunch(value: unknown): McpLaunch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const command = typeof rec.command === "string" ? rec.command.trim() : "";
  const url = typeof rec.url === "string" ? rec.url.trim() : "";
  const args = Array.isArray(rec.args)
    ? rec.args.filter((item): item is string => typeof item === "string")
    : [];
  const env =
    rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
      ? Object.fromEntries(
          Object.entries(rec.env as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : undefined;
  const headers =
    rec.headers && typeof rec.headers === "object" && !Array.isArray(rec.headers)
      ? Object.fromEntries(
          Object.entries(rec.headers as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : undefined;
  const cwd = typeof rec.cwd === "string" ? rec.cwd : undefined;
  if (!command && !url) return null;
  return { command, args, env, headers, cwd, url: url || undefined };
}

function readJsonMcp(file: string, host: string): McpServer[] {
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      mcpServers?: Record<string, unknown>;
    };
    return Object.entries(normalizeMap(parsed.mcpServers || {})).map(
      ([name, launch]) => ({
        id: `${host.toLowerCase()}:${name}`,
        name,
        source: "host" as const,
        host,
        launch,
        enabled: false,
      }),
    );
  } catch {
    return [];
  }
}

function readClaudeMcp(file: string, host: string): McpServer[] {
  return readJsonMcp(file, host);
}

function readCodexMcp(file: string, host: string): McpServer[] {
  if (!existsSync(file)) return [];
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const blocks = new Map<string, Record<string, string>>();
  let current: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = line.match(/^\[mcp_servers\.([^\].]+)\]$/);
    if (header) {
      current = header[1];
      if (!blocks.has(current)) blocks.set(current, {});
      continue;
    }
    const envHeader = line.match(/^\[mcp_servers\.([^\]]+)\.env\]$/);
    if (envHeader) {
      current = `${envHeader[1]}__env`;
      if (!blocks.has(current)) blocks.set(current, {});
      continue;
    }
    const headersHeader = line.match(/^\[mcp_servers\.([^\]]+)\.(?:http_)?headers\]$/);
    if (headersHeader) {
      current = `${headersHeader[1]}__headers`;
      if (!blocks.has(current)) blocks.set(current, {});
      continue;
    }
    if (current && /^[a-zA-Z0-9_"-]+\s*=/.test(line)) {
      const eq = line.indexOf("=");
      const key = unquote(line.slice(0, eq).trim());
      const val = line.slice(eq + 1).trim();
      blocks.get(current)![key] = val;
    }
    if (line.startsWith("[") && !line.startsWith("[mcp_servers.")) current = null;
  }
  const out: McpServer[] = [];
  for (const [name, fields] of blocks) {
    if (name.endsWith("__env") || name.endsWith("__headers")) continue;
    const envBlock = blocks.get(`${name}__env`) || {};
    const headersBlock = blocks.get(`${name}__headers`) || {};
    const command = unquote(fields.command || "");
    const url = unquote(fields.url || "");
    if (!command && !url) continue;
    const headers = Object.fromEntries(
      Object.entries(headersBlock).map(([key, value]) => [key, unquote(value)]),
    );
    out.push({
      id: `${host.toLowerCase()}:${name}`,
      name,
      source: "host",
      host,
      launch: {
        command,
        args: parseTomlArray(fields.args || ""),
        env: Object.fromEntries(
          Object.entries(envBlock).map(([key, value]) => [key, unquote(value)]),
        ),
        ...(Object.keys(headers).length ? { headers } : {}),
        url: url || undefined,
      },
      enabled: false,
    });
  }
  return out;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  const m = trimmed.match(/^"(.*)"$/);
  if (m) return m[1].replace(/\\"/g, '"');
  return trimmed;
}

function parseTomlArray(value: string): string[] {
  const inner = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (!inner.trim()) return [];
  return inner
    .split(",")
    .map((item) => unquote(item.trim()))
    .filter(Boolean);
}
