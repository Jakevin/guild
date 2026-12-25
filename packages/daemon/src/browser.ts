import { spawn, type ChildProcess } from "node:child_process";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chromeBinary, freePort } from "./chrome-launch.ts";
import { generatedDir, generatedPublicPath } from "./image-gen.ts";
import { defaultDataDir } from "./store.ts";
import type { ToolOutcome } from "./tools.ts";

export { chromeBinary };

/**
 * Real-profile browsing follows Hermes (nousresearch/hermes-agent
 * hermes_cli/browser_connect.py): never CDP the live profile (Chrome 136+).
 * Snapshot last_used auth into ~/.guild/browser-profile/chrome, drive the copy.
 * On by default (GUILD_BROWSER_REAL_PROFILE=1). Set 0 for throwaway; turning off deletes the snapshot.
 */
export const SNAPSHOT_DONE_MARKER = ".guild-snapshot-complete";

const AUTH_REFRESH = [
  "Cookies",
  "Network/Cookies",
  "Login Data",
  "Login Data For Account",
  "Web Data",
  "Preferences",
];

const SQLITE_AUTH_DBS = new Set([
  "Cookies",
  "Login Data",
  "Login Data For Account",
  "Web Data",
]);

const EXACT_TREE_IGNORE = new Set([
  "Extensions",
  "Local Extension Settings",
  "Service Worker",
  "IndexedDB",
  "Crash Reports",
  "Crashpad",
  "Snapshots",
  "optimization_guide_model_store",
  "Safe Browsing",
  "SafetyTips",
  "OnDeviceHeadSuggestModel",
  "segmentation_platform",
  "Sync Data",
  "Shared Dictionary",
  "RunningChromeVersion",
  "SingletonSocket",
  "BrowserMetrics-spare.pma",
  ...SQLITE_AUTH_DBS,
]);

export type BrowserAction =
  | "open"
  | "navigate"
  | "snapshot"
  | "click"
  | "type"
  | "press"
  | "screenshot"
  | "close";

type Session = {
  proc: ChildProcess;
  port: number;
  userDataDir: string;
  real: boolean;
  ws: WebSocket;
  seq: number;
  pending: Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>;
};

let session: Session | null = null;
let sessionPromise: Promise<Session> | null = null;

export function realProfileEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.GUILD_BROWSER_REAL_PROFILE ?? "1").trim().toLowerCase();
  if (!raw) return true;
  return raw !== "0" && raw !== "false" && raw !== "no" && raw !== "off";
}

