import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chatTurnSystem } from "../src/handlers.ts";
import { writeModelsFile } from "../src/llm.ts";
import {
  allowMemoryHarvest,
  applyMemoryUpdate,
  buildTidyPrompt,
  clipTidyAsk,
  formatTurnEvidence,
  harvestBotMemory,
  localMergeQuestMemory,
  MEMORY_FILE_CAP,
  parseTidyMemory,
  parseVerifyVerdict,
  redactSecrets,
  shouldHarvestMemory,
  shouldVerifyMemory,
  stampMemoryUpdated,
} from "../src/memory.ts";
import { closeApp, closeServer, listen as listenApp } from "./app.ts";
import { readPageBundle } from "./public-source.ts";
import { bareDmRoomId, GuildStore, isBareDmId } from "../src/store.ts";

const CHAT_HTML = fileURLToPath(
  new URL("../src/public/chat.html", import.meta.url),
);

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "guild-memory-"));
}

async function listen(dataDir: string) {
  writeModelsFile(dataDir, { default: null, providers: {} });
  const app = await listenApp(dataDir, {});
  return { server: app.server, origin: app.origin };
}

async function json(origin: string, path: string, init?: RequestInit) {
  const response = await fetch(`${origin}${path}`, init);
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body };
}

test("shouldHarvestMemory skips greetings and empty turns", () => {
  assert.equal(shouldHarvestMemory("早安"), false);
  assert.equal(shouldHarvestMemory("hi!"), false);
  assert.equal(shouldHarvestMemory("ok"), false);
  assert.equal(
    shouldHarvestMemory("之後這個專案用 pnpm，測試指令是 pnpm test"),
    true,
  );
});

test("act tools must pass an independent verdict before MEMORY harvest", () => {
  assert.equal(shouldVerifyMemory([]), false);
  assert.equal(
    shouldVerifyMemory([{ type: "thinking", text: "I will ship it" }]),
    false,
  );
  assert.equal(
    shouldVerifyMemory([{ type: "tool", name: "read", detail: "a.ts", output: "ok" }]),
    false,
  );
  assert.equal(
    shouldVerifyMemory([
      { type: "tool", name: "run", detail: "git push", output: "rejected", isError: true },
    ]),
    true,
  );
  const evidence = formatTurnEvidence([
    { type: "thinking", text: "ship now" },
    { type: "text", text: "Pushed v0.2.41" },
    { type: "tool", name: "run", detail: "git push", output: "error: failed", isError: true },
  ]);
  assert.match(evidence, /git push/);
  assert.match(evidence, /error: failed/);
  assert.doesNotMatch(evidence, /ship now/);
  assert.doesNotMatch(evidence, /Pushed v0\.2\.41/);
  assert.equal(parseVerifyVerdict('{"verdict":"fail","why":"push rejected"}'), "fail");
  assert.equal(parseVerifyVerdict("pass"), "pass");
  assert.equal(parseVerifyVerdict("PASS"), "pass");
  assert.equal(parseVerifyVerdict("PASS because tests ran"), null);
  assert.equal(parseVerifyVerdict("Pass looks tempting, but the tool failed."), null);
  assert.equal(parseVerifyVerdict('{"verdict":"pass",}'), null);
  assert.equal(parseVerifyVerdict('{"why":"pass"}'), null);
  assert.equal(parseVerifyVerdict(""), null);
  assert.equal(allowMemoryHarvest(false, null), true);
  assert.equal(allowMemoryHarvest(true, "pass"), true);
  assert.equal(allowMemoryHarvest(true, "fail"), false);
  assert.equal(allowMemoryHarvest(true, "unresolved"), false);
  assert.equal(allowMemoryHarvest(true, null), false);
});

