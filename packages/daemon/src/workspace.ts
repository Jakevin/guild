import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MASTER_TOOL_NAMES = [
  "create_bot",
  "create_channel",
  "assign",
  "recall",
] as const;

/**
 * Codex-shaped sandbox names. Default is workspace_write (Codex workspace-write).
 * full_access is opt-in. This is a gate around executeTool, not Codex app-server.
 */
export const SANDBOX_MODES = [
  "read_only",
  "workspace_write",
  "full_access",
] as const;

export type Sandbox = (typeof SANDBOX_MODES)[number];

/** Floor when env / Position / caller omit a mode. */
export const DEFAULT_SANDBOX: Sandbox = "workspace_write";

export type HarnessPolicy = {
  sandbox: Sandbox;
  workspace: string;
};

export type SandboxRefusal = { text: string; isError: true };

const HOME = homedir();
/** `packages/daemon` (this file lives in `src/`). */
const DAEMON_DIR = fileURLToPath(new URL("..", import.meta.url));
const MASTER_TOOLS = new Set<string>(MASTER_TOOL_NAMES);

/** Guild checkout (parent of `packages/`). */
export function defaultWorkspace(): string {
  return resolve(DAEMON_DIR, "..", "..");
}

export function parseSandbox(raw: unknown): Sandbox {
  if (raw === "read_only" || raw === "workspace_write" || raw === "full_access") {
    return raw;
  }
  return DEFAULT_SANDBOX;
}

/** Set `GUILD_SANDBOX` wins. Unset is undefined, not a mode. */
export function envSandbox(env: NodeJS.ProcessEnv = process.env): Sandbox | undefined {
  const raw = env.GUILD_SANDBOX;
  if (raw === "read_only" || raw === "workspace_write" || raw === "full_access") {
    return raw;
  }
  return undefined;
}

export function sandboxFromEnv(env: NodeJS.ProcessEnv = process.env): Sandbox {
  return envSandbox(env) ?? DEFAULT_SANDBOX;
}

/**
 * Optional `sandbox: read_only|workspace_write|full_access` line in POSITION.md.
 * Env still wins over this.
 */
export function sandboxFromPosition(body: string): Sandbox | undefined {
  const match = body.match(
    /(?:^|\n)\s*(?:[-*]\s*)?sandbox:\s*(read_only|workspace_write|full_access)\b/i,
  );
  if (!match) return undefined;
  const value = match[1].toLowerCase();
  if (value === "read_only" || value === "workspace_write" || value === "full_access") {
    return value;
  }
  return undefined;
}

export function resolveToolPath(input: string, base = HOME): string {
  const trimmed = input.trim();
  if (trimmed === "~") return HOME;
  if (trimmed.startsWith("~/")) return resolve(HOME, trimmed.slice(2));
  if (trimmed.startsWith("/")) return resolve(trimmed);
  return resolve(base, trimmed);
}

export function workspaceFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fallback?: string,
): string {
  const raw = env.GUILD_WORKSPACE?.trim();
  if (raw) return resolveToolPath(raw);
  if (fallback?.trim()) return resolveToolPath(fallback);
  return defaultWorkspace();
}

export function policyFor(
  env: NodeJS.ProcessEnv = process.env,
  input: {
    sandbox?: Sandbox;
    workspace?: string;
    position?: string;
  } = {},
): HarnessPolicy {
  const sandbox =
    envSandbox(env) ??
    input.sandbox ??
    sandboxFromPosition(input.position ?? "") ??
    DEFAULT_SANDBOX;
  return {
    sandbox,
    workspace: workspaceFromEnv(env, input.workspace),
  };
}

export function policyFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fallbackWorkspace?: string,
): HarnessPolicy {
  return policyFor(env, { workspace: fallbackWorkspace });
}

function canonicalize(path: string): string {
  let abs = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(abs);
      return tail.length ? resolve(real, ...tail) : real;
    } catch {
      const parent = dirname(abs);
      if (parent === abs) return tail.length ? resolve(abs, ...tail) : abs;
      tail.unshift(basename(abs));
      abs = parent;
    }
  }
}