export function allowPrivateBrowserUrls(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.GUILD_BROWSER_ALLOW_PRIVATE ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function isPrivateOrReservedIpv4([a, b]: [number, number, number, number]): boolean {
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  return false;
}

function parseIpv6Groups(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  const lastColon = addr.lastIndexOf(":");
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4Octets(addr.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(":");
    const out: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };
  const left = parseSide(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrReservedIp(ip: string): boolean {
  let addr = String(ip || "").trim();
  if (addr.startsWith("[") && addr.endsWith("]")) addr = addr.slice(1, -1);
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  const v4 = parseIpv4Octets(addr);
  if (v4) return isPrivateOrReservedIpv4(v4);
  const v6 = parseIpv6Groups(addr);
  if (!v6) return false;
  const allZero = v6.every((g) => g === 0);
  if (allZero) return true; // ::
  if (v6.slice(0, 7).every((g) => g === 0) && v6[7] === 1) return true; // ::1
  if ((v6[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((v6[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  const isV4Mapped = v6.slice(0, 5).every((g) => g === 0) && v6[5] === 0xffff;
  const isV4Compat = v6.slice(0, 6).every((g) => g === 0);
  const isNat64 =
    v6[0] === 0x0064 &&
    v6[1] === 0xff9b &&
    v6.slice(2, 6).every((g) => g === 0);
  if (isV4Mapped || isV4Compat || isNat64) {
    return isPrivateOrReservedIpv4([
      (v6[6] >> 8) & 0xff,
      v6[6] & 0xff,
      (v6[7] >> 8) & 0xff,
      v6[7] & 0xff,
    ]);
  }
  return false;
}

type LookupAll = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string }>>;

const BLOCKED_BROWSER_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
]);

export async function assertSafeBrowserUrl(
  url: string,
  options: { env?: NodeJS.ProcessEnv; lookup?: LookupAll } = {},
): Promise<URL> {
  const raw = String(url || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`invalid browser url: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`refused browser url scheme: ${parsed.protocol}`);
  }
  if (allowPrivateBrowserUrls(options.env ?? process.env)) return parsed;
  let host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host) throw new Error(`invalid browser url: ${raw}`);
  if (BLOCKED_BROWSER_HOSTS.has(host) || host.endsWith(".localhost")) {
    throw new Error(`refused private browser url host: ${host}`);
  }
  if (isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`refused private browser url host: ${host}`);
    }
    return parsed;
  }
  const resolver = options.lookup ?? dnsLookup;
  let records: Array<{ address: string }>;
  try {
    const looked = await resolver(host, { all: true, verbatim: true });
    records = Array.isArray(looked) ? looked : [looked];
  } catch {
    throw new Error(`refused browser url host (DNS lookup failed): ${host}`);
  }
  if (!records.length) {
    throw new Error(`refused browser url host (DNS lookup failed): ${host}`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(
        `refused private browser url target: ${host} -> ${record.address}`,
      );
    }
  }
  return parsed;
}

export function chromeUserDataDir(home = homedir(), platform = process.platform): string {
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "Google", "Chrome");
  }
  if (platform === "win32") {
    const local = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    return join(local, "Google", "Chrome", "User Data");
  }
  return join(home, ".config", "google-chrome");
}

export function lastUsedProfile(userDataDir: string): string {
  let name = "Default";
  const path = join(userDataDir, "Local State");
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as {
        profile?: { last_used?: string };
      };
      const raw = parsed.profile?.last_used;
      if (typeof raw === "string" && raw.trim()) name = raw.trim();
    } catch {
      name = "Default";
    }
  }
  return isDir(join(userDataDir, name)) ? name : "Default";
}

export function snapshotDir(dataDir: string): string {
  return join(dataDir, "browser-profile", "chrome");
}

export function ephemeralDir(dataDir: string): string {
  return join(dataDir, "browser-ephemeral");
}

export function cleanupRealProfileSnapshots(dataDir: string): void {
  const root = join(dataDir, "browser-profile");
  if (existsSync(root)) rmSync(root, { recursive: true, force: true });
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function snapshotIgnore(name: string): boolean {
  if (EXACT_TREE_IGNORE.has(name)) return true;
  if (name.includes("Cache")) return true;
  if (name.startsWith("Extension")) return true;
  if (name.startsWith("BrowserMetrics")) return true;
  if (name.startsWith("OptimizationGuide")) return true;
  if (name.startsWith("History")) return true;
  if (name.startsWith("Favicons")) return true;
  if (name.startsWith("Singleton")) return true;
  return (
    name.endsWith(".tmp") ||
    name.endsWith("-journal") ||
    name.endsWith("-wal") ||
    name.endsWith("-shm")
  );
}

function stripSqliteSidecars(file: string): void {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    rmSync(`${file}${suffix}`, { force: true });
  }
}

function secureSnapshotRoot(path: string): void {
  try {
    mkdirSync(path, { recursive: true });
    chmodSync(path, 0o700);
  } catch {
    /* Windows / best-effort */
  }
}

function sqlPath(path: string): string {
  return `'${path.replaceAll("'", "''")}'`;
}

export function copyAuthFile(srcFile: string, destFile: string): boolean {
  mkdirSync(dirname(destFile), { recursive: true });
  if (SQLITE_AUTH_DBS.has(basename(srcFile))) {
    try {
      if (existsSync(destFile)) rmSync(destFile, { force: true });
      const source = new DatabaseSync(srcFile, { readOnly: true, timeout: 5000 });
      try {
        source.exec(`VACUUM INTO ${sqlPath(destFile)}`);
      } finally {
        source.close();
      }
      stripSqliteSidecars(destFile);
      return true;
    } catch {
      /* raw copy — text fixtures and non-DB files */
    }
  }
  try {
    cpSync(srcFile, destFile, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** Overlay last_used auth into the copy's Default. Returns how many SQLite DBs failed. */
export function copyAuthProfile(srcProfile: string, destProfile: string): number {
  mkdirSync(destProfile, { recursive: true });
  let failedDbs = 0;
  for (const rel of AUTH_REFRESH) {
    const from = join(srcProfile, ...rel.split("/"));
    if (!isFile(from)) continue;
    const ok = copyAuthFile(from, join(destProfile, ...rel.split("/")));
    if (!ok && SQLITE_AUTH_DBS.has(basename(from))) failedDbs += 1;
  }
  return failedDbs;
}

function copyProfileTree(srcProfile: string, destProfile: string): void {
  mkdirSync(destProfile, { recursive: true });
  cpSync(srcProfile, destProfile, {
    recursive: true,
    force: true,
    filter: (from) => from === srcProfile || !snapshotIgnore(basename(from)),
  });
}

function cookieDb(src: string, sourceProfile: string): string | null {
  for (const rel of ["Network/Cookies", "Cookies"]) {
    const candidate = join(src, sourceProfile, ...rel.split("/"));
    if (isFile(candidate)) return candidate;
  }
  return null;
}

export function profileIsLocked(src: string, sourceProfile: string): boolean {
  const db = cookieDb(src, sourceProfile);
  if (!db) return false;
  try {
    const fd = openSync(db, "r");
    closeSync(fd);
    return false;
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code: unknown }).code)
        : "";
    return code === "EPERM" || code === "EACCES";
  }
}

function pinLocalStateDefault(root: string, srcLocalState: string): void {
  let parsed: Record<string, unknown> = {};
  if (isFile(srcLocalState)) {
    try {
      parsed = JSON.parse(readFileSync(srcLocalState, "utf8")) as Record<
        string,
        unknown
      >;
    } catch {
      parsed = {};
    }
  }
  const profile =
    parsed.profile && typeof parsed.profile === "object"
      ? (parsed.profile as Record<string, unknown>)
      : {};
  profile.last_used = "Default";
  parsed.profile = profile;
  writeFileSync(join(root, "Local State"), `${JSON.stringify(parsed)}\n`);
}

export function syncRealProfile(
  dataDir: string,
  home = homedir(),
  platform = process.platform,
): string {
  const userData = chromeUserDataDir(home, platform);
  if (!isDir(userData)) {
    throw new Error(`no Chrome user-data dir at ${userData}`);
  }
  const leaf = lastUsedProfile(userData);
  const srcProfile = join(userData, leaf);
  if (!isDir(srcProfile)) {
    throw new Error(`Chrome profile "${leaf}" not found under ${userData}`);
  }
  if (profileIsLocked(userData, leaf)) {
    throw new Error(
      "Chrome is running and has its profile locked, so login data can't be copied. Fully quit the browser (including any background/tray instance) and retry, or set GUILD_BROWSER_REAL_PROFILE=0.",
    );
  }
  const root = snapshotDir(dataDir);
  const dest = join(root, "Default");
  const parent = dirname(root);
  mkdirSync(root, { recursive: true });
  secureSnapshotRoot(parent);
  secureSnapshotRoot(root);
  pinLocalStateDefault(root, join(userData, "Local State"));
  const marker = join(root, SNAPSHOT_DONE_MARKER);
  const populated = isFile(marker);
  if (!populated) {
    rmSync(dest, { recursive: true, force: true });
    try {
      copyProfileTree(srcProfile, dest);
    } catch {
      /* per-file skip is non-fatal; auth overlay is the source of truth */
    }
  }
  const failedDbs = copyAuthProfile(srcProfile, dest);
  if (failedDbs) {
    throw new Error(
      `could not read the Chrome profile's login data (${failedDbs} database(s) locked). Close Chrome and retry, or set GUILD_BROWSER_REAL_PROFILE=0.`,
    );
  }
  for (const leftover of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
    rmSync(join(root, leftover), { force: true });
  }
  writeFileSync(marker, `${leaf}\n`);
  return root;
}

async function waitJson(url: string, ms = 20_000): Promise<unknown> {
  const deadline = Date.now() + ms;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(800) });
      if (res.ok) return await res.json();
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Chrome DevTools did not come up: ${last}`);
}

function sendCdp(sess: Session, method: string, params?: Record<string, unknown>): Promise<unknown> {
  const id = ++sess.seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      sess.pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 25_000);
    sess.pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    sess.ws.send(JSON.stringify({ id, method, params }));
  });
}

async function attachPage(sess: Session): Promise<void> {
  const list = (await waitJson(`http://127.0.0.1:${sess.port}/json/list`, 8_000)) as {
    type?: string;
    webSocketDebuggerUrl?: string;
  }[];
  const page = (Array.isArray(list) ? list : []).find(
    (item) => item.type === "page" && item.webSocketDebuggerUrl,
  );
  const url = page?.webSocketDebuggerUrl;
  if (!url) throw new Error("Chrome has no page target for CDP");
  const old = sess.ws;
  if (old && old.readyState === WebSocket.OPEN) {
    for (const wait of sess.pending.values()) {
      wait.reject(new Error("CDP websocket closed"));
    }
    sess.pending.clear();
    sess.ws = null as unknown as WebSocket;
    try {
      old.close();
    } catch {
      /* ignore */
    }
  }
  await openWs(sess, url);
  await sendCdp(sess, "Page.enable");
  await sendCdp(sess, "Runtime.enable");
}

function openWs(sess: Session, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    sess.ws = ws;
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          id?: number;
          error?: { message?: string };
          result?: unknown;
        };
        if (typeof msg.id !== "number") return;
        const wait = sess.pending.get(msg.id);
        if (!wait) return;
        sess.pending.delete(msg.id);
        if (msg.error) wait.reject(new Error(msg.error.message || "CDP error"));
        else wait.resolve(msg.result);
      } catch {
        /* ignore */
      }
    });
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => {
      if (sess.ws !== ws) return;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(new Error("CDP websocket failed"));
    });
    ws.addEventListener("close", () => {
      if (sess.ws !== ws) return;
      for (const wait of sess.pending.values()) {
        wait.reject(new Error("CDP websocket closed"));
      }
      sess.pending.clear();
    });
  });
}