test("turn evidence keeps the run exit line and later act tools", () => {
  const stdout = `${"ok\n".repeat(2000)}`;
  const failed = formatTurnEvidence([
    {
      type: "tool",
      name: "run",
      detail: "npm test",
      output: `${stdout}\n[stderr]\nassertion failed\n[exit code: 1]`,
      isError: false,
    },
  ]);
  assert.match(failed, /\[exit code: 1\]/);
  assert.match(failed, /\[stderr\]/);
  assert.match(failed, /assertion failed/);
  assert.match(failed, /truncated/);

  const reads = Array.from({ length: 8 }, (_, i) => ({
    type: "tool" as const,
    name: "read",
    detail: `r${i}.ts`,
    output: "x",
  }));
  const later = formatTurnEvidence([
    ...reads,
    {
      type: "tool",
      name: "write",
      detail: "out.ts\nexport const n = 1;",
      output: "wrote out.ts (18 bytes)",
    },
  ]);
  assert.match(later, /write out\.ts/);
  assert.match(later, /export const n = 1/);
  assert.doesNotMatch(later, /r0\.ts/);
  assert.match(later, /r7\.ts/);

  const runs = Array.from({ length: 10 }, (_, i) => ({
    type: "tool" as const,
    name: "run",
    detail: `cmd-${i}`,
    output: `${"y".repeat(1500)}\n[exit code: ${i}]`,
  }));
  const block = formatTurnEvidence(runs);
  assert.ok(block.length <= 12_000);
  assert.match(block, /cmd-9/);
  assert.match(block, /\[exit code: 9\]/);
  assert.doesNotMatch(block, /cmd-0/);
});