export function pathInsideWorkspace(target: string, workspace: string): boolean {
  const rel = relative(canonicalize(workspace), canonicalize(target));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Scratch dirs `workspace_write` may also read / write / run-cwd. Not `$HOME`. */
export function extraWriteRoots(dataDir?: string): string[] {
  const roots = [resolve("/tmp")];
  const home = dataDir?.trim();
  if (home) roots.push(resolve(home, "cache"));
  return roots;
}

export function allowedWorkspaceWritePath(
  target: string,
  workspace: string,
  dataDir?: string,
): boolean {
  if (pathInsideWorkspace(target, workspace)) return true;
  return extraWriteRoots(dataDir).some((root) => pathInsideWorkspace(target, root));
}

export function mutatingTool(name: string): boolean {
  return (
    name === "run" ||
    name === "write" ||
    name === "spawn" ||
    name === "image_gen" ||
    name === "tts" ||
    name === "browser" ||
    name === "computer" ||
    name.startsWith("mcp__")
  );
}

export function gateTool(
  name: string,
  args: Record<string, unknown>,
  input: {
    sandbox?: Sandbox;
    workspace?: string;
    dataDir?: string;
    main?: boolean;
  } = {},
): SandboxRefusal | null {
  if (input.main && !MASTER_TOOLS.has(name)) {
    return {
      text: "the guild master does not run a seat's tools",
      isError: true,
    };
  }
  const sandbox = parseSandbox(input.sandbox);
  if (sandbox === "full_access") return null;
  if (MASTER_TOOLS.has(name)) return null;

  // No explicit workspace means the guild checkout, never all of $HOME.
  const workspace = input.workspace?.trim()
    ? resolveToolPath(input.workspace)
    : defaultWorkspace();

  if (sandbox === "read_only") {
    if (name === "read" || name === "list") {
      const raw = typeof args.path === "string" ? args.path : "";
      if (name === "list" && !raw.trim()) return null;
      const target = resolveToolPath(raw, workspace);
      if (!allowedWorkspaceWritePath(target, workspace, input.dataDir)) {
        return {
          text: `sandbox=read_only refused ${name} outside workspace: ${target}`,
          isError: true,
        };
      }
      return null;
    }
    if (name === "cronjob") {
      const action = String(args.action || args.op || "list").trim().toLowerCase();
      if (action === "list") return null;
      return {
        text: `sandbox=read_only refused cronjob ${action}`,
        isError: true,
      };
    }
    if (
      name === "skill" ||
      name === "spawn" ||
      name === "read_spawn"
    ) {
      return null;
    }
    return {
      text: `sandbox=read_only refused ${name}`,
      isError: true,
    };
  }

  if (name.startsWith("mcp__")) {
    return {
      text: "sandbox=workspace_write refused mcp (unsandboxed child process); use full_access",
      isError: true,
    };
  }

  if (name === "read" || name === "list") {
    const raw = typeof args.path === "string" ? args.path : "";
    if (name === "list" && !raw.trim()) return null;
    const target = resolveToolPath(raw, workspace);
    if (!allowedWorkspaceWritePath(target, workspace, input.dataDir)) {
      return {
        text: `sandbox=workspace_write refused ${name} outside workspace: ${target}`,
        isError: true,
      };
    }
    return null;
  }

  if (
    name === "skill" ||
    name === "spawn" ||
    name === "read_spawn" ||
    name === "cronjob"
  ) {
    return null;
  }

  if (name === "write") {
    const raw = typeof args.path === "string" ? args.path : "";
    if (!raw.trim()) return null;
    const target = resolveToolPath(raw, workspace);
    if (!allowedWorkspaceWritePath(target, workspace, input.dataDir)) {
      return {
        text: `sandbox=workspace_write refused write outside workspace: ${target}`,
        isError: true,
      };
    }
    return null;
  }

  if (name === "run") {
    const workdir = typeof args.workdir === "string" ? args.workdir.trim() : "";
    const cwd = workdir ? resolveToolPath(workdir, workspace) : workspace;
    if (!allowedWorkspaceWritePath(cwd, workspace, input.dataDir)) {
      return {
        text: `sandbox=workspace_write refused run cwd outside workspace: ${cwd}`,
        isError: true,
      };
    }
    return null;
  }

  if (name === "image_gen") {
    return {
      text: "sandbox=workspace_write refused image_gen (writes under GUILD_HOME); use full_access",
      isError: true,
    };
  }

  if (name === "tts") {
    return {
      text: "sandbox=workspace_write refused tts (writes under GUILD_HOME); use full_access",
      isError: true,
    };
  }

  if (name === "browser") {
    return {
      text: "sandbox=workspace_write refused browser; use full_access",
      isError: true,
    };
  }

  if (name === "computer") {
    return {
      text: "sandbox=workspace_write refused computer; use full_access",
      isError: true,
    };
  }
  return null;
}
