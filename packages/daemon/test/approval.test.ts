import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  abortApprovals,
  approvalConfigPath,
  evaluateApproval,
  getPendingApproval,
  listPendingApprovals,
  loadApprovalPolicy,
  requestApproval,
  resolveApproval,
  type ApprovalRule,
} from "../src/approval.ts";
import { subscribeRoomEvents } from "../src/events.ts";

test("evaluateApproval enforces deny > ask > mode > allow precedence", () => {
  const rules: ApprovalRule[] = [
    { tool: "run", pattern: "rm *", decision: "deny", reason: "destructive" },
    { tool: "run", pattern: "*", decision: "ask", reason: "shell confirm" },
    { tool: "run", decision: "allow" },
    { tool: "mcp__*", decision: "allow" },
    { tool: "mcp__dangerous_*", decision: "ask" },
  ];

  // deny beats ask + mode + allow
  const denied = evaluateApproval({
    tool: "run",
    target: "rm -rf /tmp/foo",
    modeDecision: "allow",
    rules,
  });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.source, "deny");
  assert.equal(denied.rule?.reason, "destructive");

  // ask beats mode + allow
  const asked = evaluateApproval({
    tool: "run",
    target: "ls -la",
    modeDecision: "allow",
    rules,
  });
  assert.equal(asked.decision, "ask");
  assert.equal(asked.source, "ask");

  // modeDecision beats allow
  const byMode = evaluateApproval({
    tool: "mcp__docs_search",
    target: "query",
    modeDecision: "deny",
    rules,
  });
  assert.equal(byMode.decision, "deny");
  assert.equal(byMode.source, "mode");

  // allow applies when deny, ask, and mode do not override
  const allowed = evaluateApproval({
    tool: "mcp__docs_search",
    target: "query",
    rules,
  });
  assert.equal(allowed.decision, "allow");
  assert.equal(allowed.source, "allow");
  assert.equal(allowed.rule?.tool, "mcp__*");

  // glob ask rule catches mcp__dangerous_*
  const mcpAsk = evaluateApproval({
    tool: "mcp__dangerous_drop",
    rules,
  });
  assert.equal(mcpAsk.decision, "ask");
  assert.equal(mcpAsk.source, "ask");
});

test("loadApprovalPolicy reads grouped and flat rules from approvals.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-approval-"));
  assert.deepEqual(loadApprovalPolicy(dir), []);

  writeFileSync(
    approvalConfigPath(dir),
    JSON.stringify({
      deny: [{ tool: "run", pattern: "sudo *", reason: "no sudo" }],
      ask: [{ tool: "mcp__*" }],
      allow: [{ tool: "read" }],
      rules: [{ tool: "write", pattern: "*.env", decision: "deny" }],
    }),
  );

  const rules = loadApprovalPolicy(dir);
  assert.equal(rules.length, 4);
  assert.equal(
    evaluateApproval({ tool: "run", target: "sudo ls", dataDir: dir }).decision,
    "deny",
  );
  assert.equal(
    evaluateApproval({ tool: "write", target: "secret.env", dataDir: dir }).decision,
    "deny",
  );
  assert.equal(evaluateApproval({ tool: "mcp__fs", dataDir: dir }).decision, "ask");
  assert.equal(evaluateApproval({ tool: "read", dataDir: dir }).decision, "allow");

  // malformed file safely returns empty policy
  writeFileSync(approvalConfigPath(dir), "{not-json");
  assert.deepEqual(loadApprovalPolicy(dir), []);
});

test("requestApproval / resolveApproval / abortApprovals manage one-shot waiters", async () => {
  const events: string[] = [];
  const off = subscribeRoomEvents("room-ap", (ev) => {
    const payload = ev.payload as { action?: string };
    events.push(`${ev.type}:${payload.action}`);
  });

  try {
    // Allow path
    const p1 = requestApproval({
      id: "ap-allow",
      roomId: "room-ap",
      botId: "bot-1",
      tool: "run",
      target: "echo ok",
    });
    assert.equal(getPendingApproval("ap-allow")?.tool, "run");
    assert.equal(listPendingApprovals("room-ap").length, 1);
    assert.equal(resolveApproval("ap-allow", true), true);
    assert.equal(await p1, true);
    assert.equal(resolveApproval("ap-allow", true), false);
    assert.equal(getPendingApproval("ap-allow"), null);

    // AbortSignal path
    const controller = new AbortController();
    const p2 = requestApproval({
      id: "ap-sig",
      roomId: "room-ap",
      botId: "bot-1",
      tool: "run",
      signal: controller.signal,
    });
    controller.abort();
    assert.equal(await p2, false);
    assert.equal(listPendingApprovals("room-ap").length, 0);

    // abortApprovals scopes by botId
    const p3 = requestApproval({
      id: "ap-bot-1",
      roomId: "room-ap",
      botId: "bot-1",
      tool: "run",
    });
    const p4 = requestApproval({
      id: "ap-bot-2",
      roomId: "room-ap",
      botId: "bot-2",
      tool: "run",
    });
    assert.equal(abortApprovals("room-ap", "bot-1"), 1);
    assert.equal(await p3, false);
    assert.equal(listPendingApprovals("room-ap").length, 1);
    assert.equal(resolveApproval("ap-bot-2", false), true);
    assert.equal(await p4, false);

    assert.ok(events.includes("approval:request"));
    assert.ok(events.includes("approval:resolved"));
  } finally {
    off();
  }
});
