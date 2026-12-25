import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildBwrapArgs,
  buildSeatbeltProfile,
  resolveOsSandbox,
  wrapShellCommand,
} from "../src/os-sandbox.ts";
import { executeTool } from "../src/tools/executors.ts";

test("resolveOsSandbox defaults off when GUILD_OS_SANDBOX is unset", () => {
  const res = resolveOsSandbox({}, { platform: "darwin", exists: () => true });
  assert.equal(res.enabled, false);
  assert.equal(res.kind, "seatbelt");
  assert.equal(res.available, true);

  const wrapped = wrapShellCommand("echo hi", {
    shell: "/bin/sh",
    cwd: "/tmp",
    env: {},
    platform: "darwin",
    exists: () => true,
  });
  assert.equal(wrapped.file, "/bin/sh");
  assert.deepEqual(wrapped.args, ["-lc", "echo hi"]);
  assert.equal(wrapped.sandboxed, false);
  assert.equal(wrapped.note, undefined);
  assert.equal(wrapped.error, undefined);
});

test("resolveOsSandbox detects darwin seatbelt, linux bwrap, and unsupported platforms", () => {
  assert.deepEqual(
    resolveOsSandbox(
      { GUILD_OS_SANDBOX: "1" },
      { platform: "darwin", exists: (p) => p === "/usr/bin/sandbox-exec" },
    ),
    {
      enabled: true,
      strict: false,
      kind: "seatbelt",
      available: true,
      binary: "/usr/bin/sandbox-exec",
    },
  );
  assert.equal(
    resolveOsSandbox(
      { GUILD_OS_SANDBOX: "1" },
      { platform: "linux", findBinary: (name) => (name === "bwrap" ? "/usr/bin/bwrap" : undefined) },
    ).kind,
    "bwrap",
  );
  assert.deepEqual(
    resolveOsSandbox(
      { GUILD_OS_SANDBOX: "1" },
      { platform: "linux", findBinary: () => undefined },
    ),
    {
      enabled: true,
      strict: false,
      kind: "none",
      available: false,
    },
  );
  assert.deepEqual(
    resolveOsSandbox({ GUILD_OS_SANDBOX: "1" }, { platform: "win32" }),
    {
      enabled: true,
      strict: false,
      kind: "none",
      available: false,
    },
  );
});

test("buildSeatbeltProfile allows cwd/tmp/cache writes and denies sensitive reads after allow rules", () => {
  const profile = buildSeatbeltProfile({
    cwd: "/work/repo",
    dataDir: "/home/u/.guild-data",
    homeDir: "/home/u",
  });
  assert.match(profile, /\(version 1\)/);
  assert.match(profile, /\(allow default\)/);
  assert.match(profile, /\(deny file-write\*\)/);
  assert.match(profile, /\(subpath "\/work\/repo"\)/);
  assert.match(profile, /\(subpath "\/tmp"\)/);
  assert.match(profile, /\(subpath "\/home\/u\/\.guild-data\/cache"\)/);
  assert.match(profile, /\(subpath "\/home\/u\/\.ssh"\)/);
  assert.match(profile, /\(literal "\/home\/u\/\.guild\/oauth\.json"\)/);
  assert.match(profile, /\(literal "\/home\/u\/\.guild-data\/models\.json"\)/);
  assert.match(profile, /\\\.env/);

  const allowIdx = profile.indexOf("(allow file-write*");
  const denySensitiveIdx = profile.indexOf("(deny file-read* file-write*");
  assert.ok(allowIdx > 0 && denySensitiveIdx > allowIdx);
});

test("wrapShellCommand wraps seatbelt and bwrap accurately", () => {
  const sb = wrapShellCommand("echo ok", {
    shell: "/bin/sh",
    cwd: "/work/repo",
    dataDir: "/home/u/.guild",
    homeDir: "/home/u",
    env: { GUILD_OS_SANDBOX: "1" },
    platform: "darwin",
    exists: (p) => p === "/usr/bin/sandbox-exec",
  });
  assert.equal(sb.sandboxed, true);
  assert.equal(sb.kind, "seatbelt");
  assert.equal(sb.file, "/usr/bin/sandbox-exec");
  assert.equal(sb.args[0], "-p");
  assert.equal(sb.args[2], "/bin/sh");
  assert.equal(sb.args[3], "-lc");
  assert.equal(sb.args[4], "echo ok");
  assert.equal(sb.note, "[os-sandbox: seatbelt]");

  const present = new Set(["/home/u/.ssh", "/home/u/.guild/oauth.json", "/work/repo/.env"]);
  const bw = wrapShellCommand("echo ok", {
    shell: "/bin/bash",
    cwd: "/work/repo",
    dataDir: "/home/u/.guild",
    homeDir: "/home/u",
    env: { GUILD_OS_SANDBOX: "1" },
    platform: "linux",
    exists: (p) => present.has(p),
    findBinary: (name) => (name === "bwrap" ? "/usr/bin/bwrap" : undefined),
  });
  assert.equal(bw.sandboxed, true);
  assert.equal(bw.kind, "bwrap");
  assert.equal(bw.file, "/usr/bin/bwrap");
  assert.equal(bw.note, "[os-sandbox: bwrap]");
  const bwrapStr = bw.args.join(" ");
  assert.match(bwrapStr, /--ro-bind-try \/usr \/usr/);
  assert.match(bwrapStr, /--bind \/tmp \/tmp/);
  assert.match(bwrapStr, /--bind \/work\/repo \/work\/repo/);
  assert.match(bwrapStr, /--bind-try \/home\/u\/\.guild\/cache \/home\/u\/\.guild\/cache/);
  assert.match(bwrapStr, /--tmpfs \/home\/u\/\.ssh/);
  assert.match(bwrapStr, /--ro-bind \/dev\/null \/home\/u\/\.guild\/oauth\.json/);
  assert.match(bwrapStr, /--ro-bind \/dev\/null \/work\/repo\/\.env/);
  assert.deepEqual(bw.args.slice(-3), ["/bin/bash", "-lc", "echo ok"]);

  const built = buildBwrapArgs({
    cwd: "/work/repo",
    homeDir: "/home/u",
    exists: () => false,
  });
  assert.equal(built.includes("--tmpfs"), false);
});

