import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPACT_THRESHOLD_TOKENS,
  captureUsageAnchor,
  compactThresholdFor,
  markCompactDeferred,
  markCompacted,
  noteProviderUsage,
  peekRoomUsage,
  resetRoomUsageForTests,
  resolvePressure,
  shouldCompress,
  shouldDeferToRealUsage,
  anchoredContextTokens,
} from "../src/usage-anchor.ts";
import { dispatchComplete } from "../src/llm/adapters.ts";
import { SEND_TOKEN_BUDGET, fitSendWithUsage, sendBudgetFor } from "../src/send-budget.ts";
import { planCompact } from "../src/compact.ts";

test("captureUsageAnchor stores the priced prefix fingerprint", () => {
  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: "hello" },
  ];
  const anchor = captureUsageAnchor(1200, 80, messages);
  assert.ok(anchor);
  assert.equal(anchor.promptTokens, 1200);
  assert.equal(anchor.baseCount, 2);
  assert.equal(anchor.baseLastRole, "user");
  assert.equal(captureUsageAnchor(0, 10, messages), null);
});

test("anchoredContextTokens adds only the delta after the priced prefix", () => {
  const sent = [
    { role: "system", content: "sys" },
    { role: "user", content: "hello" },
  ];
  const anchor = captureUsageAnchor(1000, 50, sent)!;
  const withReply = [
    ...sent,
    { role: "assistant", content: "hi" },
    { role: "tool", content: "out" },
  ];
  const tokens = anchoredContextTokens(withReply, anchor, (delta) => {
    assert.equal(delta.length, 1);
    assert.equal((delta[0] as { role: string }).role, "tool");
    return 40;
  });
  assert.equal(tokens, 1090);
  assert.equal(anchoredContextTokens(sent.slice(0, 1), anchor, () => 0), null);
});

test("Hermes gate: rough over threshold waits once; real never waits", () => {
  assert.equal(
    shouldDeferToRealUsage({
      source: "rough",
      tokens: COMPACT_THRESHOLD_TOKENS + 1,
      threshold: COMPACT_THRESHOLD_TOKENS,
      window: 400_000,
      alreadyWaited: false,
    }),
    true,
  );
  assert.equal(
    shouldDeferToRealUsage({
      source: "rough",
      tokens: COMPACT_THRESHOLD_TOKENS + 1,
      threshold: COMPACT_THRESHOLD_TOKENS,
      window: 400_000,
      alreadyWaited: true,
    }),
    false,
  );
  assert.equal(
    shouldDeferToRealUsage({
      source: "real",
      tokens: COMPACT_THRESHOLD_TOKENS + 1,
      threshold: COMPACT_THRESHOLD_TOKENS,
      window: 400_000,
      alreadyWaited: false,
    }),
    false,
  );
  assert.equal(
    shouldDeferToRealUsage({
      source: "rough",
      tokens: 400_000,
      threshold: COMPACT_THRESHOLD_TOKENS,
      window: 400_000,
      alreadyWaited: false,
    }),
    false,
  );
  assert.equal(shouldCompress(COMPACT_THRESHOLD_TOKENS, COMPACT_THRESHOLD_TOKENS), false);
  assert.equal(shouldCompress(COMPACT_THRESHOLD_TOKENS + 1, COMPACT_THRESHOLD_TOKENS), true);
});

test("awaiting real usage after compact reports 0 pressure", () => {
  const pressure = resolvePressure({
    rough: 200_000,
    lastPromptTokens: -1,
    awaitingAfterCompact: true,
  });
  assert.equal(pressure.tokens, 0);
  assert.equal(pressure.source, "real");
});

test("planCompact without a room still compacts on a rough over-budget", () => {
  resetRoomUsageForTests();
  const history = Array.from({ length: 24 }, (_, i) => ({
    id: "m" + i,
    author: i % 2 === 0 ? "you" : "bot-rd",
    body: "x".repeat(800) + " " + i,
  }));
  const plan = planCompact({
    system: "sys",
    history,
    userMessage: "now",
    tokenLimit: 1_200,
  });
  assert.equal(plan.mode, "compact");
});

