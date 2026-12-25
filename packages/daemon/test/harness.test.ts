import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  defaultWorkspace,
  gateTool,
  parseSandbox,
  pathInsideWorkspace,
  policyFor,
  policyFromEnv,
  runAgentLoop,
  sandboxFromPosition,
} from "../src/harness.ts";
import { executeTool, guildTools } from "../src/tools.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "guild-harness-"));
}

const awayDirs: string[] = [];

/** Not under `/tmp` — Linux CI tmpdir is `/tmp`, which workspace_write now allows. */
function awayDir(): string {
  const root = join(homedir(), ".cache");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "guild-harness-out-"));
  awayDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of awayDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("default catalog seats ship workspace_write", async () => {
  const { DEFAULT_BOTS } = await import("../src/catalog/default-bots.ts");
  for (const seed of DEFAULT_BOTS) {
    assert.equal(
      sandboxFromPosition(seed.position),
      "workspace_write",
      seed.handle,
    );
  }
});

test("parseSandbox defaults to workspace_write", () => {
  assert.equal(parseSandbox(undefined), "workspace_write");
  assert.equal(parseSandbox("nope"), "workspace_write");
  assert.equal(parseSandbox("read_only"), "read_only");
  assert.equal(policyFromEnv({}).sandbox, "workspace_write");
  assert.equal(policyFromEnv({ GUILD_SANDBOX: "full_access" }).sandbox, "full_access");
  assert.ok(gateTool("mcp__echo__ping", {}));
  assert.ok(gateTool("browser", { action: "open", url: "https://example.com" }));
  assert.equal(gateTool("run", { command: "echo hi" }), null);
});

test("sandboxFromPosition reads the Tools line", () => {
  assert.equal(
    sandboxFromPosition("# RD\n\n## Tools\nsandbox: workspace_write\n"),
    "workspace_write",
  );
  assert.equal(sandboxFromPosition("# PM\n\n- sandbox: read_only\n"), "read_only");
  assert.equal(sandboxFromPosition("# no line"), undefined);
});

test("policyFor: env wins over position; position wins over default", () => {
  const position = "## Tools\nsandbox: workspace_write\n";
  assert.equal(policyFor({}, { position }).sandbox, "workspace_write");
  assert.equal(
    policyFor({ GUILD_SANDBOX: "read_only" }, { position }).sandbox,
    "read_only",
  );
  assert.equal(
    policyFor({ GUILD_SANDBOX: "full_access" }, { position }).sandbox,
    "full_access",
  );
  assert.equal(policyFor({}).workspace, defaultWorkspace());
  assert.equal(
    existsSync(join(defaultWorkspace(), "packages/daemon/cordis.yml")),
    true,
  );
});

test("read_only refuses run/write/mcp and allows read", async () => {
  const dir = tempDir();
  const path = join(dir, "note.txt");
  writeFileSync(path, "hello");
  const ctx = { sandbox: "read_only" as const, workspace: dir };
  const wrote = await executeTool("write", { path, content: "x" }, ctx);
  assert.equal(wrote.isError, true);
  assert.match(wrote.text, /read_only/);
  const ran = await executeTool("run", { command: "echo hi" }, ctx);
  assert.equal(ran.isError, true);
  assert.match(ran.text, /read_only/);
  const mcp = await executeTool("mcp__echo__ping", {}, ctx);
  assert.equal(mcp.isError, true);
  const read = await executeTool("read", { path }, ctx);
  assert.equal(read.isError, false);
  assert.equal(read.text, "hello");
  const names = guildTools([], ctx).map((tool) => tool.name);
  assert.deepEqual(
    names.sort(),
    ["cronjob", "list", "read", "read_spawn", "skill", "spawn"].sort(),
  );
  assert.equal(gateTool("spawn", { prompt: "survey the tree" }, ctx), null);
  assert.equal(gateTool("read_spawn", { agent_id: "x" }, ctx), null);
  assert.equal(gateTool("cronjob", { action: "list" }, ctx), null);
  assert.equal(gateTool("cronjob", { op: "list" }, ctx), null);
  const removed = gateTool("cronjob", { op: "remove", job_id: "x" }, ctx);
  assert.equal(removed?.isError, true);
  assert.match(removed?.text || "", /refused cronjob remove/);
});

