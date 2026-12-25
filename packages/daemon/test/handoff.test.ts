import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildHandoffBrief, createHandoffRoom } from "../src/handoff.ts";
import { BUILTIN_SLASH_COMMANDS } from "../src/slash.ts";
import { GuildStore, StoreError } from "../src/store.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "guild-handoff-"));
}

test("BUILTIN_SLASH_COMMANDS registers /handoff metadata", () => {
  const handoff = BUILTIN_SLASH_COMMANDS.find((cmd) => cmd.name === "handoff");
  assert.ok(handoff);
  assert.match(handoff.usage, /^\/handoff/);
});

test("buildHandoffBrief extracts goal, decisions, tasks, files and redacts secrets", () => {
  const brief = buildHandoffBrief([
    {
      author: "you",
      body: "Implement **cost attribution** using api_key=sk-ant-1234567890abcdef and check https://example.com/docs/foo.ts",
    },
    {
      author: "bot-rd",
      body: [
        "### Status",
        "- Decided to reuse `packages/daemon/src/reasoning-catalog.ts` for pricing.",
        "- [x] Remove dead helper",
        "- [ ] Wire `estimateCostUsd` in packages/daemon/src/usage.ts",
        "TODO: Add unit tests in packages/daemon/test/usage.test.ts",
        "```ts",
        "const noise = 'skip-code-block.ts';",
        "```",
      ].join("\n"),
      parts: [
        {
          type: "tool",
          name: "read",
          detail: "packages/daemon/src/compact.ts",
          output: "ok",
        },
      ],
    },
    {
      author: "you",
      body: "/handoff clean-start",
    },
  ]);

  assert.match(brief, /# Handoff Brief/);
  assert.match(brief, /## Active Goal\nImplement cost attribution/);
  assert.doesNotMatch(brief, /\*\*|###|`/);
  assert.doesNotMatch(brief, /sk-ant-1234567890abcdef/);
  assert.match(brief, /\[redacted/);
  assert.match(brief, /## Recent Decisions[\s\S]*Decided to reuse packages\/daemon\/src\/reasoning-catalog\.ts/);
  assert.match(brief, /## Open Tasks[\s\S]*Wire estimateCostUsd/);
  assert.match(brief, /TODO: Add unit tests/);
  assert.doesNotMatch(brief, /Remove dead helper/);
  const filesSection = brief.split("## Referenced Files")[1] || "";
  assert.match(filesSection, /packages\/daemon\/src\/reasoning-catalog\.ts/);
  assert.match(filesSection, /packages\/daemon\/src\/usage\.ts/);
  assert.match(filesSection, /packages\/daemon\/test\/usage\.test\.ts/);
  assert.match(filesSection, /packages\/daemon\/src\/compact\.ts/);
  assert.doesNotMatch(filesSection, /docs\/foo\.ts/);
  assert.doesNotMatch(filesSection, /skip-code-block\.ts/);
});

test("buildHandoffBrief caps length and supports optional caller summarizer", () => {
  const brief = buildHandoffBrief(
    Array.from({ length: 20 }, (_, i) => ({
      author: i % 2 === 0 ? "you" : "bot-rd",
      body: `Decided item ${i}: ${"detail ".repeat(40)}`,
    })),
    { maxChars: 240 },
  );
  assert.ok(brief.length <= 240);
  assert.match(brief, /…$/);

  const custom = buildHandoffBrief(
    [{ author: "you", body: "ignored" }],
    { summarize: () => "Custom summary with token=supersecretvalue123" },
  );
  assert.equal(custom, "Custom summary with token=[redacted]");
});

test("createHandoffRoom creates a clean child room seeded only with the handoff brief", async () => {
  const store = new GuildStore(tempDir());
  try {
    const rd = store.listBots().find((bot) => bot.handle === "rd");
    assert.ok(rd);
    const source = store.createChannel("billing");
    store.addMember(source.id, rd.id);
    store.appendMessage(source.id, "you", "earlier chatter message to omit as raw transcript");
    store.appendMessage(source.id, "you", "@rd build cost attribution in packages/daemon/src/usage.ts");
    store.appendMessage(source.id, rd.id, "Decided to use models.dev pricing.\n- [ ] Add budget helper");

    const result = await createHandoffRoom(store, source.id, {
      name: "billing-v2",
    });
    assert.equal(result.room.kind, "channel");
    assert.equal(result.room.name, "billing-v2");
    assert.deepEqual(result.room.memberIds, [rd.id]);
    assert.equal(result.sourceRoomId, source.id);

    const msgs = store.listMessages(result.room.id);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].id, result.seedMessage.id);
    assert.equal(msgs[0].author, "you");
    assert.deepEqual(msgs[0].mentions, []);
    assert.match(msgs[0].body, /# Handoff Brief/);
    assert.match(msgs[0].body, /packages\/daemon\/src\/usage\.ts/);
    assert.doesNotMatch(msgs[0].body, /earlier chatter message to omit/);

    // Second handoff with the same name gets deduplicated.
    const second = await createHandoffRoom(store, source.id, {
      name: "billing-v2",
    });
    assert.notEqual(second.room.id, result.room.id);
    assert.notEqual(second.room.name, result.room.name);

    await assert.rejects(
      () => createHandoffRoom(store, "missing-room"),
      (err: unknown) => err instanceof StoreError && err.status === 404,
    );
  } finally {
    store.close();
  }
});