test("planCompact with a room defers the first rough over-budget", () => {
  resetRoomUsageForTests();
  const history = Array.from({ length: 24 }, (_, i) => ({
    id: "m" + i,
    author: i % 2 === 0 ? "you" : "bot-rd",
    body: "x".repeat(800) + " " + i,
  }));
  const first = planCompact({
    system: "sys",
    history,
    userMessage: "now",
    tokenLimit: 1_200,
    roomId: "room-a",
  });
  assert.equal(first.mode, "full");
  assert.equal(peekRoomUsage("room-a")?.waitedOnce, true);
  const second = planCompact({
    system: "sys",
    history,
    userMessage: "now",
    tokenLimit: 1_200,
    roomId: "room-a",
  });
  assert.equal(second.mode, "compact");
});

test("planCompact uses last provider prompt tokens instead of a high rough guess", () => {
  resetRoomUsageForTests();
  noteProviderUsage("room-b", [{ role: "user", content: "hi" }], {
    input: 400,
    output: 20,
  });
  const history = Array.from({ length: 24 }, (_, i) => ({
    id: "m" + i,
    author: i % 2 === 0 ? "you" : "bot-rd",
    body: "x".repeat(800) + " " + i,
  }));
  const plan = planCompact({
    system: "sys",
    history,
    userMessage: "now",
    tokenLimit: 1_200,
    roomId: "room-b",
  });
  assert.equal(plan.mode, "full");
});

test("markCompacted then real usage clears the post-compact latch", () => {
  resetRoomUsageForTests();
  markCompactDeferred("room-c");
  markCompacted("room-c");
  assert.equal(peekRoomUsage("room-c")?.lastPromptTokens, -1);
  noteProviderUsage("room-c", [{ role: "user", content: "hi" }], {
    input: 900,
    output: 10,
  });
  assert.equal(peekRoomUsage("room-c")?.lastPromptTokens, 900);
  assert.equal(peekRoomUsage("room-c")?.awaitingAfterCompact, false);
});

test("compactThresholdFor and sendBudgetFor scale with model contextWindow", () => {
  assert.equal(compactThresholdFor(), COMPACT_THRESHOLD_TOKENS);
  assert.equal(compactThresholdFor(0), COMPACT_THRESHOLD_TOKENS);
  assert.equal(compactThresholdFor(Number.NaN), COMPACT_THRESHOLD_TOKENS);
  assert.equal(sendBudgetFor(), SEND_TOKEN_BUDGET);
  assert.equal(sendBudgetFor(-1), SEND_TOKEN_BUDGET);

  assert.equal(compactThresholdFor(32_000), 22_400);
  assert.equal(sendBudgetFor(32_000), 28_800);
  assert.equal(compactThresholdFor(128_000), 89_600);
  assert.equal(sendBudgetFor(128_000), 115_200);
  assert.equal(compactThresholdFor(200_000), 140_000);
  assert.equal(sendBudgetFor(200_000), 180_000);
  assert.ok(compactThresholdFor(1_000_000) < sendBudgetFor(1_000_000));
});

test("fitSendWithUsage respects per-model contextWindow", () => {
  resetRoomUsageForTests();
  const messages = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: "a".repeat(5000),
  }));
  // Pretend provider reported 25k prompt tokens: below default 88k, above 32k threshold (22.4k).
  noteProviderUsage("room-win", messages, { input: 25_000, output: 100 });
  const defaultFitted = fitSendWithUsage(messages, 0, { roomId: "room-win" });
  assert.equal(defaultFitted.length, messages.length);
  const smallFitted = fitSendWithUsage(messages, 0, {
    roomId: "room-win",
    contextWindow: 32_000,
  });
  assert.ok(smallFitted.length < messages.length);
});

