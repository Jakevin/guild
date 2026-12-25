import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runEval, runEvalCli } from "../src/eval.ts";

function jsonl(rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

function captureStream() {
  let text = "";
  return {
    write(chunk: string) {
      text += chunk;
      return true;
    },
    read() {
      return text;
    },
  };
}

test("eval scores healthy trajectory fixture and passes thresholds", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-eval-ok-"));
  const file = join(dir, "trajectory.jsonl");
  writeFileSync(
    file,
    jsonl([
      { seq: 0, turnId: "t1", kind: "user", summary: "hi", payload: { body: "hi" } },
      {
        seq: 1,
        turnId: "t1",
        kind: "tool",
        summary: "read a.ts",
        payload: { name: "read", args: { path: "a.ts" } },
        result: "ok",
        isError: false,
      },
      {
        seq: 2,
        turnId: "t1",
        kind: "assistant",
        summary: "done",
        result: "done",
        usage: { input: 100, output: 50, costUsd: 0.0012 },
      },
    ]),
  );

  try {
    const report = runEval(file, { maxErrorRate: 0.2, maxTokens: 500, failOnStall: true });
    assert.equal(report.pass, true);
    assert.equal(report.results.length, 1);
    const row = report.results[0];
    assert.equal(row.turns, 1);
    assert.equal(row.toolCalls, 1);
    assert.equal(row.toolErrors, 0);
    assert.equal(row.errorRate, 0);
    assert.equal(row.stallDetected, false);
    assert.equal(row.estimatedCostUsd, 0.0012);

    const out = captureStream();
    const err = captureStream();
    const code = runEvalCli({ targetPath: dir, json: true }, out, err);
    assert.equal(code, 0);
    assert.equal(err.read(), "");
    const parsed = JSON.parse(out.read()) as { pass: boolean };
    assert.equal(parsed.pass, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("eval detects stall, high error rate, and token threshold violations", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-eval-fail-"));
  const file = join(dir, "trajectory.jsonl");
  writeFileSync(
    file,
    jsonl([
      { seq: 0, turnId: "t1", kind: "user", summary: "fix it" },
      {
        seq: 1,
        turnId: "t1",
        kind: "tool",
        summary: "run test",
        payload: { name: "run", args: { command: "npm test" } },
        result: "fail",
        isError: true,
      },
      {
        seq: 2,
        turnId: "t1",
        kind: "tool",
        summary: "run test",
        payload: { name: "run", args: { command: "npm test" } },
        result: "fail",
        isError: true,
      },
      {
        seq: 3,
        turnId: "t1",
        kind: "tool",
        summary: "run test",
        payload: { name: "run", args: { command: "npm test" } },
        result: "fail",
        isError: true,
      },
      {
        seq: 4,
        turnId: "t1",
        kind: "assistant",
        summary: "still failing",
        usage: { totalTokens: 2000 },
      },
    ]),
  );

  try {
    const out = captureStream();
    const err = captureStream();
    const code = runEvalCli(
      {
        targetPath: file,
        thresholds: { maxErrorRate: 0.5, maxTokens: 1000, failOnStall: true },
      },
      out,
      err,
    );
    assert.equal(code, 1);
    assert.match(out.read(), /FAIL/);
    assert.match(out.read(), /stallDetected/);
    assert.match(out.read(), /errorRate/);
    assert.match(out.read(), /totalTokens/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