test("localMergeQuestMemory appends a closed quest under a heading", () => {
  const merged = localMergeQuestMemory(
    "# Parent\n- keep H1 Pixelify\n",
    "# pages\n- four locales on site/index.html\n",
    "pages",
  );
  assert.match(String(merged), /Pixelify/);
  assert.match(String(merged), /site\/index\.html/);
  assert.match(String(merged), /## pages/);
  assert.equal(localMergeQuestMemory("# same", "", "x"), null);
});

test("stampMemoryUpdated upserts an ISO header and leaves empty files empty", () => {
  const now = new Date("2026-09-07T01:26:28.717Z");
  assert.equal(stampMemoryUpdated("", now), "");
  assert.equal(
    stampMemoryUpdated("# Room\n- ship Friday", now),
    "Updated: 2026-09-07T01:26:28Z\n\n# Room\n- ship Friday",
  );
  assert.equal(
    stampMemoryUpdated("Updated: 2026-01-01T00:00:00Z\n\n- keep", now),
    "Updated: 2026-09-07T01:26:28Z\n\n- keep",
  );
});

test("clipTidyAsk trims and the tidy prompt treats ask as the live task", () => {
  assert.equal(clipTidyAsk("  刪除v0.2.26降版的記憶  "), "刪除v0.2.26降版的記憶");
  assert.equal(clipTidyAsk("x".repeat(600)).length, 500);
  const prompt = buildTidyPrompt({
    scope: "bot",
    current: "- 過期 v0.2.26 切版作廢\n- 線上 v0.2.33",
    ask: "刪除v0.2.26降版的記憶",
  });
  assert.match(prompt, /Live task/);
  assert.match(prompt, /刪除v0\.2\.26降版的記憶/);
  assert.match(prompt, /this is the Plan directive/);
  assert.match(prompt, /wait-for-human blocker after the human already asked/);
  assert.match(prompt, /shipped or withdrawn version cut/);
  assert.doesNotMatch(
    buildTidyPrompt({ scope: "channel", current: "- keep" }),
    /Live task/,
  );
});

test("parseTidyMemory reads harness JSON and dates the file", () => {
  const now = new Date("2026-09-07T01:26:28.717Z");
  const parsed = parseTidyMemory(
    JSON.stringify({
      plan: "Drop void 0.2.26; keep current 0.2.33",
      needs: ["v0.2.34 scope"],
      dropped: ["PID trivia"],
      body: "## Current\n- 2026-09-07 online v0.2.33",
    }),
    now,
  );
  assert.ok(parsed);
  assert.match(parsed.body, /^Updated: 2026-09-07T01:26:28Z/);
  assert.match(parsed.body, /online v0\.2\.33/);
  assert.equal(parsed.needs[0], "v0.2.34 scope");
  assert.match(parsed.proposal, /Still open|Needs/);
  assert.match(parsed.proposal, /v0\.2\.34 scope/);
});

test("applyMemoryUpdate keeps NO_CHANGE and redacts keys", () => {
  assert.equal(applyMemoryUpdate("# old", "NO_CHANGE"), null);
  assert.equal(applyMemoryUpdate("# old", "no_change"), null);
  assert.equal(applyMemoryUpdate("# same", "# same"), null);
  const next = applyMemoryUpdate(
    "",
    "# Memory\n- uses sk-abcdefghijklmnop\n- prefers pnpm",
  );
  assert.match(String(next), /\[redacted-key\]/);
  assert.match(String(next), /pnpm/);
});

test("bot and channel MEMORY.md round-trip; DMs have no channel memory", async () => {
  const dataDir = tempHome();
  const { server, origin } = await listen(dataDir);
  try {
    const space = (await json(origin, "/workspace")).body as {
      bots: { id: string; handle: string }[];
    };
    const rd = space.bots.find((bot) => bot.handle === "rd");
    assert.ok(rd);

    const emptyBot = await json(origin, `/bots/${rd.id}/memory.md`);
    assert.equal(emptyBot.status, 200);
    assert.equal(emptyBot.body.body, "");

    const savedBot = await json(origin, `/bots/${rd.id}/memory.md`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "# Bot memory\n- RD owns reviews" }),
    });
    assert.equal(savedBot.status, 200);
    assert.match(String(savedBot.body.body), /RD owns reviews/);
    assert.match(String(savedBot.body.body), /^Updated: \d{4}-\d{2}-\d{2}T/);

    const firstLog = await json(origin, `/bots/${rd.id}/memory.md/log`);
    assert.equal(firstLog.status, 200);
    assert.equal((firstLog.body.entries as unknown[]).length, 0);

    const savedBot2 = await json(origin, `/bots/${rd.id}/memory.md`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "# Bot memory\n- RD owns reviews\n- prefers pnpm" }),
    });
    assert.equal(savedBot2.status, 200);
    const botLog = await json(origin, `/bots/${rd.id}/memory.md/log`);
    assert.equal(botLog.status, 200);
    const botEntries = botLog.body.entries as { id: string }[];
    assert.equal(botEntries.length, 1);
    const restored = await json(origin, `/bots/${rd.id}/memory.md/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: botEntries[0].id }),
    });
    assert.equal(restored.status, 200);
    assert.match(String(restored.body.body), /RD owns reviews/);
    assert.doesNotMatch(String(restored.body.body), /prefers pnpm/);

    const created = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "desk" }),
    });
    const channelId = created.body.id as string;
    const savedRoom = await json(origin, `/channels/${channelId}/memory.md`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "# Room memory\n- ship Friday" }),
    });
    assert.equal(savedRoom.status, 200);
    assert.match(String(savedRoom.body.body), /^Updated: \d{4}-\d{2}-\d{2}T/);
    assert.match(String(savedRoom.body.body), /ship Friday/);

    const store = new GuildStore(dataDir);
    assert.match(store.readBotMemory(rd.id), /RD owns reviews/);
    assert.match(store.readChannelMemory(channelId), /ship Friday/);
    assert.match(chatTurnSystem(store, channelId, rd.id), /MEMORY\.md/);
    assert.match(chatTurnSystem(store, channelId, rd.id), /dated standing notes/);
    assert.match(chatTurnSystem(store, channelId, rd.id), /Not the live task/);
    assert.match(chatTurnSystem(store, channelId, rd.id), /latest human message is the live task/);
    assert.match(chatTurnSystem(store, channelId, rd.id), /RD owns reviews/);
    assert.match(chatTurnSystem(store, channelId, rd.id), /ship Friday/);

    const emptyTidy = await json(
      origin,
      `/channels/${channelId}/memory.md/tidy`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "" }),
      },
    );
    assert.equal(emptyTidy.status, 400);
    assert.equal(emptyTidy.body.error, "memory is empty");

    const noModel = await json(origin, `/bots/${rd.id}/memory.md/tidy`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "- keep pnpm" }),
    });
    assert.equal(noModel.status, 400);
    assert.equal(noModel.body.error, "no model connected");

    const dm = await json(origin, `/dms/${rd.id}/memory.md`);
    assert.equal(dm.status, 400);

    const dmTurn = chatTurnSystem(store, store.openDm(rd.id).id, rd.id);
    assert.match(dmTurn, /RD owns reviews/);
    assert.doesNotMatch(dmTurn, /ship Friday/);
  } finally {
    await closeServer(server);
  }
});

test("incognito whisper skips MEMORY.md inject and keeps a separate transcript", async () => {
  const dataDir = tempHome();
  const store = new GuildStore(dataDir);
  const rd = store.listBots().find((bot) => bot.handle === "rd");
  assert.ok(rd);
  store.writeBotMemory(rd.id, "# Bot memory\n- SECRET_STANDING_NOTE");
  const whisper = store.openDm(rd.id);
  const bare = store.openBareDm(rd.id);
  assert.equal(isBareDmId(bare.id), true);
  assert.equal(bareDmRoomId(rd.id), bare.id);
  assert.equal(bare.kind, "dm");
  store.appendMessage(whisper.id, "you", "regular standing chat");
  store.appendMessage(bare.id, "you", "probe soul without memory");
  assert.equal(
    store.lastMessagePreview(`dm-${rd.id}`)?.body,
    "regular standing chat",
  );
  assert.match(store.lastMessagePreview(bare.id)?.body || "", /probe soul/);
  const bareSys = chatTurnSystem(store, bare.id, rd.id);
  assert.match(bareSys, /incognito whisper/);
  assert.match(bareSys, /Only you speak here/);
  assert.doesNotMatch(bareSys, /SECRET_STANDING_NOTE/);
  assert.doesNotMatch(bareSys, /# MEMORY.md/);
  const dmSys = chatTurnSystem(store, whisper.id, rd.id);
  assert.match(dmSys, /SECRET_STANDING_NOTE/);
  store.close();

  writeModelsFile(dataDir, { default: null, providers: {} });
  const { server, origin } = await listen(dataDir);
  try {
    const posted = await json(origin, `/dms/bare-${rd.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "probe Position without MEMORY.md" }),
    });
    assert.equal(posted.status, 201);
    const listed = await json(origin, `/dms/bare-${rd.id}/messages`);
    assert.match(JSON.stringify(listed.body), /probe Position without MEMORY.md/);
    const regular = await json(origin, `/dms/${rd.id}/messages`);
    assert.doesNotMatch(
      JSON.stringify(regular.body),
      /probe Position without MEMORY.md/,
    );
    const space = await json(origin, "/workspace");
    const bots = (space.body as { bots: { id: string; lastMessage?: { body?: string } }[] }).bots;
    const bot = bots.find((row) => row.id === rd.id);
    assert.ok(bot);
    assert.doesNotMatch(
      String(bot.lastMessage?.body || ""),
      /probe Position without MEMORY.md/,
    );
    const memory = await json(origin, `/bots/${rd.id}/memory.md`);
    assert.match(String(memory.body.body), /SECRET_STANDING_NOTE/);
  } finally {
    await closeServer(server);
  }

  const after = new GuildStore(dataDir);
  after.deleteBot(rd.id);
  assert.equal(after.getRoom(bare.id), null);
  assert.equal(after.getRoom(whisper.id), null);
  after.close();
});