test("mid-loop recap is kept and joined with the final reply", async () => {
  const drafts: string[] = [];
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async () => ({ text: "ok", isError: false }),
      onProgress: (update) => {
        if (update.draft) drafts.push(update.draft);
      },
    },
    ask: async ({ round }) => {
      if (round === 0) {
        return {
          calls: [{ id: "1", name: "read", args: { path: "a" } }],
          text: "先對 Title。",
        };
      }
      return { calls: [], text: "四城都對了。" };
    },
  });
  assert.equal(result?.text, "先對 Title。\n\n四城都對了。");
  assert.equal(result?.beats.length, 3);
  assert.equal(result?.beats[0]?.text, "先對 Title。");
  assert.equal(result?.beats[1]?.traces?.length, 1);
  assert.equal(result?.beats[2]?.text, "四城都對了。");
  assert.ok(drafts.includes("先對 Title。"));
  assert.ok(drafts.includes("先對 Title。\n\n四城都對了。"));
});

test("empty wrap keeps an earlier recap instead of emptyAfterTools", async () => {
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async () => ({ text: "ok", isError: false }),
    },
    ask: async ({ round, wrap }) => {
      if (wrap) return { calls: [same], text: "" };
      if (round === 0) {
        return { calls: [{ ...same, id: "0" }], text: "改完上線了。" };
      }
      return { calls: [{ ...same, id: String(round) }], text: "" };
    },
  });
  assert.equal(result?.text, "改完上線了。");
});

test("runAgentLoop runs a round's tools in parallel", async () => {
  const started: number[] = [];
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async (name) => {
        started.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 80));
        return { text: `did:${name}`, isError: false };
      },
    },
    ask: async ({ round }) => {
      if (round === 0) {
        return {
          calls: [
            { id: "1", name: "read", args: { path: "a" } },
            { id: "2", name: "list", args: { path: "b" } },
          ],
          text: "",
        };
      }
      return { calls: [], text: "ok" };
    },
  });
  assert.equal(result?.text, "ok");
  assert.equal(result?.traces.length, 2);
  assert.ok(started.length === 2);
  assert.ok(Math.abs(started[1] - started[0]) < 50);
});

test("one parallel batch of identical calls does not stall-wrap", async () => {
  const wraps: boolean[] = [];
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async () => ({ text: "ok", isError: false }),
    },
    ask: async ({ round, wrap }) => {
      wraps.push(wrap);
      if (round === 0) return { calls: [same, same, same], text: "" };
      return { calls: [], text: "done" };
    },
  });
  assert.equal(result?.text, "done");
  assert.deepEqual(wraps, [false, false]);
});

test("wrap after three identical rounds does not run another tool batch", async () => {
  const ran: string[] = [];
  const wraps: boolean[] = [];
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async (name, args) => {
        ran.push(`${name}:${JSON.stringify(args)}`);
        return { text: "ok", isError: false };
      },
    },
    ask: async ({ round, wrap }) => {
      wraps.push(wrap);
      if (round < 3) return { calls: [{ ...same, id: String(round) }], text: "" };
      return { calls: [same], text: "enough" };
    },
  });
  assert.equal(result?.text, "enough");
  assert.equal(ran.length, 3);
  assert.deepEqual(wraps, [false, false, false, true]);
});

test("wrap is terminal even if a late steer is queued", async () => {
  let pulls = 0;
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async () => ({ text: "ok", isError: false }),
      pullSteers: () => {
        pulls += 1;
        return pulls > 3 ? ["keep going"] : [];
      },
    },
    ask: async ({ round, wrap }) => {
      if (round < 3) return { calls: [{ ...same, id: String(round) }], text: "" };
      assert.equal(wrap, true);
      return { calls: [], text: "summary" };
    },
  });
  assert.equal(result?.text, "summary");
});