async function launchChrome(dataDir: string, env: NodeJS.ProcessEnv): Promise<Session> {
  const bin = chromeBinary();
  if (!bin) throw new Error("Chrome / Chromium / Edge / Brave not found");
  const real = realProfileEnabled(env);
  if (!real) cleanupRealProfileSnapshots(dataDir);
  const userDataDir = real ? syncRealProfile(dataDir) : ephemeralDir(dataDir);
  mkdirSync(userDataDir, { recursive: true });
  const port = await freePort();
  const args = [
    `--remote-debugging-port=${port}`,
    `--remote-debugging-address=127.0.0.1`,
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
  ];
  if (real) args.push("--profile-directory=Default");
  const proc = spawn(bin, args, {
    stdio: "ignore",
    detached: false,
  });
  const sess: Session = {
    proc,
    port,
    userDataDir,
    real,
    ws: null as unknown as WebSocket,
    seq: 0,
    pending: new Map(),
  };
  try {
    await waitJson(`http://127.0.0.1:${port}/json/version`, 20_000);
    await attachPage(sess);
  } catch (error) {
    proc.kill("SIGTERM");
    throw error;
  }
  session = sess;
  return sess;
}

export async function closeBrowser(): Promise<void> {
  const sess = session;
  session = null;
  if (!sess) return;
  try {
    sess.ws.close();
  } catch {
    /* ignore */
  }
  try {
    sess.proc.kill("SIGTERM");
  } catch {
    /* ignore */
  }
}