test("DELETE /dms/bare-id/messages wipes incognito history only", async () => {
  const dataDir = tempHome();
  const store = new GuildStore(dataDir);
  const rd = store.listBots().find((bot) => bot.handle === "rd");
  assert.ok(rd);
  store.writeBotMemory(rd.id, "# Bot memory\n- SECRET_STANDING_NOTE");
  const whisper = store.openDm(rd.id);
  const bare = store.openBareDm(rd.id);
  store.appendMessage(whisper.id, "you", "keep the regular whisper");
  store.appendMessage(bare.id, "you", "throw away this probe");
  store.writeCompact(bare.id, {
    throughId: "turn-1",
    summary: "SECRET_COMPACT",
    updatedAt: "2026-09-14T00:00:00.000Z",
    messageCount: 1,
  });
  store.appendTrajectory(bare.id, [
    {
      ts: "2026-09-14T00:00:00.000Z",
      turnId: "turn-1",
      kind: "user",
      summary: "throw away this probe",
    },
  ]);
  store.close();

  writeModelsFile(dataDir, { default: null, providers: {} });
  const { server, origin } = await listen(dataDir);
  try {
    const cleared = await json(origin, `/dms/bare-${rd.id}/messages`, {
      method: "DELETE",
    });
    assert.equal(cleared.status, 200);
    assert.equal((cleared.body as { ok?: boolean }).ok, true);

    const listed = await json(origin, `/dms/bare-${rd.id}/messages`);
    assert.deepEqual(listed.body, []);
    const regular = await json(origin, `/dms/${rd.id}/messages`);
    assert.match(JSON.stringify(regular.body), /keep the regular whisper/);
    const memory = await json(origin, `/bots/${rd.id}/memory.md`);
    assert.match(String(memory.body.body), /SECRET_STANDING_NOTE/);
  } finally {
    await closeServer(server);
  }

  const after = new GuildStore(dataDir);
  assert.ok(after.getRoom(bare.id));
  assert.equal(after.listMessages(bare.id).length, 0);
  assert.equal(after.readCompact(bare.id), null);
  assert.equal(after.listTrajectory(bare.id).length, 0);
  assert.equal(after.listMessages(whisper.id).length, 1);
  assert.match(after.readBotMemory(rd.id), /SECRET_STANDING_NOTE/);
  after.close();
});

