import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { snapshotBeforeWrite } from "../checkpoints.ts";
import { runHooks } from "../hooks.ts";
import { listHostSkills } from "../host-skills.ts";
import { redactSecrets } from "../memory.ts";
import { wrapShellCommand } from "../os-sandbox.ts";
import {
  defaultWorkspace,
  gateTool,
  parseSandbox,
  resolveToolPath,
} from "../workspace.ts";
import {
  isTruncatedToolArgs,
  knownToolNames,
  unknownToolMessage,
} from "./definitions.ts";
import { renderSkillContent, skillBundleDir, skillKey } from "./format.ts";
import type {
  SkillRef,
  SpawnHandle,
  ToolContext,
  ToolOutcome,
  ToolTrace,
} from "./types.ts";

const HOME = homedir();
export const OUTPUT_CAP = 16_000;
const RUN_CAPTURE_CAP = 512_000;
const SPILL_HEAD_CHARS = 10_000;
const SPILL_TAIL_CHARS = 4_000;
const SPILL_DIR_PARTS = ["cache", "tool-output"] as const;
export const SPILL_TTL_MS = 24 * 60 * 60 * 1000;

/** Pin the turn's handle Map before dispatch spreads a rest clone. */
export function attachSpawnHandles(ctx: ToolContext): Map<string, SpawnHandle> {
  if (!ctx.spawnHandles) ctx.spawnHandles = new Map();
  return ctx.spawnHandles;
}