test("completeAnthropicTools anchors single-round cache-inclusive usage, emits cache_control, and forwards effort", async () => {
  resetRoomUsageForTests();
  const payloads: Record<string, unknown>[] = [];
  let call = 0;
  const result = await dispatchComplete(
    {
      providerId: "anthropic",
      model: "claude-sonnet-4-5",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "sk-ant-test",
      api: "anthropic-messages",
      contextWindow: 200_000,
      fetch: (async (_url, init) => {
        call += 1;
        payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (call === 1) {
          return new Response(
            JSON.stringify({
              stop_reason: "tool_use",
              content: [{ type: "tool_use", id: "t1", name: "list", input: { path: "." } }],
              usage: {
                input_tokens: 1_000,
                output_tokens: 50,
                cache_read_input_tokens: 18_000,
                cache_creation_input_tokens: 1_000,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            stop_reason: "end_turn",
            content: [{ type: "text", text: "done" }],
            usage: {
              input_tokens: 2_000,
              output_tokens: 20,
              cache_read_input_tokens: 19_000,
              cache_creation_input_tokens: 0,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    },
    "System prompt",
    [{ role: "user", content: "hi" }],
    0.2,
    true,
    {
      dataDir: "/tmp",
      spawnDepth: 0,
      allowWrite: false,
      roomId: "room-ant",
    },
    "high",
  );
  assert.equal(result?.text, "done");
  // Cumulative usage sums both rounds (3_000 uncached + 37_000 cacheRead + 1_000 cacheWrite).
  assert.equal(result?.usage?.input, 3_000);
  assert.equal(result?.usage?.cacheRead, 37_000);
  assert.equal(result?.usage?.cacheWrite, 1_000);
  // Usage anchor must record the SINGLE-ROUND total prompt tokens (2_000 + 19_000 = 21_000), not cumulative 41_000.
  assert.equal(peekRoomUsage("room-ant")?.lastPromptTokens, 21_000);
  assert.equal(peekRoomUsage("room-ant")?.lastCompletionTokens, 20);
  // Verify Anthropic prompt cache breakpoints on system and last tool, plus effort forwarding.
  const first = payloads[0]!;
  assert.deepEqual(first.system, [
    { type: "text", text: "System prompt", cache_control: { type: "ephemeral" } },
  ]);
  const sentTools = first.tools as Record<string, unknown>[];
  assert.ok(Array.isArray(sentTools) && sentTools.length > 0);
  assert.deepEqual(sentTools[sentTools.length - 1]?.cache_control, {
    type: "ephemeral",
  });
  assert.deepEqual(first.output_config, { effort: "high" });
});

test("completeOpenAiTools anchors single-round prompt_tokens rather than cumulative sum", async () => {
  resetRoomUsageForTests();
  let call = 0;
  const result = await dispatchComplete(
    {
      providerId: "openai",
      model: "gpt-4.1-mini",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-oa-test",
      api: "openai-completions",
      fetch: (async () => {
        call += 1;
        if (call === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "c1",
                        type: "function",
                        function: { name: "list", arguments: "{\"path\":\".\"}" },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 50_000, completion_tokens: 100, total_tokens: 50_100 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "all set" } }],
            usage: { prompt_tokens: 51_200, completion_tokens: 40, total_tokens: 51_240 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    },
    "System prompt",
    [{ role: "user", content: "hi" }],
    0.2,
    true,
    {
      dataDir: "/tmp",
      spawnDepth: 0,
      allowWrite: false,
      roomId: "room-oa",
    },
  );
  assert.equal(result?.text, "all set");
  assert.equal(result?.usage?.input, 101_200);
  // Anchor must reflect round 2 only (51_200), not cumulative 101_200!
  assert.equal(peekRoomUsage("room-oa")?.lastPromptTokens, 51_200);
  assert.equal(peekRoomUsage("room-oa")?.lastCompletionTokens, 40);
});