async function ensureSession(dataDir: string, env: NodeJS.ProcessEnv): Promise<Session> {
  const wantReal = realProfileEnabled(env);
  if (session && session.real === wantReal && session.proc.exitCode === null) {
    return session;
  }
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    try {
      await closeBrowser();
      return await launchChrome(dataDir, env);
    } finally {
      sessionPromise = null;
    }
  })();
  return sessionPromise;
}

type AxNode = {
  ref: string;
  tag: string;
  role?: string;
  name: string;
  href?: string;
};

const SNAPSHOT_JS = `(() => {
  const els = [...document.querySelectorAll("a, button, input, textarea, select, [role='button'], [role='link'], [contenteditable='true']")];
  return els.slice(0, 80).map((el, i) => {
    const ref = "e" + (i + 1);
    el.setAttribute("data-guild-ref", ref);
    const name = (el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("placeholder") || "").replace(/\\s+/g, " ").trim().slice(0, 80);
    return {
      ref: "@" + ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role") || undefined,
      name,
      href: el.href || undefined,
    };
  });
})()`;

async function evaluate<T>(sess: Session, expression: string): Promise<T> {
  const result = (await sendCdp(sess, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as { result?: { value?: T; description?: string }; exceptionDetails?: { text?: string } };
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "page JS error");
  }
  return result.result?.value as T;
}