test("DELETE /dms/id/messages wipes the regular whisper only", async () => {
  const dataDir = tempHome();
  const store = new GuildStore(dataDir);
  const rd = store.listBots().find((bot) => bot.handle === "rd");
  assert.ok(rd);
  store.writeBotMemory(rd.id, "# Bot memory\n- SECRET_STANDING_NOTE");
  const whisper = store.openDm(rd.id);
  const bare = store.openBareDm(rd.id);
  store.appendMessage(whisper.id, "you", "throw away this whisper");
  store.appendMessage(bare.id, "you", "keep the incognito probe");
  store.writeCompact(whisper.id, {
    throughId: "turn-1",
    summary: "SECRET_COMPACT",
    updatedAt: "2026-09-14T00:00:00.000Z",
    messageCount: 1,
  });
  store.appendTrajectory(whisper.id, [
    {
      ts: "2026-09-14T00:00:00.000Z",
      turnId: "turn-1",
      kind: "user",
      summary: "throw away this whisper",
    },
  ]);
  store.close();

  const { server, origin } = await listen(dataDir);
  try {
    const cleared = await json(origin, `/dms/${rd.id}/messages`, {
      method: "DELETE",
    });
    assert.equal(cleared.status, 200);
    assert.equal((cleared.body as { ok?: boolean }).ok, true);

    const regular = await json(origin, `/dms/${rd.id}/messages`);
    assert.deepEqual(regular.body, []);
    const incognito = await json(origin, `/dms/bare-${rd.id}/messages`);
    assert.match(JSON.stringify(incognito.body), /keep the incognito probe/);
    const memory = await json(origin, `/bots/${rd.id}/memory.md`);
    assert.match(String(memory.body.body), /SECRET_STANDING_NOTE/);
  } finally {
    await closeServer(server);
  }

  const after = new GuildStore(dataDir);
  assert.ok(after.getRoom(whisper.id));
  assert.equal(after.listMessages(whisper.id).length, 0);
  assert.equal(after.readCompact(whisper.id), null);
  assert.equal(after.listTrajectory(whisper.id).length, 0);
  assert.equal(after.listMessages(bare.id).length, 1);
  assert.match(after.readBotMemory(rd.id), /SECRET_STANDING_NOTE/);
  after.close();
});

test("DELETE /dms/peer-id/messages refuses a handoff inbox", async () => {
  const dataDir = tempHome();
  const store = new GuildStore(dataDir);
  const rd = store.listBots().find((bot) => bot.handle === "rd");
  const pm = store.listBots().find((bot) => bot.handle === "pm");
  assert.ok(rd);
  assert.ok(pm);
  const peer = store.openPeer(pm.id, rd.id);
  store.appendMessage(peer.id, pm.id, "keep the handoff");
  store.close();

  const { server, origin } = await listen(dataDir);
  try {
    const refused = await json(origin, `/dms/${peer.id}/messages`, {
      method: "DELETE",
    });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, "can only clear a whisper");
    const listed = await json(origin, `/dms/${peer.id}/messages`);
    assert.match(JSON.stringify(listed.body), /keep the handoff/);
  } finally {
    await closeServer(server);
  }
});

