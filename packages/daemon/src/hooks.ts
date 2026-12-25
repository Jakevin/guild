import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ToolOutcome } from "./tools/types.ts";

export type HookEvent = "PreToolUse" | "PostToolUse";

export type HookDefinition = {
  event: HookEvent;
  matcher?: string;
  command: string;
  timeoutMs?: number;
};

export type HookPayload = {
  event: HookEvent;
  tool: string;
  args: Record<string, unknown>;
  roomId?: string;
  sandbox?: string;
  outcome?: ToolOutcome;
};

export type HookRunResult = {
  blocked: boolean;
  reason?: string;
  hints: string[];
};

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;
const HOOK_OUTPUT_CAP = 64_000;

function isValidEvent(value: unknown): value is HookEvent {
  return value === "PreToolUse" || value === "PostToolUse";
}

function compileMatcher(pattern?: string): RegExp | null {
  if (!pattern) return null;
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

/**
 * Load optional tool lifecycle hooks from `{dataDir}/hooks.json`.
 * Missing file returns `[]`. Malformed JSON or invalid entries fail safe.
 */
export function loadHooks(dataDir?: string): HookDefinition[] {
  const dir = dataDir?.trim();
  if (!dir) return [];
  const filePath = resolve(dir, "hooks.json");
  if (!existsSync(filePath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const defs: HookDefinition[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (!isValidEvent(raw.event)) continue;
    if (typeof raw.command !== "string" || !raw.command.trim()) continue;
    if (raw.matcher !== undefined && typeof raw.matcher !== "string") continue;
    if (raw.matcher && !compileMatcher(raw.matcher)) continue;
    const timeoutMs =
      typeof raw.timeoutMs === "number" &&
      Number.isFinite(raw.timeoutMs) &&
      raw.timeoutMs > 0
        ? Math.max(1, Math.round(raw.timeoutMs))
        : undefined;
    defs.push({
      event: raw.event,
      ...(raw.matcher ? { matcher: raw.matcher } : {}),
      command: raw.command,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
  }
  return defs;
}

function killHookTree(pid: number | undefined): void {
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

function parseJsonObject(text: string): Record<string, unknown> | null {
  if (!text.startsWith("{")) return null;
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    /* non-JSON stdout is treated as plain text */
  }
  return null;
}

type SingleHookOutput = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
};

async function execSingleHook(
  hook: HookDefinition,
  payload: HookPayload,
  opts: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  },
): Promise<SingleHookOutput> {
  if (opts.signal?.aborted) {
    const err = new Error("aborted");
    err.name = "AbortError";
    throw err;
  }
  const timeoutMs = hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const cwd = opts.cwd?.trim() && existsSync(opts.cwd.trim()) ? opts.cwd.trim() : undefined;
  const isWin = process.platform === "win32";
  const file = isWin ? process.env.COMSPEC || "cmd.exe" : "/bin/sh";
  const args = isWin ? ["/c", hook.command] : ["-c", hook.command];

  return await new Promise<SingleHookOutput>((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd,
        env: opts.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: !isWin,
      });
    } catch (error) {
      resolvePromise({
        code: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const pid = child.pid;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const take = (prev: string, chunk: Buffer | string) => {
      if (prev.length >= HOOK_OUTPUT_CAP) return prev;
      const next = prev + String(chunk);
      return next.length > HOOK_OUTPUT_CAP ? next.slice(0, HOOK_OUTPUT_CAP) : next;
    };

    const cleanup = () => {
      opts.signal?.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
    };

    const finish = (out: SingleHookOutput) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(out);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    };

    const stopChild = () => {
      killHookTree(pid);
      const killTimer = setTimeout(() => {
        if (child.exitCode == null && child.signalCode == null) {
          try {
            if (pid && !isWin) process.kill(-pid, "SIGKILL");
            else child.kill("SIGKILL");
          } catch {
            /* already gone */
          }
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 200);
      killTimer.unref?.();
    };

    const onAbort = () => {
      stopChild();
      const err = new Error("aborted");
      err.name = "AbortError";
      fail(err);
    };

    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout = take(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = take(stderr, chunk);
    });
    child.stdin?.on("error", () => {
      /* ignore EPIPE when hook exits before reading stdin */
    });
    child.on("error", (error) => {
      if (opts.signal?.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        fail(err);
        return;
      }
      finish({
        code: null,
        stdout,
        stderr,
        timedOut,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    child.on("close", (code) => {
      if (opts.signal?.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        fail(err);
        return;
      }
      finish({ code, stdout, stderr, timedOut });
    });

    try {
      child.stdin?.end(JSON.stringify(payload));
    } catch {
      /* ignore write errors on closed pipe */
    }
  });
}

/**
 * Run all matching hooks for `payload.event` sequentially.
 * For `PreToolUse`, exit code 2 or JSON `{ decision: "deny", reason? }` hard-blocks.
 * For `PostToolUse`, non-empty stdout is returned as non-blocking hints.
 */
export async function runHooks(
  payload: HookPayload,
  opts: {
    dataDir?: string;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    hooks?: HookDefinition[];
  } = {},
): Promise<HookRunResult> {
  const defs = opts.hooks ?? loadHooks(opts.dataDir);
  if (!defs.length) return { blocked: false, hints: [] };

  const matching = defs.filter((hook) => {
    if (hook.event !== payload.event) return false;
    if (!hook.matcher) return true;
    const regex = compileMatcher(hook.matcher);
    return regex ? regex.test(payload.tool) : false;
  });
  if (!matching.length) return { blocked: false, hints: [] };

  const hints: string[] = [];
  for (const hook of matching) {
    const out = await execSingleHook(hook, payload, opts);
    const timeoutMs = hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
    if (out.timedOut) {
      hints.push(`[${payload.event} hook timed out after ${timeoutMs}ms]`);
      continue;
    }
    if (out.error) {
      hints.push(`[${payload.event} hook failed: ${out.error}]`);
      continue;
    }
    const stdout = out.stdout.trim();
    const stderr = out.stderr.trim();
    const obj = stdout ? parseJsonObject(stdout) : null;

    if (payload.event === "PreToolUse") {
      if (out.code === 2) {
        const jsonReason =
          obj && typeof obj.reason === "string" && obj.reason.trim()
            ? obj.reason.trim()
            : "";
        const reason =
          jsonReason || stderr || stdout || "blocked by PreToolUse hook";
        return { blocked: true, reason, hints };
      }
      if (obj && obj.decision === "deny") {
        const reason =
          typeof obj.reason === "string" && obj.reason.trim()
            ? obj.reason.trim()
            : "denied by PreToolUse hook";
        return { blocked: true, reason, hints };
      }
      if (obj) {
        if (typeof obj.hint === "string" && obj.hint.trim()) {
          hints.push(obj.hint.trim());
        }
      } else if (stdout) {
        hints.push(stdout);
      }
      continue;
    }

    // PostToolUse: non-blocking feedback appended when stdout is non-empty.
    if (obj && typeof obj.hint === "string" && obj.hint.trim()) {
      hints.push(obj.hint.trim());
    } else if (stdout) {
      hints.push(stdout);
    }
  }

  return { blocked: false, hints };
}
