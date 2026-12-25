import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, resolve } from "node:path";

export type OsSandboxKind = "seatbelt" | "bwrap" | "none";

export type OsSandboxResolution = {
  enabled: boolean;
  kind: OsSandboxKind;
  available: boolean;
  strict: boolean;
  binary?: string;
};

export type WrapShellOptions = {
  shell?: string;
  cwd: string;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  /** Optional overrides for deterministic unit tests. */
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  findBinary?: (name: string, env?: NodeJS.ProcessEnv) => string | undefined;
};

export type WrappedShellCommand = {
  file: string;
  args: string[];
  sandboxed: boolean;
  kind: OsSandboxKind;
  note?: string;
  error?: string;
};

const SEATBELT_BIN = "/usr/bin/sandbox-exec";
const GUILD_SECRET_FILES = [
  "oauth.json",
  "models.json",
  "mcp.json",
  "commandcode.json",
] as const;
const GUILD_SECRET_DIRS = ["browser-profile"] as const;

let cachedDefaultProbe:
  | { platform: NodeJS.Platform; pathEnv: string; kind: OsSandboxKind; binary?: string }
  | undefined;

function canonicalizePath(target: string): string {
  let abs = resolve(target);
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

function defaultFindBinary(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const pathEnv = env.PATH ?? "";
  for (const segment of pathEnv.split(delimiter)) {
    const dir = segment.trim();
    if (!dir) continue;
    const candidate = resolve(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* keep searching */
    }
  }
  return undefined;
}

function probePlatformBinary(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
  findBinary: (name: string, env?: NodeJS.ProcessEnv) => string | undefined,
  useCache: boolean,
): { kind: OsSandboxKind; binary?: string } {
  const pathEnv = env.PATH ?? "";
  if (
    useCache &&
    cachedDefaultProbe &&
    cachedDefaultProbe.platform === platform &&
    cachedDefaultProbe.pathEnv === pathEnv
  ) {
    return { kind: cachedDefaultProbe.kind, binary: cachedDefaultProbe.binary };
  }

  let result: { kind: OsSandboxKind; binary?: string } = { kind: "none" };
  if (platform === "darwin") {
    if (exists(SEATBELT_BIN)) {
      result = { kind: "seatbelt", binary: SEATBELT_BIN };
    }
  } else if (platform === "linux") {
    const bwrap = findBinary("bwrap", env);
    if (bwrap) {
      result = { kind: "bwrap", binary: bwrap };
    }
  }

  if (useCache) {
    cachedDefaultProbe = {
      platform,
      pathEnv,
      kind: result.kind,
      binary: result.binary,
    };
  }
  return result;
}

export function resolveOsSandbox(
  env: NodeJS.ProcessEnv = process.env,
  opts: {
    platform?: NodeJS.Platform;
    exists?: (path: string) => boolean;
    findBinary?: (name: string, env?: NodeJS.ProcessEnv) => string | undefined;
  } = {},
): OsSandboxResolution {
  const enabled = env.GUILD_OS_SANDBOX === "1";
  const strict = env.GUILD_OS_SANDBOX_STRICT === "1";
  const platform = opts.platform ?? process.platform;
  const useCache =
    opts.platform === undefined &&
    opts.exists === undefined &&
    opts.findBinary === undefined;
  const probed = probePlatformBinary(
    platform,
    env,
    opts.exists ?? existsSync,
    opts.findBinary ?? defaultFindBinary,
    useCache,
  );
  return {
    enabled,
    strict,
    kind: probed.kind,
    available: probed.kind !== "none" && Boolean(probed.binary),
    ...(probed.binary ? { binary: probed.binary } : {}),
  };
}

function escapeSbpl(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function uniqueResolved(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const raw = resolve(p);
    if (!seen.has(raw)) {
      seen.add(raw);
      out.push(raw);
    }
    const real = canonicalizePath(raw);
    if (!seen.has(real)) {
      seen.add(real);
      out.push(real);
    }
  }
  return out;
}

/**
 * Generate a macOS Seatbelt (SBPL) profile allowing broad reads (except
 * `~/.ssh`, Guild secret files/browser-profile, and `.env*`) and restricting
 * writes to `cwd`, `/tmp`, and `{dataDir}/cache`.
 *
 * SBPL evaluates rules in order (last match wins), so sensitive deny rules
 * are emitted after the write allow-list.
 */
export function buildSeatbeltProfile(opts: {
  cwd: string;
  dataDir?: string;
  homeDir?: string;
}): string {
  const home = opts.homeDir?.trim() || homedir();
  const writeDirs = [opts.cwd, "/tmp"];
  if (opts.dataDir?.trim()) {
    writeDirs.push(resolve(opts.dataDir.trim(), "cache"));
  }
  const writeSubpaths = uniqueResolved(writeDirs);

  const secretRoots = [resolve(home, ".guild")];
  if (opts.dataDir?.trim()) secretRoots.push(resolve(opts.dataDir.trim()));

  const denySubpaths = uniqueResolved([
    resolve(home, ".ssh"),
    ...secretRoots.flatMap((root) =>
      GUILD_SECRET_DIRS.map((name) => resolve(root, name)),
    ),
  ]);
  const denyLiterals = uniqueResolved(
    secretRoots.flatMap((root) =>
      GUILD_SECRET_FILES.map((name) => resolve(root, name)),
    ),
  );

  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    "(allow file-write*",
    ...writeSubpaths.map((p) => `  (subpath "${escapeSbpl(p)}")`),
    '  (literal "/dev/null")',
    '  (literal "/dev/tty")',
    '  (literal "/dev/zero")',
    '  (literal "/dev/dtracehelper")',
    '  (regex #"^/dev/fd/")',
    '  (regex #"^/dev/ttys")',
    ")",
    "(deny file-read* file-write*",
    ...denySubpaths.map((p) => `  (subpath "${escapeSbpl(p)}")`),
    ...denyLiterals.map((p) => `  (literal "${escapeSbpl(p)}")`),
    '  (regex #"(^|/)\\.env(\\.[^/]+)?$")',
    ")",
  ];
  return lines.join("\n");
}