test("wrap with leftover calls and no text uses emptyAfterTools", async () => {
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async () => ({ text: "ok", isError: false }),
    },
    ask: async ({ round }) => {
      if (round < 3) return { calls: [{ ...same, id: String(round) }], text: "" };
      return { calls: [same], text: "" };
    },
  });
  assert.equal(result?.text, "（工具跑完了，但模型沒寫最終回覆）");
});

test("null ask after tools returns exhausted instead of dropping traces", async () => {
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async () => ({ text: "ok", isError: false }),
    },
    nullIfNoTraces: true,
    ask: async ({ round }) => {
      if (round === 0) return { calls: [same], text: "" };
      return null;
    },
  });
  assert.match(result?.text || "", /再送一次/);
  assert.equal(result?.traces.length, 1);
});

test("a normal final reply does not abort background spawns", async () => {
  const { attachSpawnHandles } = await import("../src/tools.ts");
  const abort = new AbortController();
  const ctx = {
    dispatch: async () => ({ text: "ok", isError: false }),
    spawnHandles: undefined as ReturnType<typeof attachSpawnHandles> | undefined,
  };
  attachSpawnHandles(ctx).set("child", {
    id: "child",
    title: "explorer",
    profile: "explorer",
    done: Promise.resolve({ text: "", isError: false }),
    abort,
  });
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  const result = await runAgentLoop({
    toolCtx: ctx,
    ask: async ({ round }) => {
      if (round === 0) return { calls: [same], text: "" };
      return { calls: [], text: "started explorer" };
    },
  });
  assert.equal(result?.text, "started explorer");
  assert.equal(abort.signal.aborted, false);
});

test("wrap aborts leftover background spawns", async () => {
  const { attachSpawnHandles } = await import("../src/tools.ts");
  const abort = new AbortController();
  const ctx = {
    dispatch: async () => ({ text: "ok", isError: false }),
    spawnHandles: undefined as ReturnType<typeof attachSpawnHandles> | undefined,
  };
  attachSpawnHandles(ctx).set("child", {
    id: "child",
    title: "explorer",
    profile: "explorer",
    done: Promise.resolve({ text: "", isError: false }),
    abort,
  });
  const same = { id: "1", name: "read", args: { path: "/tmp/a" } };
  await runAgentLoop({
    toolCtx: ctx,
    ask: async ({ round }) => {
      if (round < 3) return { calls: [{ ...same, id: String(round) }], text: "" };
      return { calls: [], text: "summary" };
    },
  });
  assert.equal(abort.signal.aborted, true);
});

test("workspace_write allows write inside and refuses outside", async () => {
  const workspace = tempDir();
  const inside = join(workspace, "ok.txt");
  const outside = join(awayDir(), "nope.txt");
  const ctx = { sandbox: "workspace_write" as const, workspace };
  const ok = await executeTool("write", { path: inside, content: "in" }, ctx);
  assert.equal(ok.isError, false);
  assert.equal(readFileSync(inside, "utf8"), "in");
  const bad = await executeTool("write", { path: outside, content: "out" }, ctx);
  assert.equal(bad.isError, true);
  assert.match(bad.text, /outside workspace/);
  assert.equal(pathInsideWorkspace(inside, workspace), true);
  assert.equal(pathInsideWorkspace(outside, workspace), false);
});