async function snapshotText(sess: Session): Promise<string> {
  const url = await evaluate<string>(sess, "location.href");
  const title = await evaluate<string>(sess, "document.title");
  const nodes = (await evaluate<AxNode[]>(sess, SNAPSHOT_JS)) || [];
  const lines = nodes.map((node) => {
    const extra = node.href ? ` ${node.href}` : "";
    return `${node.ref} <${node.tag}> ${node.name}${extra}`.trim();
  });
  return [`${title} — ${url}`, ...lines].join("\n") || "(empty page)";
}

function parseRef(raw: string): string {
  const cleaned = raw.trim().replace(/^@/, "");
  return /^e\d+$/.test(cleaned) ? cleaned : "";
}

export async function runBrowser(
  args: Record<string, unknown>,
  input: {
    dataDir?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  } = {},
): Promise<ToolOutcome> {
  if (input.signal?.aborted) {
    const err = new Error("aborted");
    err.name = "AbortError";
    throw err;
  }
  const env = input.env ?? process.env;
  const dataDir = input.dataDir ?? defaultDataDir(env);
  const action = String(args.action || args.command || "snapshot").trim().toLowerCase() as BrowserAction;
  const onAbort = () => {
    closeBrowser().catch(() => {});
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (action === "close") {
      await closeBrowser();
      return { text: "browser closed", isError: false };
    }
    let safeUrl: URL | null = null;
    if (action === "open" || action === "navigate") {
      const url = String(args.url || "").trim();
      if (!url) return { text: "browser open needs a url", isError: true };
      safeUrl = await assertSafeBrowserUrl(url, { env });
    }
    const sess = await ensureSession(dataDir, env);
    const mode = sess.real ? "real-profile" : "ephemeral";
    if (action === "open" || action === "navigate") {
      await sendCdp(sess, "Page.navigate", { url: safeUrl!.href });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      try {
        await attachPage(sess);
      } catch {
        /* keep existing ws */
      }
      const snap = await snapshotText(sess);
      return { text: `[${mode}]\n${snap}`, isError: false };
    }
    if (action === "snapshot") {
      const snap = await snapshotText(sess);
      return { text: `[${mode}]\n${snap}`, isError: false };
    }
    if (action === "click") {
      const ref = parseRef(String(args.ref || ""));
      if (!ref) return { text: "browser click needs ref like @e1", isError: true };
      await evaluate(sess, `document.querySelector('[data-guild-ref="${ref}"]')?.click()`);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const snap = await snapshotText(sess);
      return { text: `[${mode}] clicked @${ref}\n${snap}`, isError: false };
    }
    if (action === "type") {
      const ref = parseRef(String(args.ref || ""));
      const text = String(args.text ?? "");
      if (!ref) return { text: "browser type needs ref like @e1", isError: true };
      const js = `(() => {
        const el = document.querySelector('[data-guild-ref="${ref}"]');
        if (!el) return "missing";
        el.focus();
        if ("value" in el) el.value = ${JSON.stringify(text)};
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return "ok";
      })()`;
      const status = await evaluate<string>(sess, js);
      if (status === "missing") return { text: `no element @${ref}`, isError: true };
      return { text: `[${mode}] typed into @${ref}`, isError: false };
    }
    if (action === "press") {
      const key = String(args.text || args.key || "Enter");
      await sendCdp(sess, "Input.dispatchKeyEvent", { type: "keyDown", key });
      await sendCdp(sess, "Input.dispatchKeyEvent", { type: "keyUp", key });
      return { text: `[${mode}] pressed ${key}`, isError: false };
    }
    if (action === "screenshot") {
      const result = (await sendCdp(sess, "Page.captureScreenshot", {
        format: "png",
      })) as { data?: string };
      if (!result.data) return { text: "screenshot failed", isError: true };
      const name = `${randomUUID()}.png`;
      const dir = generatedDir(dataDir);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), Buffer.from(result.data, "base64"));
      const publicPath = generatedPublicPath(name);
      return { text: `[${mode}] screenshot\n![page](${publicPath})`, isError: false };
    }
    return { text: `unknown browser action: ${action}`, isError: true };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    const text = error instanceof Error ? error.message : String(error);
    return { text, isError: true };
  } finally {
    input.signal?.removeEventListener("abort", onAbort);
  }
}

export function resetBrowserForTests(): void {
  session = null;
}