test("wrapShellCommand honesty guardrail: unavailable warns or errors in strict mode", () => {
  const soft = wrapShellCommand("echo hi", {
    shell: "/bin/sh",
    cwd: "/tmp",
    env: { GUILD_OS_SANDBOX: "1" },
    platform: "win32",
  });
  assert.equal(soft.sandboxed, false);
  assert.equal(soft.kind, "none");
  assert.equal(soft.note, "[os-sandbox: unavailable — ran unsandboxed]");
  assert.equal(soft.error, undefined);

  const strict = wrapShellCommand("echo hi", {
    shell: "/bin/sh",
    cwd: "/tmp",
    env: { GUILD_OS_SANDBOX: "1", GUILD_OS_SANDBOX_STRICT: "1" },
    platform: "win32",
  });
  assert.equal(strict.sandboxed, false);
  assert.equal(strict.kind, "none");
  assert.match(strict.error ?? "", /OS sandbox required/);
});

test(
  "real macOS seatbelt integration enforces write scope and blocks .env reads",
  { skip: process.platform !== "darwin" || !existsSync("/usr/bin/sandbox-exec") },
  async () => {
    const ws = mkdtempSync(join(tmpdir(), "guild-sb-ws-"));
    const outside = mkdtempSync(join(tmpdir(), "guild-sb-out-"));
    const dataDir = mkdtempSync(join(tmpdir(), "guild-sb-data-"));
    mkdirSync(join(dataDir, "cache"), { recursive: true });
    writeFileSync(join(dataDir, "oauth.json"), '{"token":"oauthsecret"}', "utf8");
    writeFileSync(join(ws, ".env"), "SECRET_TOKEN=topsecret\n", "utf8");
    const env = { ...process.env, GUILD_OS_SANDBOX: "1" };

    // Allowed write inside workspace
    const okWrite = await executeTool(
      "run",
      { command: `echo allowed > "${join(ws, "ok.txt")}" && echo DONE` },
      { workspace: ws, dataDir, env, sandbox: "workspace_write" },
    );
    assert.equal(okWrite.isError, false);
    assert.match(okWrite.text, /DONE/);
    assert.match(okWrite.text, /\[os-sandbox: seatbelt\]/);
    assert.equal(existsSync(join(ws, "ok.txt")), true);

    // Allowed write inside {dataDir}/cache
    const cacheWrite = await executeTool(
      "run",
      { command: `echo cached > "${join(dataDir, "cache", "c.txt")}" && echo CACHED` },
      { workspace: ws, dataDir, env, sandbox: "workspace_write" },
    );
    assert.equal(cacheWrite.isError, false);
    assert.match(cacheWrite.text, /CACHED/);
    assert.equal(existsSync(join(dataDir, "cache", "c.txt")), true);

    // Denied read of {dataDir}/oauth.json
    const oauthRead = await executeTool(
      "run",
      { command: `cat "${join(dataDir, "oauth.json")}"` },
      { workspace: ws, dataDir, env, sandbox: "workspace_write" },
    );
    assert.doesNotMatch(oauthRead.text, /oauthsecret/);
    assert.match(oauthRead.text, /\[exit code: [1-9]/);

    // Denied read of .env inside workspace
    const envRead = await executeTool(
      "run",
      { command: `cat "${join(ws, ".env")}"` },
      { workspace: ws, dataDir, env, sandbox: "workspace_write" },
    );
    assert.doesNotMatch(envRead.text, /topsecret/);
    assert.match(envRead.text, /\[exit code: [1-9]/);
    assert.match(envRead.text, /\[os-sandbox: seatbelt\]/);

    // Denied write outside workspace (use a path outside /tmp & /private/tmp)
    // Note: os.tmpdir() on macOS is /var/folders/... which is NOT /tmp!
    const deniedPath = join(outside, "blocked.txt");
    const blockedWrite = await executeTool(
      "run",
      { command: `echo nope > "${deniedPath}"` },
      { workspace: ws, dataDir, env, sandbox: "workspace_write" },
    );
    assert.equal(existsSync(deniedPath), false);
    assert.match(blockedWrite.text, /\[exit code: [1-9]/);
    assert.match(blockedWrite.text, /\[os-sandbox: seatbelt\]/);
  },
);
