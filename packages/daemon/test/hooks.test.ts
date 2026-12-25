import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_HOOK_TIMEOUT_MS, loadHooks, runHooks } from "../src/hooks.ts";
import { executeTool } from "../src/tools/executors.ts";

function writeHooks(dataDir: string, hooks: unknown): void {
  writeFileSync(join(dataDir, "hooks.json"), JSON.stringify(hooks), "utf8");
}

test("loadHooks returns empty array when file is missing or malformed", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-hooks-load-"));
  assert.deepEqual(loadHooks(undefined), []);
  assert.deepEqual(loadHooks(dir), []);

  writeFileSync(join(dir, "hooks.json"), "{not-json", "utf8");
  assert.deepEqual(loadHooks(dir), []);

  writeHooks(dir, { not: "an-array" });
  assert.deepEqual(loadHooks(dir), []);

  writeHooks(dir, [
    { event: "BogusEvent", command: "echo hi" },
    { event: "PreToolUse", command: "" },
    { event: "PreToolUse", matcher: "[invalid(", command: "echo hi" },
    { event: "PreToolUse", matcher: "^run$", command: "echo ok", timeoutMs: 2500 },
  ]);
  const defs = loadHooks(dir);
  assert.equal(defs.length, 1);
  assert.equal(defs[0]?.event, "PreToolUse");
  assert.equal(defs[0]?.matcher, "^run$");
  assert.equal(defs[0]?.timeoutMs, 2500);
  assert.equal(DEFAULT_HOOK_TIMEOUT_MS, 10_000);
});

test("PreToolUse exit code 2 hard-blocks executeTool with reason", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-hooks-exit2-"));
  const target = join(dataDir, "should-not-exist.txt");
  writeHooks(dataDir, [
    {
      event: "PreToolUse",
      matcher: "^write$",
      command: `echo "blocked by policy" >&2; exit 2`,
    },
  ]);

  const out = await executeTool(
    "write",
    { path: target, content: "nope" },
    { dataDir, sandbox: "full_access", roomId: "r1" },
  );
  assert.equal(out.isError, true);
  assert.match(out.text, /blocked by policy/);
});

test("PreToolUse JSON deny decision hard-blocks execution", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-hooks-deny-"));
  writeHooks(dataDir, [
    {
      event: "PreToolUse",
      matcher: "^run$",
      command: `node -e 'process.stdout.write(JSON.stringify({ decision: "deny", reason: "dangerous shell" }))'`,
    },
  ]);

  const out = await executeTool(
    "run",
    { command: "echo SHOULD_NOT_RUN" },
    { dataDir, sandbox: "full_access", roomId: "r2" },
  );
  assert.equal(out.isError, true);
  assert.equal(out.text, "dangerous shell");
});

test("PreToolUse hints (plain text and JSON hint) are appended non-blockingly", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-hooks-hint-"));
  writeHooks(dataDir, [
    {
      event: "PreToolUse",
      matcher: "^run$",
      command: `echo "pre-plain-hint"`,
    },
    {
      event: "PreToolUse",
      matcher: "^run$",
      command: `printf '{"decision":"allow","hint":"pre-json-hint"}'`,
    },
    {
      event: "PreToolUse",
      matcher: "^run$",
      command: `printf '{"decision":"allow"}'`,
    },
  ]);

  const out = await executeTool(
    "run",
    { command: "echo HELLO_TOOL" },
    { dataDir, sandbox: "full_access" },
  );
  assert.equal(out.isError, false);
  assert.match(out.text, /HELLO_TOOL/);
  assert.match(out.text, /pre-plain-hint/);
  assert.match(out.text, /pre-json-hint/);
  assert.doesNotMatch(out.text, /"decision":"allow"/);
});

test("PostToolUse receives outcome JSON on stdin and appends feedback", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-hooks-post-"));
  writeHooks(dataDir, [
    {
      event: "PostToolUse",
      matcher: "^run$",
      command: `node -e '
        let d = "";
        process.stdin.on("data", c => d += c);
        process.stdin.on("end", () => {
          const p = JSON.parse(d);
          process.stdout.write("post:" + p.event + ":" + p.tool + ":" + p.roomId + ":" + p.sandbox + ":" + String(p.outcome && p.outcome.isError));
        });
      '`,
    },
  ]);

  const out = await executeTool(
    "run",
    { command: "echo BODY" },
    { dataDir, roomId: "room-7", sandbox: "full_access" },
  );
  assert.equal(out.isError, false);
  assert.match(out.text, /BODY/);
  assert.match(out.text, /post:PostToolUse:run:room-7:full_access:false/);
});

test("regex matcher skips non-matching tools", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-hooks-matcher-"));
  writeHooks(dataDir, [
    {
      event: "PreToolUse",
      matcher: "^write$",
      command: "exit 2",
    },
  ]);

  const out = await executeTool(
    "run",
    { command: "echo ALLOWED" },
    { dataDir, sandbox: "full_access" },
  );
  assert.equal(out.isError, false);
  assert.match(out.text, /ALLOWED/);
});

test("hook timeout fails safe with hint instead of hanging", async () => {
  const res = await runHooks(
    { event: "PreToolUse", tool: "run", args: { command: "echo hi" } },
    {
      hooks: [
        {
          event: "PreToolUse",
          command: "sleep 5",
          timeoutMs: 120,
        },
      ],
    },
  );
  assert.equal(res.blocked, false);
  assert.equal(res.hints.length, 1);
  assert.match(res.hints[0] ?? "", /timed out after 120ms/);
});

test("hook honors AbortSignal cleanly", async () => {
  const ac = new AbortController();
  const pending = runHooks(
    { event: "PreToolUse", tool: "run", args: {} },
    {
      signal: ac.signal,
      hooks: [{ event: "PreToolUse", command: "sleep 5", timeoutMs: 5000 }],
    },
  );
  setTimeout(() => ac.abort(), 60);
  await assert.rejects(
    pending,
    (err: unknown) =>
      Boolean(err && typeof err === "object" && "name" in err && err.name === "AbortError"),
  );
});
