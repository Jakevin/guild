import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { chatTurnForBot, chatTurnSystem } from "../src/handlers.ts";
import { writeModelsFile } from "../src/llm.ts";
import { closeServer, listen as listenApp } from "./app.ts";
import { readPageBundle } from "./public-source.ts";
import { GuildStore } from "../src/store.ts";

const CHAT_HTML = fileURLToPath(
  new URL("../src/public/chat.html", import.meta.url),
);
const MARKER = "CHANNEL_MD_UNIQUE_MARKER_9f3a";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "guild-home-"));
}

async function listen(dataDir: string, env: NodeJS.ProcessEnv = {}) {
  const app = await listenApp(dataDir, env);
  return { server: app.server, origin: app.origin };
}

async function json(
  origin: string,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${origin}${path}`, init);
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body };
}

test("channel Channel.md round-trips; DMs cannot set or return it", async () => {
  const dataDir = tempHome();
  const { server, origin } = await listen(dataDir, {});
  try {
    const created = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ops" }),
    });
    assert.equal(created.status, 201);
    const channelId = created.body.id as string;

    const missing = await json(origin, `/channels/${channelId}/channel.md`);
    assert.equal(missing.status, 200);
    assert.equal(missing.body.body, "");

    const saved = await json(origin, `/channels/${channelId}/channel.md`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: `# Ops\n${MARKER}` }),
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.body, `# Ops\n${MARKER}`);

    const loaded = await json(origin, `/channels/${channelId}/channel.md`);
    assert.equal(loaded.status, 200);
    assert.equal(loaded.body.body, `# Ops\n${MARKER}`);

    const space = await json(origin, "/workspace");
    const bots = space.body.bots as { id: string }[];
    const botId = bots[0]?.id;
    assert.ok(botId);
    const dmGet = await json(origin, `/dms/${botId}/channel.md`);
    assert.equal(dmGet.status, 400);
    const dmPut = await json(origin, `/dms/${botId}/channel.md`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: MARKER }),
    });
    assert.equal(dmPut.status, 400);
  } finally {
    await closeServer(server);
  }
});