test("chat page edits Channel MEMORY.md and bot MEMORY.md", () => {
  const html = readPageBundle(CHAT_HTML);
  assert.match(html, /channel-memory-body/);
  assert.match(html, /\/memory\.md/);
  assert.match(html, /bot-memory/);
  assert.match(html, /bot-card-memory/);
  assert.match(html, /channel-memory-tidy/);
  assert.match(html, /bot-memory-tidy/);
  assert.match(html, /channel-memory-ask/);
  assert.match(html, /bot-memory-ask/);
  assert.match(html, /memory\.md\/tidy/);
  assert.match(html, /memory\.md\/log/);
  assert.match(html, /memory\.md\/restore/);
  assert.match(html, /runMemoryTidy/);
  assert.match(html, /fillMemoryLog/);
  assert.match(html, /memory\.tidySaved/);
  assert.match(html, /bot-memory-restore/);
  assert.match(html, /channel-memory-restore/);
});

test("formatTurnEvidence drops non-act tools when acts >= 8 instead of slice(-0)", () => {
  const earlyFail = {
    type: "tool" as const,
    name: "run",
    detail: "early-check",
    output: "broken\n[exit code: 1]",
    isError: true,
  };
  const sevenRuns = Array.from({ length: 7 }, (_, i) => ({
    type: "tool" as const,
    name: "run",
    detail: `act-${i}`,
    output: "ok",
  }));
  const reads = Array.from({ length: 6 }, (_, i) => ({
    type: "tool" as const,
    name: "read",
    detail: `noise-read-${i}.ts`,
    output: `${"z".repeat(1200)}`,
  }));
  const evidence = formatTurnEvidence([earlyFail, ...sevenRuns, ...reads]);
  assert.match(evidence, /early-check/);
  assert.match(evidence, /\[exit code: 1\]/);
  assert.doesNotMatch(evidence, /noise-read-/);
});

test("parseTidyMemory redacts secrets and clips to MEMORY_FILE_CAP", () => {
  const now = new Date("2026-09-07T01:26:28.717Z");
  const longBody = [
    "- sk-secretkey1234567890",
    "- Bearer tokensecretvalue999",
    "- api_key=supersecretvalue123",
    `- ${"a".repeat(MEMORY_FILE_CAP + 500)}`,
  ].join("\n");
  const parsed = parseTidyMemory(
    JSON.stringify({ plan: "clean", needs: [], dropped: [], body: longBody }),
    now,
  );
  assert.ok(parsed);
  assert.doesNotMatch(parsed.body, /sk-secretkey/);
  assert.doesNotMatch(parsed.body, /tokensecretvalue999/);
  assert.doesNotMatch(parsed.body, /supersecretvalue123/);
  assert.match(parsed.body, /\[redacted-key\]/);
  assert.match(parsed.body, /Bearer \[redacted\]/);
  assert.match(parsed.body, /api_key=\[redacted\]/);
  assert.ok(parsed.body.length <= MEMORY_FILE_CAP + 64);
});