test("workspace_write refuses run cwd outside the workspace", async () => {
  const workspace = tempDir();
  const outside = awayDir();
  const ctx = { sandbox: "workspace_write" as const, workspace };
  const bad = await executeTool("run", { command: "pwd", workdir: outside }, ctx);
  assert.equal(bad.isError, true);
  assert.match(bad.text, /outside workspace/);
  const ok = await executeTool("run", { command: "pwd" }, ctx);
  assert.equal(ok.isError, false);
  assert.match(ok.text, new RegExp(workspace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("workspace_write run is not a shell jail", async () => {
  const workspace = tempDir();
  const leaked = join(awayDir(), "leaked.txt");
  writeFileSync(leaked, "payload-from-outside");
  const ctx = { sandbox: "workspace_write" as const, workspace };
  const viaRead = await executeTool("read", { path: leaked }, ctx);
  assert.equal(viaRead.isError, true);
  assert.match(viaRead.text, /outside workspace/);
  assert.ok(!viaRead.text.includes("payload-from-outside"));
  const viaShell = await executeTool(
    "run",
    { command: `cat ${JSON.stringify(leaked)}` },
    ctx,
  );
  assert.equal(viaShell.isError, false);
  assert.match(viaShell.text, /payload-from-outside/);
});

test("workspace_write refuses browser", async () => {
  const workspace = tempDir();
  const ctx = { sandbox: "workspace_write" as const, workspace };
  const refused = gateTool(
    "browser",
    { action: "open", url: "https://example.com" },
    ctx,
  );
  assert.ok(refused);
  assert.match(refused.text, /workspace_write refused browser/);
  const ran = await executeTool(
    "browser",
    { action: "open", url: "https://example.com" },
    ctx,
  );
  assert.equal(ran.isError, true);
  assert.match(ran.text, /full_access/);
  const names = guildTools([], ctx).map((tool) => tool.name);
  assert.ok(!names.includes("browser"));
  assert.ok(!names.includes("image_gen"));
  assert.ok(!names.includes("tts"));
  assert.ok(!names.includes("computer"));
  assert.ok(names.includes("read"));
  assert.ok(names.includes("run"));
});

test("workspace_write refuses computer; full_access allows it", async () => {
  const workspace = tempDir();
  const ctx = { sandbox: "workspace_write" as const, workspace };
  const refused = gateTool("computer", { action: "idle" }, ctx);
  assert.ok(refused);
  assert.match(refused.text, /workspace_write refused computer/);
  const ran = await executeTool("computer", { action: "idle" }, ctx);
  assert.equal(ran.isError, true);
  assert.match(ran.text, /full_access/);
  assert.equal(
    gateTool("computer", { action: "idle" }, { sandbox: "full_access", workspace }),
    null,
  );
});

test("workspace_write refuses read and list outside the workspace", async () => {
  const workspace = tempDir();
  const outside = awayDir();
  const leaked = join(outside, "secret.txt");
  writeFileSync(leaked, "do not read me");
  const ctx = { sandbox: "workspace_write" as const, workspace };
  const bad = gateTool("read", { path: "/etc/passwd" }, ctx);
  assert.ok(bad);
  assert.match(bad.text, /refused read outside workspace/);
  const file = await executeTool("read", { path: leaked }, ctx);
  assert.equal(file.isError, true);
  assert.match(file.text, /outside workspace/);
  assert.ok(!file.text.includes("do not read me"));
  const badList = gateTool("list", { path: outside }, ctx);
  assert.ok(badList);
  assert.match(badList.text, /refused list outside workspace/);
  const inside = join(workspace, "note.txt");
  writeFileSync(inside, "ok");
  assert.equal(gateTool("read", { path: inside }, ctx), null);
  assert.equal(gateTool("list", { path: "" }, ctx), null);
  const listed = await executeTool("list", { path: "." }, ctx);
  assert.equal(listed.isError, false);
  assert.match(listed.text, /note\.txt/);
});

test("workspace_write can read and write /tmp and GUILD_HOME/cache", async () => {
  const workspace = tempDir();
  const dataDir = tempDir();
  const ctx = { sandbox: "workspace_write" as const, workspace, dataDir };
  const scratch = join("/tmp", `guild-sandbox-${Date.now()}`);
  mkdirSync(scratch, { recursive: true });
  try {
    const note = join(scratch, "note.txt");
    const wrote = await executeTool("write", { path: note, content: "tmp-ok" }, ctx);
    assert.equal(wrote.isError, false);
    const read = await executeTool("read", { path: note }, ctx);
    assert.equal(read.isError, false);
    assert.equal(read.text, "tmp-ok");
    const listed = await executeTool("list", { path: scratch }, ctx);
    assert.equal(listed.isError, false);
    assert.match(listed.text, /note\.txt/);
    const ran = await executeTool("run", { command: "pwd", workdir: scratch }, ctx);
    assert.equal(ran.isError, false);
    const cacheFile = join(dataDir, "cache", "spillover", "out.txt");
    const cached = await executeTool(
      "write",
      { path: cacheFile, content: "spill" },
      ctx,
    );
    assert.equal(cached.isError, false);
    const cacheRead = await executeTool("read", { path: cacheFile }, ctx);
    assert.equal(cacheRead.isError, false);
    assert.equal(cacheRead.text, "spill");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("workspace_write refuses mcp", async () => {
  const refused = gateTool("mcp__echo__ping", {}, {
    sandbox: "workspace_write",
    workspace: tempDir(),
  });
  assert.ok(refused);
  assert.match(refused.text, /mcp/);
});

test("full_access is unchanged", async () => {
  const result = await executeTool(
    "run",
    { command: "echo guild-harness" },
    { sandbox: "full_access" },
  );
  assert.equal(result.isError, false);
  assert.match(result.text, /guild-harness/);
});

test("unset sandbox still runs inside the workspace", async () => {
  const result = await executeTool("run", { command: "echo guild-harness" });
  assert.equal(result.isError, false);
  assert.match(result.text, /guild-harness/);
});

test("runAgentLoop asks the model then executes tools", async () => {
  let round = 0;
  const applied: string[] = [];
  const result = await runAgentLoop({
    toolCtx: {
      dispatch: async (name) => ({ text: `did:${name}`, isError: false }),
    },
    ask: async () => {
      round += 1;
      if (round === 1) {
        return { calls: [{ id: "1", name: "run", args: { command: "true" } }], text: "" };
      }
      return { calls: [], text: "final" };
    },
    onTools: (_calls, outcomes) => {
      applied.push(outcomes[0]?.text ?? "");
    },
  });
  assert.equal(result?.text, "final");
  assert.equal(result?.traces[0]?.name, "run");
  assert.deepEqual(applied, ["did:run"]);
  assert.equal(round, 2);
});

test("executeTool dispatch uses the tools table, not a local switch", async () => {
  const names: string[] = [];
  const result = await executeTool("run", { command: "echo skip-me" }, {
    dispatch: async (name) => {
      names.push(name);
      return { text: `via-table:${name}`, isError: false };
    },
  });
  assert.deepEqual(names, ["run"]);
  assert.equal(result.text, "via-table:run");
});

test("workspace_write without a workspace falls back to the guild checkout", async () => {
  const homeSecret = join(homedir(), "secret.txt");
  const outside = gateTool("read", { path: homeSecret }, {
    sandbox: "workspace_write",
  });
  assert.ok(outside);
  assert.match(outside.text, /refused read outside workspace/);
  assert.ok(outside.text.includes(homeSecret));
  const key = gateTool("read", { path: join(homedir(), ".ssh", "id_rsa") }, {
    sandbox: "workspace_write",
  });
  assert.ok(key);
  assert.match(key.text, /refused read outside workspace/);
  assert.equal(
    gateTool(
      "read",
      { path: join(defaultWorkspace(), "package.json") },
      { sandbox: "workspace_write" },
    ),
    null,
  );
  assert.equal(
    gateTool("list", { path: "packages" }, { sandbox: "workspace_write" }),
    null,
  );
  const wrote = gateTool(
    "write",
    { path: join(homedir(), "pwned.txt"), content: "x" },
    { sandbox: "workspace_write" },
  );
  assert.ok(wrote);
  assert.match(wrote.text, /refused write outside workspace/);
  const ran = gateTool("run", { command: "pwd", workdir: homedir() }, {
    sandbox: "workspace_write",
  });
  assert.ok(ran);
  assert.match(ran.text, /refused run cwd outside workspace/);
  // A relative read resolves inside the workspace, not all of $HOME.
  const probe = await executeTool(
    "read",
    { path: "guild-sandbox-probe.txt" },
    { sandbox: "workspace_write" },
  );
  assert.equal(probe.isError, true);
  assert.ok(probe.text.includes(defaultWorkspace()));
  assert.ok(!probe.text.includes(join(homedir(), "guild-sandbox-probe.txt")));
});