test("channel @ turn includes that Channel.md; the same bot's DM does not", async () => {
  const dataDir = tempHome();
  writeModelsFile(dataDir, { default: null, providers: {} });
  const { server, origin } = await listen(dataDir, {});
  try {
    const created = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ops" }),
    });
    const channelId = created.body.id as string;
    await json(origin, `/channels/${channelId}/channel.md`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: MARKER }),
    });
    const store = new GuildStore(dataDir);
    const rd = store.listBots().find((bot) => bot.handle === "rd");
    const pm = store.listBots().find((bot) => bot.handle === "pm");
    assert.ok(rd && pm);
    for (const bot of [rd, pm]) {
      const added = await json(origin, `/channels/${channelId}/members`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: bot.id }),
      });
      assert.equal(added.status, 200);
    }
    const posted = await json(origin, `/channels/${channelId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@rd 請依 Channel.md 回" }),
    });
    assert.equal(posted.status, 201);
    const replies = posted.body.replies as { author: string }[];
    assert.equal(replies.length, 1);
    assert.equal(replies[0].author, rd.id);

    const channelTurn = chatTurnForBot(
      store,
      channelId,
      rd.id,
      [],
      "@rd 請依 Channel.md 回",
    );
    assert.equal(channelTurn.channelMd, MARKER);
    assert.deepEqual([...channelTurn.rosterHandles].sort(), ["pm", "rd"]);
    assert.match(chatTurnSystem(store, channelId, rd.id), new RegExp(MARKER));
    assert.match(chatTurnSystem(store, channelId, rd.id), /This quest's roster:/);
    assert.match(chatTurnSystem(store, channelId, rd.id), /@rd/);

    const dm = store.openDm(rd.id);
    const dmTurn = chatTurnForBot(store, dm.id, rd.id, [], "請依 Channel.md 回");
    assert.equal(dmTurn.channelMd, "");
    assert.equal(dmTurn.whisper, true);
    assert.deepEqual(dmTurn.rosterHandles, []);
    assert.doesNotMatch(chatTurnSystem(store, dm.id, rd.id), new RegExp(MARKER));
    assert.match(chatTurnSystem(store, dm.id, rd.id), /# Whisper/);
    assert.doesNotMatch(chatTurnSystem(store, dm.id, rd.id), /# Hall/);
    assert.doesNotMatch(chatTurnSystem(store, dm.id, rd.id), /This quest's roster:/);
  } finally {
    await closeServer(server);
  }
});

test("hall system lists live members and omits off-roster seats", async () => {
  const dataDir = tempHome();
  writeModelsFile(dataDir, { default: null, providers: {} });
  const { server, origin } = await listen(dataDir, {});
  try {
    const created = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "bot-team-project" }),
    });
    const channelId = created.body.id as string;
    const store = new GuildStore(dataDir);
    const staffed = ["pm", "marketing", "infra", "design"].map((handle) => {
      const bot = store.listBots().find((item) => item.handle === handle);
      assert.ok(bot, handle);
      return bot;
    });
    const rd = store.listBots().find((bot) => bot.handle === "rd");
    assert.ok(rd);
    for (const bot of staffed) {
      const added = await json(origin, `/channels/${channelId}/members`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: bot.id }),
      });
      assert.equal(added.status, 200);
    }
    const infra = staffed.find((bot) => bot.handle === "infra");
    assert.ok(infra);
    const turn = chatTurnForBot(store, channelId, infra.id);
    assert.deepEqual(
      [...turn.rosterHandles].sort(),
      ["design", "infra", "marketing", "pm"],
    );
    assert.ok(!turn.rosterHandles.includes("rd"));
    const system = chatTurnSystem(store, channelId, infra.id);
    assert.match(
      system,
      /This quest's roster: @pm @marketing @infra @design/,
    );
    assert.match(system, /Only these seats may be @handle'd/);
    assert.doesNotMatch(system, /@rd\b/);
  } finally {
    await closeServer(server);
  }
});

test("@handle in a channel replies only from that bot", async () => {
  const dataDir = tempHome();
  writeModelsFile(dataDir, { default: null, providers: {} });
  const { server, origin } = await listen(dataDir, {});
  try {
    const created = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ops" }),
    });
    const channelId = created.body.id as string;
    const space = (await json(origin, "/workspace")).body as {
      bots: { id: string; handle: string }[];
    };
    const rd = space.bots.find((bot) => bot.handle === "rd");
    const pm = space.bots.find((bot) => bot.handle === "pm");
    assert.ok(rd && pm);
    for (const bot of [rd, pm]) {
      const added = await json(origin, `/channels/${channelId}/members`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: bot.id }),
      });
      assert.equal(added.status, 200);
    }

    const silent = await json(origin, `/channels/${channelId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "沒有人被叫" }),
    });
    assert.equal(silent.status, 201);
    const silentReplies = silent.body.replies as unknown[];
    assert.equal(silentReplies.length, 0);

    const mentioned = await json(origin, `/channels/${channelId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@rd 請回這句" }),
    });
    assert.equal(mentioned.status, 201);
    const replies = mentioned.body.replies as { author: string; body: string }[];
    assert.equal(replies.length, 1);
    assert.equal(replies[0].author, rd.id);
    assert.match(replies[0].body, /收到/);
  } finally {
    await closeServer(server);
  }
});

test("chat page has a Channel.md editor for channels", () => {
  const html = readPageBundle(CHAT_HTML);
  assert.doesNotMatch(html, /channel-md-btn/);
  assert.match(html, /id="head-av"/);
  assert.match(html, /id="head-id"/);
  assert.match(html, /id="nav-toggle"/);
  assert.match(html, /openChannelMd/);
  assert.match(html, /Channel\.md/);
  assert.match(html, /\/channel\.md/);
  assert.match(html, /id="channel-md-name"/);
});

test("POST /channels keeps CJK and mixed names instead of slugifying them away", async () => {
  const { server, origin } = await listen(tempHome(), {});
  try {
    const zh = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "  產品  " }),
    });
    assert.equal(zh.status, 201);
    assert.equal(zh.body.name, "產品");
    assert.match(String(zh.body.id), /^channel-/);
    assert.notEqual(zh.body.id, "channel-item");
    assert.notEqual(zh.body.id, "channel-general");

    const mixed = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Honda 雨刷" }),
    });
    assert.equal(mixed.status, 201);
    assert.equal(mixed.body.name, "Honda 雨刷");
    assert.equal(mixed.body.id, "channel-honda");

    const again = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "產品" }),
    });
    assert.equal(again.status, 409);

    const en = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "emergency" }),
    });
    assert.equal(en.status, 201);
    assert.equal(en.body.name, "emergency");
    assert.equal(en.body.id, "channel-emergency");
  } finally {
    await closeServer(server);
  }
});

test("PATCH /channels/:id renames a channel and leaves the id", async () => {
  const { server, origin } = await listen(tempHome());
  try {
    const created = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ops" }),
    });
    assert.equal(created.status, 201);
    const channelId = created.body.id as string;
    assert.equal(created.body.name, "ops");

    const renamed = await json(origin, `/channels/${channelId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Honda 雨刷" }),
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.id, channelId);
    assert.equal(renamed.body.name, "Honda 雨刷");

    const space = await json(origin, "/workspace");
    const channels = space.body.channels as { id: string; name: string }[];
    const found = channels.find((ch) => ch.id === channelId);
    assert.ok(found);
    assert.equal(found.name, "Honda 雨刷");

    const same = await json(origin, `/channels/${channelId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "  Honda 雨刷  " }),
    });
    assert.equal(same.status, 200);
    assert.equal(same.body.name, "Honda 雨刷");

    const empty = await json(origin, `/channels/${channelId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "   " }),
    });
    assert.equal(empty.status, 400);

    const keep = await json(origin, "/channels/channel-general", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "lobby" }),
    });
    assert.equal(keep.status, 400);

    const steal = await json(origin, `/channels/${channelId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "general" }),
    });
    assert.equal(steal.status, 400);

    const other = await json(origin, "/channels", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "notes" }),
    });
    assert.equal(other.status, 201);
    const clash = await json(origin, `/channels/${other.body.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Honda 雨刷" }),
    });
    assert.equal(clash.status, 409);
  } finally {
    await closeServer(server);
  }
});
