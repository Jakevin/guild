import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createWorktree,
  isGitRepo,
  isWorktreeDirty,
  listWorktrees,
  removeWorktree,
  safeWorktreeId,
  worktreesDir,
} from "../src/worktree.ts";
import { writeModelsFile } from "../src/llm.ts";
import { spawnSubagent } from "../src/subagent.ts";
import { createBranch, closeBranch } from "../src/handlers/rooms.ts";
import { GuildStore } from "../src/store.ts";

function tempDir(prefix = "guild-wt-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function initGitRepo(): string {
  const dir = tempDir("guild-wt-repo-");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "hello\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

test("safeWorktreeId rejects traversal and bad characters", () => {
  assert.equal(safeWorktreeId("branch-1_a.b"), "branch-1_a.b");
  assert.throws(() => safeWorktreeId(""));
  assert.throws(() => safeWorktreeId("../escape"));
  assert.throws(() => safeWorktreeId("a/b"));
  assert.throws(() => safeWorktreeId("a\\b"));
  assert.throws(() => safeWorktreeId(".hidden"));
});

test("worktree create, list, dirty check, and idempotent remove on real git repo", () => {
  const dataDir = tempDir("guild-wt-data-");
  const repo = initGitRepo();
  const nonGit = tempDir("guild-wt-plain-");

  assert.equal(isGitRepo(repo), true);
  assert.equal(isGitRepo(nonGit), false);

  const wt = createWorktree(dataDir, "worker-1", repo);
  assert.equal(existsSync(wt.path), true);
  assert.equal(existsSync(join(wt.path, "README.md")), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(worktreesDir(dataDir)).mode & 0o777, 0o700);
  }
  assert.equal(isWorktreeDirty(wt.path), false);
  assert.deepEqual(
    listWorktrees(dataDir).map((item) => item.id),
    ["worker-1"],
  );

  writeFileSync(join(wt.path, "dirty.txt"), "wip\n");
  assert.equal(isWorktreeDirty(wt.path), true);

  const removed = removeWorktree(wt.path, repo);
  assert.equal(removed.removed, true);
  assert.equal(existsSync(wt.path), false);
  assert.deepEqual(listWorktrees(dataDir), []);

  const again = removeWorktree(wt.path, repo);
  assert.equal(again.removed, false);
  assert.equal(again.reason, "missing");
});

test("spawnSubagent isolate=worktree: non-git fallback, clean removal, dirty preservation", async () => {
  const dataDir = tempDir("guild-wt-spawn-");
  const repo = initGitRepo();
  const nonGit = tempDir("guild-wt-nongit-");
  let sawWorktreePath = "";
  let dirtyDuringRun = false;

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      const m = /Isolated git worktree: ([^\n"]+)/.exec(raw);
      sawWorktreePath = m ? m[1] : "";
      if (dirtyDuringRun && sawWorktreePath) {
        writeFileSync(join(sawWorktreePath, "patch.txt"), "kept\n");
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "ok" } }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    writeModelsFile(dataDir, {
      default: { provider: "mock", model: "m1" },
      providers: {
        mock: {
          name: "mock",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          api: "openai-completions" as const,
          apiKey: "k",
          models: [{ id: "m1" }],
        },
      },
    });

    // 1. Non-git workspace falls back with clear warning.
    const fallback = await spawnSubagent({
      prompt: "hi",
      isolate: "worktree",
      ctx: { dataDir, env: {}, sandbox: "full_access", workspace: nonGit },
    });
    assert.equal(fallback.isError, false);
    assert.match(fallback.text, /not a git repo/i);
    assert.equal(listWorktrees(dataDir).length, 0);

    // 2. Clean git worktree is removed in finally.
    dirtyDuringRun = false;
    const clean = await spawnSubagent({
      prompt: "hi",
      isolate: "worktree",
      ctx: { dataDir, env: {}, sandbox: "full_access", workspace: repo },
    });
    assert.equal(clean.isError, false);
    assert.ok(sawWorktreePath.length > 0);
    assert.equal(existsSync(sawWorktreePath), false);
    assert.equal(listWorktrees(dataDir).length, 0);

    // 3. Dirty git worktree is kept and reported.
    dirtyDuringRun = true;
    const dirty = await spawnSubagent({
      prompt: "hi",
      isolate: "worktree",
      ctx: { dataDir, env: {}, sandbox: "full_access", workspace: repo },
    });
    assert.equal(dirty.isError, false);
    assert.match(dirty.text, /Worktree kept with uncommitted changes:/);
    assert.equal(existsSync(sawWorktreePath), true);
    assert.equal(isWorktreeDirty(sawWorktreePath), true);
    removeWorktree(sawWorktreePath, repo);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

test("createBranch/closeBranch opt-in worktree support keeps default unchanged", async () => {
  const dataDir = tempDir("guild-wt-branch-");
  const repo = initGitRepo();
  const store = new GuildStore(dataDir);
  try {
    const parent = store.createChannel("main");
    const msg = store.appendMessage(parent.id, "you", "split");

    // Default: no worktree created.
    const plain = createBranch(store, parent.id, msg.id, "plain");
    assert.equal("worktreePath" in plain, false);
    assert.equal(listWorktrees(dataDir).length, 0);
    const closedPlain = await closeBranch(store, plain.id, false);
    assert.equal("worktreeRemoved" in closedPlain, false);

    // Opt-in worktree: clean close removes worktree.
    const isolated = createBranch(store, parent.id, msg.id, "iso", {
      isolate: "worktree",
      workspace: repo,
    }) as { id: string; worktreePath?: string };
    assert.ok(isolated.worktreePath && existsSync(isolated.worktreePath));
    const closedIso = (await closeBranch(store, isolated.id, false, process.env, {
      workspace: repo,
    })) as { ok: true; worktreeRemoved?: boolean };
    assert.equal(closedIso.worktreeRemoved, true);
    assert.equal(existsSync(isolated.worktreePath!), false);
  } finally {
    store.close();
  }
});
