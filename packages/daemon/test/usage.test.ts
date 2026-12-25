import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addUsage,
  blankUsage,
  checkBudget,
  estimateCostUsd,
  fromAnthropicUsage,
  fromOpenAiUsage,
  fromPiUsage,
  promptTokensOf,
} from "../src/usage.ts";

test("addUsage sums pi-ai rounds", () => {
  const acc = blankUsage();
  addUsage(acc, fromPiUsage({
    input: 100,
    output: 40,
    cacheRead: 80,
    totalTokens: 140,
    cost: { total: 0.01 },
  }));
  addUsage(acc, fromPiUsage({
    input: 20,
    output: 10,
    cacheRead: 5,
    totalTokens: 30,
    cost: { total: 0.002 },
  }));
  assert.equal(acc.input, 120);
  assert.equal(acc.output, 50);
  assert.equal(acc.cacheRead, 85);
  assert.equal(acc.totalTokens, 170);
  assert.equal(acc.rounds, 2);
  assert.ok(Math.abs((acc.costUsd ?? 0) - 0.012) < 1e-9);
});

test("fromOpenAiUsage and fromAnthropicUsage map provider fields", () => {
  const oa = fromOpenAiUsage({
    prompt_tokens: 80,
    completion_tokens: 20,
    total_tokens: 100,
    prompt_tokens_details: { cached_tokens: 60 },
  });
  assert.equal(oa.input, 80);
  assert.equal(oa.output, 20);
  assert.equal(oa.cacheRead, 60);
  assert.equal(oa.totalTokens, 100);
  const ant = fromAnthropicUsage({
    input_tokens: 50,
    output_tokens: 7,
    cache_read_input_tokens: 40,
    cache_creation_input_tokens: 10,
  });
  assert.equal(ant.input, 50);
  assert.equal(ant.cacheRead, 40);
  assert.equal(ant.cacheWrite, 10);
  assert.equal(ant.totalTokens, 57);
  assert.equal(promptTokensOf(ant), 100);
  assert.equal(promptTokensOf(null), 0);
  assert.equal(promptTokensOf({ input: 20 }), 20);
});

test("estimateCostUsd prefers populated costUsd and falls back to pricing", () => {
  const pricing = {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
  };
  // Pi OAuth populated costUsd wins over pricing calculation.
  assert.equal(
    estimateCostUsd(
      { input: 1_000_000, output: 1_000_000, costUsd: 0.42 },
      pricing,
    ),
    0.42,
  );
  // Blank/zero costUsd falls back to pricing.
  const est = estimateCostUsd(
    { input: 100_000, output: 20_000, cacheRead: 500_000, costUsd: 0 },
    pricing,
  );
  assert.ok(est !== undefined);
  assert.ok(Math.abs(est - (0.3 + 0.3 + 0.15)) < 1e-9);
  // Missing pricing returns existing costUsd or undefined.
  assert.equal(estimateCostUsd({ input: 100, output: 50 }), undefined);
  assert.equal(estimateCostUsd(null, pricing), undefined);
  assert.equal(estimateCostUsd({ input: 100, costUsd: 0 }), 0);
  // Partial pricing computes only available rates.
  assert.ok(
    Math.abs((estimateCostUsd({ input: 500_000, output: 100_000 }, { inputPerMillion: 2 }) ?? 0) - 1) < 1e-9,
  );
});

test("checkBudget reports ok, over, pct, and handles disabled caps", () => {
  assert.deepEqual(checkBudget(2.5, 10), { ok: true, over: false, pct: 25 });
  assert.deepEqual(checkBudget(10, 10), { ok: true, over: false, pct: 100 });
  assert.deepEqual(checkBudget(12.5, 10), { ok: false, over: true, pct: 125 });
  assert.deepEqual(checkBudget(5, 0), { ok: true, over: false, pct: 0 });
  assert.deepEqual(checkBudget(5, -1), { ok: true, over: false, pct: 0 });
  assert.deepEqual(checkBudget(-2, 10), { ok: true, over: false, pct: 0 });
});