/**
 * Build Linux bubblewrap (`bwrap`) argv for read-only system mounts, writable
 * workspace + `/tmp` + `{dataDir}/cache`, and masked sensitive dirs/files.
 */
export function buildBwrapArgs(opts: {
  cwd: string;
  dataDir?: string;
  homeDir?: string;
  exists?: (path: string) => boolean;
}): string[] {
  const exists = opts.exists ?? existsSync;
  const home = opts.homeDir?.trim() || homedir();
  const cwd = resolve(opts.cwd);
  const args: string[] = [
    "--die-with-parent",
    "--unshare-pid",
    "--ro-bind-try",
    "/usr",
    "/usr",
    "--ro-bind-try",
    "/bin",
    "/bin",
    "--ro-bind-try",
    "/lib",
    "/lib",
    "--ro-bind-try",
    "/lib64",
    "/lib64",
    "--ro-bind-try",
    "/etc",
    "/etc",
    "--ro-bind-try",
    "/opt",
    "/opt",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--bind",
    "/tmp",
    "/tmp",
    "--bind",
    cwd,
    cwd,
  ];
  if (opts.dataDir?.trim()) {
    const cacheDir = resolve(opts.dataDir.trim(), "cache");
    args.push("--bind-try", cacheDir, cacheDir);
  }

  const sshDir = resolve(home, ".ssh");
  if (exists(sshDir)) {
    args.push("--tmpfs", sshDir);
  }

  const secretRoots = [resolve(home, ".guild")];
  if (opts.dataDir?.trim()) {
    const dataAbs = resolve(opts.dataDir.trim());
    if (dataAbs !== secretRoots[0]) secretRoots.push(dataAbs);
  }
  for (const root of secretRoots) {
    for (const dirName of GUILD_SECRET_DIRS) {
      const full = resolve(root, dirName);
      if (exists(full)) args.push("--tmpfs", full);
    }
    for (const fileName of GUILD_SECRET_FILES) {
      const full = resolve(root, fileName);
      if (exists(full)) args.push("--ro-bind", "/dev/null", full);
    }
  }

  const cwdEnv = resolve(cwd, ".env");
  if (exists(cwdEnv)) {
    args.push("--ro-bind", "/dev/null", cwdEnv);
  }

  args.push("--chdir", cwd);
  return args;
}

/**
 * Optionally wrap a shell command in an OS sandbox when `GUILD_OS_SANDBOX=1`.
 * When unset, preserves the exact unsandboxed `[shell, ["-lc", command]]` launch.
 * Never claims sandboxed when no supported binary is available.
 */
export function wrapShellCommand(
  command: string,
  opts: WrapShellOptions,
): WrappedShellCommand {
  const env = opts.env ?? process.env;
  const shell = opts.shell || env.SHELL || "/bin/zsh";
  const resolved = resolveOsSandbox(env, {
    platform: opts.platform,
    exists: opts.exists,
    findBinary: opts.findBinary,
  });

  if (!resolved.enabled) {
    return {
      file: shell,
      args: ["-lc", command],
      sandboxed: false,
      kind: "none",
    };
  }

  if (resolved.available && resolved.kind === "seatbelt" && resolved.binary) {
    const profile = buildSeatbeltProfile({
      cwd: opts.cwd,
      dataDir: opts.dataDir,
      homeDir: opts.homeDir,
    });
    return {
      file: resolved.binary,
      args: ["-p", profile, shell, "-lc", command],
      sandboxed: true,
      kind: "seatbelt",
      note: "[os-sandbox: seatbelt]",
    };
  }

  if (resolved.available && resolved.kind === "bwrap" && resolved.binary) {
    const bwrapArgs = buildBwrapArgs({
      cwd: opts.cwd,
      dataDir: opts.dataDir,
      homeDir: opts.homeDir,
      exists: opts.exists,
    });
    return {
      file: resolved.binary,
      args: [...bwrapArgs, shell, "-lc", command],
      sandboxed: true,
      kind: "bwrap",
      note: "[os-sandbox: bwrap]",
    };
  }

  if (resolved.strict) {
    return {
      file: shell,
      args: ["-lc", command],
      sandboxed: false,
      kind: "none",
      error:
        "OS sandbox required (GUILD_OS_SANDBOX=1, GUILD_OS_SANDBOX_STRICT=1) but no supported sandbox binary (sandbox-exec/bwrap) is available",
    };
  }

  return {
    file: shell,
    args: ["-lc", command],
    sandboxed: false,
    kind: "none",
    note: "[os-sandbox: unavailable — ran unsandboxed]",
  };
}