test("redactSecrets scrubs common API keys, bearer tokens, and URL query params without short-prose false positives", () => {
  const sample = [
    "ant=sk-ant-api03-abcdefghijklmnop",
    "oai=sk-proj-1234567890abcdef",
    "ghp=ghp_123456789012345678901234567890",
    "gho=gho_123456789012345678901234567890",
    "ghu=ghu_123456789012345678901234567890",
    "ghs=ghs_123456789012345678901234567890",
    "ghr=ghr_123456789012345678901234567890",
    "pat=github_pat_11ABCDEFG0_1234567890abcdef",
    "aws=AKIAIOSFODNN7EXAMPLE",
    "slack=xoxb-1234567890-abcdef1234",
    "slack2=xoxp-9876543210-zyxwvu9876",
    "gcp=AIzaSyA12345678901234567890123456789012",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
    "https://api.example.com/v1?token=tok123&api_key=key456&page=2",
    "https://api.example.com/cb?access_token=acc789&client_secret=sec000#top",
  ].join("\n");
  const redacted = redactSecrets(sample);
  assert.doesNotMatch(redacted, /sk-ant-api03/);
  assert.doesNotMatch(redacted, /sk-proj-/);
  assert.doesNotMatch(redacted, /gh[pousr]_123456/);
  assert.doesNotMatch(redacted, /github_pat_11/);
  assert.doesNotMatch(redacted, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(redacted, /xox[bp]-/);
  assert.doesNotMatch(redacted, /AIzaSyA/);
  assert.doesNotMatch(redacted, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(redacted, /tok123|key456|acc789|sec000/);
  assert.match(redacted, /Bearer \[redacted\]/);
  assert.match(redacted, /\?token=\[redacted\]&api_key=\[redacted\]&page=2/);
  assert.match(redacted, /\?access_token=\[redacted\]&client_secret=\[redacted\]#top/);
  assert.equal(redactSecrets(redacted), redacted);

  const prose = "The token budget is 4000, task-manager is ok, Bearer auth is enabled, sk-short is not a key.";
  assert.equal(redactSecrets(prose), prose);
});

test("harvestBotMemory honors verified override and MemoryService verifies once per turn and serializes writes", async () => {
  const dataDir = tempHome();
  const store = new GuildStore(dataDir);
  const rd = store.listBots().find((bot) => bot.handle === "rd");
  assert.ok(rd);
  store.close();

  const skipped = await (() => {
    const s = new GuildStore(dataDir);
    return harvestBotMemory({
      store: s,
      botId: rd.id,
      userMessage: "Run the deploy script and verify it",
      reply: "Done",
      parts: [{ type: "tool", name: "run", detail: "deploy", output: "ok" }],
      verified: "fail",
    }).finally(() => s.close());
  })();
  assert.equal(skipped.updated, false);
  assert.equal(skipped.skipped, "fail");

  let verifyCalls = 0;
  let extractCalls = 0;
  let inFlightExtract = 0;
  let maxConcurrentExtract = 0;
  const mockLlm = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      messages?: { content?: string }[];
    };
    const prompt = payload.messages?.map((m) => m.content || "").join("\n") || "";
    if (prompt.includes("Reply JSON only:")) {
      verifyCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '{"verdict":"pass","why":"ok"}' } }],
        }),
      );
      return;
    }
    extractCalls += 1;
    inFlightExtract += 1;
    maxConcurrentExtract = Math.max(maxConcurrentExtract, inFlightExtract);
    await new Promise((r) => setTimeout(r, 40));
    inFlightExtract -= 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: `## Current\n- 2026-12-13 verified update #${extractCalls}`,
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => mockLlm.listen(0, "127.0.0.1", resolve));
  const port = (mockLlm.address() as { port: number }).port;

  writeModelsFile(dataDir, {
    default: { provider: "mock", model: "mock-model" },
    providers: {
      mock: {
        name: "Mock",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        api: "openai-completions",
        apiKey: "mock-key",
        models: [{ id: "mock-model", name: "Mock" }],
      },
    },
  });

  const app = await listenApp(dataDir, {});
  try {
    const ch = app.ctx.store.guild.createChannel("mem-lock");
    app.ctx.emit("guild/turn-complete", {
      roomId: ch.id,
      botId: rd.id,
      userText: "Please deploy the release and record the convention",
      reply: "Deployed cleanly to staging.",
      parts: [{ type: "tool", name: "run", detail: "deploy", output: "ok" }],
    });
    app.ctx.emit("guild/turn-complete", {
      roomId: ch.id,
      botId: rd.id,
      userText: "Please check another convention after deploy",
      reply: "Checked and confirmed.",
      parts: [{ type: "tool", name: "run", detail: "check", output: "ok" }],
    });
    const deadline = Date.now() + 5000;
    while (extractCalls < 4 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(verifyCalls, 2);
    assert.equal(extractCalls, 4);
    assert.match(app.ctx.store.guild.readBotMemory(rd.id), /verified update/);
    assert.match(app.ctx.store.guild.readChannelMemory(ch.id), /verified update/);
    assert.ok(maxConcurrentExtract <= 2);
  } finally {
    await closeApp(app);
    await closeServer(mockLlm);
  }
});