/** Stall/round wrap is not User Stop; still stop leftover background children. */
export function abortBackgroundSpawns(ctx: ToolContext): void {
  const handles = ctx.spawnHandles;
  if (!handles) return;
  for (const handle of handles.values()) {
    handle.abort?.abort();
  }
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext = {},
): Promise<ToolOutcome> {
  try {
    if (isTruncatedToolArgs(args)) {
      return {
        text: "tool arguments were truncated by the output token limit; do not retry the same call unchanged",
        isError: true,
      };
    }
    const refused = gateTool(name, args, ctx);
    if (refused) return refused;
    attachSpawnHandles(ctx);
    const hints: string[] = [];
    if (ctx.dataDir?.trim()) {
      const pre = await runHooks(
        {
          event: "PreToolUse",
          tool: name,
          args,
          roomId: ctx.roomId,
          sandbox: parseSandbox(ctx.sandbox),
        },
        {
          dataDir: ctx.dataDir,
          cwd: ctx.workspace,
          env: ctx.env,
          signal: ctx.signal,
        },
      );
      if (pre.blocked) {
        return { text: pre.reason || "blocked by PreToolUse hook", isError: true };
      }
      hints.push(...pre.hints);
    }
    const outcome = ctx.dispatch
      ? await ctx.dispatch(name, args, ctx)
      : await builtinExecute(name, args, ctx);
    if (ctx.dataDir?.trim()) {
      const post = await runHooks(
        {
          event: "PostToolUse",
          tool: name,
          args,
          roomId: ctx.roomId,
          sandbox: parseSandbox(ctx.sandbox),
          outcome,
        },
        {
          dataDir: ctx.dataDir,
          cwd: ctx.workspace,
          env: ctx.env,
          signal: ctx.signal,
        },
      );
      hints.push(...post.hints);
    }
    if (hints.length) {
      return {
        ...outcome,
        text: outcome.text ? `${outcome.text}\n${hints.join("\n")}` : hints.join("\n"),
      };
    }
    return outcome;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return {
      text: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}

export async function builtinExecute(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext = {},
): Promise<ToolOutcome> {
  try {
    // workspace_write resolves relative paths from the workspace root, which
    // defaults to the guild checkout (same root gateTool checks against).
    const pathBase =
      parseSandbox(ctx.sandbox) !== "full_access"
        ? resolveToolPath(ctx.workspace?.trim() || defaultWorkspace())
        : HOME;
    if (name === "run") {
      return await runCommand(
        asString(args.command),
        typeof args.workdir === "string" ? args.workdir : "",
        pathBase,
        {
          timeoutSec: optionalTimeoutSec(args.timeout),
          signal: ctx.signal,
          dataDir: ctx.dataDir,
          roomId: ctx.roomId,
          env: ctx.env,
        },
      );
    }
    if (name === "read") return readFile(asString(args.path), pathBase, ctx);
    if (name === "write") {
      if (ctx.allowWrite === false) {
        return { text: "this subagent is read-only; write is disabled", isError: true };
      }
      return writeFile(
        asString(args.path),
        asString(args.content, true),
        pathBase,
        ctx,
      );
    }
    if (name === "list") return listDir(asString(args.path), pathBase);
    if (name === "skill") return loadSkill(asString(args.name), ctx.skills ?? [], ctx);
    if (name === "spawn") {
      const { runSpawnJobs } = await import("../subagent.ts");
      return runSpawnJobs(args, ctx);
    }
    if (name === "read_spawn") {
      const { readSpawn } = await import("../subagent.ts");
      return readSpawn(args, ctx);
    }
    if (name === "image_gen") {
      const { generateImage } = await import("../image-gen.ts");
      return generateImage({
        prompt: asString(args.prompt),
        aspectRatio:
          typeof args.aspect_ratio === "string" ? args.aspect_ratio : "",
        dataDir: ctx.dataDir,
        env: ctx.env,
      });
    }
    if (name === "tts") {
      const { generateSpeech } = await import("../tts.ts");
      const out = await generateSpeech({
        text: asString(args.text),
        voice: typeof args.voice === "string" ? args.voice : "",
        dataDir: ctx.dataDir,
        signal: ctx.signal,
      });
      return { text: out.text, isError: Boolean(out.isError) };
    }
    if (name === "cronjob") {
      return {
        text: "cronjob needs guildd (the cron plugin)",
        isError: true,
      };
    }
    if (name === "browser") {
      const { runBrowser } = await import("../browser.ts");
      return runBrowser(args, {
        dataDir: ctx.dataDir,
        env: ctx.env,
        signal: ctx.signal,
      });
    }
    if (name === "computer") {
      const { runComputer } = await import("../computer.ts");
      return runComputer(args, ctx);
    }
    if (name.startsWith("mcp__")) {
      const { callMcpTool } = await import("../mcp.ts");
      if (!ctx.dataDir) return { text: "mcp needs a dataDir", isError: true };
      return callMcpTool(ctx.dataDir, name, args, ctx.mcpTools ?? [], undefined, ctx.env);
    }
    return { text: unknownToolMessage(name, knownToolNames(ctx)), isError: true };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return {
      text: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}

export function emitProgress(
  ctx: ToolContext,
  traces: ToolTrace[],
  thinking = "",
  draft = "",
): void {
  ctx.onProgress?.({
    traces,
    thinking,
    ...(draft ? { draft } : {}),
  });
}

export function throwIfAborted(ctx: ToolContext): void {
  if (!ctx.signal?.aborted) return;
  const err = new Error("aborted");
  err.name = "AbortError";
  throw err;
}

/** User Stop only. No wall-clock round fuse — Pi/Codex/Hermes wait on the stream. */
export function roundSignal(ctx: ToolContext): AbortSignal | undefined {
  return ctx.signal;
}

export function takeSteers(ctx: ToolContext): string | null {
  const kept = (ctx.pullSteers?.() ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  if (!kept.length) return null;
  return [
    "The user sent this while you were already working. Incorporate it without dropping the unfinished task. If it changes priority, follow it; otherwise address it and then resume.",
    "",
    "<user_steer>",
    kept.join("\n\n"),
    "</user_steer>",
  ].join("\n");
}

export async function executeToolTraced(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  traces: ToolTrace[],
  thinking = "",
): Promise<ToolOutcome> {
  throwIfAborted(ctx);
  const row: ToolTrace = {
    name,
    args,
    text: "",
    isError: false,
    running: true,
  };
  traces.push(row);
  emitProgress(ctx, traces, thinking);
  try {
    const outcome = await executeTool(name, args, ctx);
    row.text = outcome.text;
    row.isError = outcome.isError;
    delete row.running;
    emitProgress(ctx, traces, thinking);
    return outcome;
  } catch (error) {
    row.text = "aborted";
    row.isError = true;
    delete row.running;
    throw error;
  }
}

function asString(value: unknown, allowEmpty = false): string {
  if (typeof value !== "string") throw new Error("expected a string argument");
  if (!allowEmpty && !value.trim()) throw new Error("empty argument");
  return value;
}

function resolveUserPath(input: string, base = HOME): string {
  return resolveToolPath(input, base);
}

function safeRoomSegment(roomId?: string): string {
  const cleaned = String(roomId ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || "misc";
}

function spillOutputToDisk(
  content: string,
  dataDir: string,
  roomId?: string,
): string | null {
  try {
    const root = resolve(dataDir, ...SPILL_DIR_PARTS);
    const dir = resolve(root, safeRoomSegment(roomId));
    const relDir = relative(root, dir);
    if (!relDir || relDir === ".." || relDir.startsWith(`..${sep}`) || isAbsolute(relDir)) {
      return null;
    }
    const filePath = resolve(dir, `${Date.now()}-${randomUUID().slice(0, 8)}.log`);
    const relFile = relative(root, filePath);
    if (!relFile || relFile === ".." || relFile.startsWith(`..${sep}`) || isAbsolute(relFile)) {
      return null;
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(filePath, 0o600);
    } catch {
      /* ignore on platforms without POSIX modes */
    }
    return filePath;
  } catch {
    return null;
  }
}

export function clipToolOutput(
  text: string,
  opts: { dataDir?: string; roomId?: string; redact?: boolean } = {},
): string {
  const raw = opts.redact ? redactSecrets(text) : text;
  if (raw.length <= OUTPUT_CAP) return raw;
  const content = opts.redact ? raw : redactSecrets(raw);
  if (content.length <= OUTPUT_CAP) return content;
  const head = content.slice(0, SPILL_HEAD_CHARS);
  const tail = content.slice(-SPILL_TAIL_CHARS);
  const omitted = content.length - head.length - tail.length;
  const dataDir = opts.dataDir?.trim();
  const saved = dataDir ? spillOutputToDisk(content, dataDir, opts.roomId) : null;
  const notice = saved
    ? `[truncated: full output saved to ${saved} (${content.length} chars; ${omitted} chars omitted; use read/run to inspect)]`
    : `… [truncated: ${omitted} chars omitted] …`;
  return `${head}\n\n${notice}\n\n${tail}`;
}

export function cleanupToolOutputCache(
  dataDir: string,
  maxAgeMs = SPILL_TTL_MS,
  now = Date.now(),
): number {
  const base = dataDir?.trim();
  if (!base) return 0;
  const root = resolve(base, ...SPILL_DIR_PARTS);
  if (!existsSync(root)) return 0;
  let removed = 0;
  const sweepDir = (dir: string, removeIfEmpty: boolean) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = resolve(dir, entry.name);
      if (entry.isDirectory() && dir === root) {
        sweepDir(fullPath, true);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
      try {
        const age = now - statSync(fullPath).mtimeMs;
        if (age > maxAgeMs) {
          unlinkSync(fullPath);
          removed += 1;
        }
      } catch {
        /* ignore races */
      }
    }
    if (removeIfEmpty) {
      try {
        if (readdirSync(dir).length === 0) rmdirSync(dir);
      } catch {
        /* ignore non-empty or race */
      }
    }
  };
  sweepDir(root, false);
  return removed;
}

function formatRunOutput(input: {
  stdout?: string;
  stderr?: string;
  extra?: string[];
  dataDir?: string;
  roomId?: string;
}): string {
  const stdout = String(input.stdout ?? "").trim();
  const stderr = String(input.stderr ?? "").trim();
  const chunks = [stdout || ""];
  if (stderr) chunks.push(`[stderr]\n${stderr}`);
  const body = clipToolOutput(chunks.join("\n").trim() || "(no output)", {
    dataDir: input.dataDir,
    roomId: input.roomId,
    redact: true,
  });
  const extra = (input.extra ?? []).filter(Boolean);
  return extra.length ? `${body}\n${extra.join("\n")}` : body;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
      return;
    }
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

function optionalTimeoutSec(raw: unknown): number | undefined {
  if (raw == null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

async function runCommand(
  command: string,
  workdir = "",
  defaultCwd = HOME,
  opts: {
    timeoutSec?: number;
    signal?: AbortSignal;
    dataDir?: string;
    roomId?: string;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<ToolOutcome> {
  const cmd = command.trim();
  if (!cmd) return { text: "empty command", isError: true };
  if (/rm\s+-[a-zA-Z]*r[a-zA-Z]*f\s+\/(\s|$)/.test(cmd) || /^mkfs\b/.test(cmd)) {
    return { text: "refused destructive command", isError: true };
  }
  if (opts.signal?.aborted) {
    const err = new Error("aborted");
    err.name = "AbortError";
    throw err;
  }
  const cwd = workdir.trim() ? resolveUserPath(workdir, defaultCwd) : defaultCwd;
  const runEnv = opts.env ?? process.env;
  const shell = runEnv.SHELL || process.env.SHELL || "/bin/zsh";
  const wrapped = wrapShellCommand(cmd, {
    shell,
    cwd,
    dataDir: opts.dataDir,
    env: runEnv,
  });
  if (wrapped.error) {
    return { text: wrapped.error, isError: true };
  }
  const sandboxNote = wrapped.note;
  const withNote = (items: string[]) => (sandboxNote ? [...items, sandboxNote] : items);
  const timeoutMs =
    opts.timeoutSec !== undefined
      ? Math.max(1, Math.round(opts.timeoutSec * 1000))
      : undefined;
  return await new Promise<ToolOutcome>((resolve, reject) => {
    const child = spawn(wrapped.file, wrapped.args, {
      cwd,
      env: runEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const pid = child.pid;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = opts.dataDir?.trim() ? RUN_CAPTURE_CAP : OUTPUT_CAP * 2;
    const take = (prev: string, chunk: Buffer | string) => {
      if (prev.length >= cap) return prev;
      const next = prev + String(chunk);
      return next.length > cap ? next.slice(0, cap) : next;
    };
    const finish = (outcome: ToolOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      killProcessTree(pid);
      setTimeout(() => {
        if (child.exitCode == null && child.signalCode == null) {
          try {
            if (pid && process.platform !== "win32") process.kill(-pid, "SIGKILL");
            else child.kill("SIGKILL");
          } catch {
            /* already gone */
          }
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 200);
    };
    const cleanup = () => {
      opts.signal?.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
    };
    if (opts.signal?.aborted) {
      onAbort();
      const err = new Error("aborted");
      err.name = "AbortError";
      fail(err);
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        onAbort();
      }, timeoutMs);
    }
    child.stdout?.on("data", (chunk) => {
      stdout = take(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = take(stderr, chunk);
    });
    child.on("error", (error) => {
      fail(error instanceof Error ? error : new Error(String(error)));
    });
    child.on("close", (code) => {
      if (opts.signal?.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        fail(err);
        return;
      }
      if (timedOut) {
        finish({
          text: formatRunOutput({
            stdout,
            stderr,
            extra: withNote([`[timed out after ${timeoutMs}ms]`]),
            dataDir: opts.dataDir,
            roomId: opts.roomId,
          }),
          isError: true,
        });
        return;
      }
      if (code === 0) {
        finish({
          text: formatRunOutput({
            stdout,
            stderr,
            extra: withNote(["[exit code: 0]"]),
            dataDir: opts.dataDir,
            roomId: opts.roomId,
          }),
          isError: false,
        });
        return;
      }
      if (typeof code === "number") {
        finish({
          text: formatRunOutput({
            stdout,
            stderr,
            extra: withNote([`[exit code: ${code}]`]),
            dataDir: opts.dataDir,
            roomId: opts.roomId,
          }),
          isError: false,
        });
        return;
      }
      const body = clipToolOutput(stderr.trim() || "command failed", {
        dataDir: opts.dataDir,
        roomId: opts.roomId,
        redact: true,
      });
      finish({
        text: sandboxNote ? `${body}\n${sandboxNote}` : body,
        isError: true,
      });
    });
  });
}

function readFile(
  path: string,
  base = HOME,
  ctx: Pick<ToolContext, "dataDir" | "roomId"> = {},
): ToolOutcome {
  const target = resolveUserPath(path, base);
  const raw = readFileSync(target);
  if (raw.includes(0)) {
    return { text: "binary file", isError: true };
  }
  return {
    text: clipToolOutput(raw.toString("utf8"), {
      dataDir: ctx.dataDir,
      roomId: ctx.roomId,
    }),
    isError: false,
  };
}

function writeFile(
  path: string,
  content: string,
  base = HOME,
  ctx: Pick<ToolContext, "dataDir" | "roomId"> = {},
): ToolOutcome {
  const target = resolveUserPath(path, base);
  let warning: string | undefined;
  if (ctx.dataDir?.trim()) {
    const snap = snapshotBeforeWrite({
      dataDir: ctx.dataDir,
      roomId: ctx.roomId,
      targetPath: target,
    });
    if (!snap.saved) {
      warning = snap.warning;
    }
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  const msg = `wrote ${target} (${content.length} bytes)`;
  return {
    text: warning ? `${msg}\n[${warning}]` : msg,
    isError: false,
  };
}

function listDir(path: string, base = HOME): ToolOutcome {
  const target = resolveUserPath(path, base);
  const entries = readdirSync(target, { withFileTypes: true }).slice(0, 200);
  const lines = entries.map((entry) => {
    const kind = entry.isDirectory() ? "dir" : entry.isSymbolicLink() ? "link" : "file";
    let extra = "";
    try {
      if (entry.isFile()) extra = ` ${statSync(resolve(target, entry.name)).size}`;
    } catch {
      /* ignore */
    }
    return `${kind}\t${entry.name}${extra}`;
  });
  return { text: lines.join("\n") || "(empty)", isError: false };
}

function liveHostSkill(staffed: SkillRef, want: string) {
  try {
    const slug = skillKey(staffed.slug || staffed.name);
    return listHostSkills().find((item) => {
      const id = skillKey(item.slug);
      const name = skillKey(item.name);
      return id === slug || name === slug || id === want || name === want;
    });
  } catch {
    return undefined;
  }
}

function loadSkill(
  name: string,
  skills: SkillRef[],
  ctx: Pick<ToolContext, "dataDir" | "roomId"> = {},
): ToolOutcome {
  const want = skillKey(name);
  const hit = skills.find(
    (item) => skillKey(item.name) === want || skillKey(item.slug || "") === want,
  );
  if (!hit) {
    const available = skills.map((item) => item.name).join(", ") || "(none)";
    return { text: `unknown skill: ${name}. Available: ${available}`, isError: true };
  }
  const host = liveHostSkill(hit, want);
  const body = host?.body || hit.body;
  const dir = host?.path ? skillBundleDir(host.path) : undefined;
  return {
    text: clipToolOutput(renderSkillContent(hit.name, body, dir), {
      dataDir: ctx.dataDir,
      roomId: ctx.roomId,
    }),
    isError: false,
  };
}
