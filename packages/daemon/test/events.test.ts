import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { requestApproval, resolveApproval } from "../src/approval.ts";
import { SCHEMA_VERSION } from "../src/db.ts";
import { publishRoomEvent, subscribeRoomEvents } from "../src/events.ts";
import { LiveTurnRegistry } from "../src/store/live-turns.ts";
import { GuildStore } from "../src/store.ts";
import { closeApp, listen, tempHome } from "./app.ts";

function openSse(origin: string, path: string): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  readUntil: (predicate: (raw: string) => boolean, timeoutMs?: number) => Promise<string>;
  close: () => void;
}> {
  const url = new URL(path, origin);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: "GET",
        headers: { accept: "text/event-stream" },
      },
      (res) => {
        let buffer = "";
        const waiters: Array<{
          predicate: (raw: string) => boolean;
          done: (raw: string) => void;
        }> = [];
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i]!.predicate(buffer)) {
              const [w] = waiters.splice(i, 1);
              w!.done(buffer);
            }
          }
        });
        const readUntil = (
          predicate: (raw: string) => boolean,
          timeoutMs = 3000,
        ): Promise<string> => {
          if (predicate(buffer)) return Promise.resolve(buffer);
          return new Promise((resWait, rejWait) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.done === onDone);
              if (idx >= 0) waiters.splice(idx, 1);
              rejWait(new Error(`SSE timed out waiting for event. Got:\n${buffer}`));
            }, timeoutMs);
            const onDone = (raw: string) => {
              clearTimeout(timer);
              resWait(raw);
            };
            waiters.push({ predicate, done: onDone });
          });
        };
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          readUntil,
          close: () => {
            res.destroy();
            req.destroy();
          },
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("publishRoomEvent scopes events by room and supports unsubscribe", () => {
  const seenA: string[] = [];
  const seenB: string[] = [];
  const offA = subscribeRoomEvents("room-a", (ev) => seenA.push(ev.type));
  const offB = subscribeRoomEvents("room-b", (ev) => seenB.push(ev.type));
  try {
    publishRoomEvent("room-a", "message", { id: "m1" });
    publishRoomEvent("room-b", "live", { botId: "bot-1" });
    offA();
    publishRoomEvent("room-a", "approval", { id: "ap1" });
    assert.deepEqual(seenA, ["message"]);
    assert.deepEqual(seenB, ["live"]);
  } finally {
    offA();
    offB();
  }
});

test("GET /rooms/:id/events streams ready + pushed events with SSE headers", async () => {
  const app = await listen(tempHome());
  try {
    const missing = await fetch(`${app.origin}/rooms/does-not-exist/events`);
    assert.equal(missing.status, 404);

    const sse = await openSse(app.origin, "/rooms/channel-general/events");
    try {
      assert.equal(sse.status, 200);
      assert.match(String(sse.headers["content-type"]), /text\/event-stream/);
      assert.match(String(sse.headers["cache-control"]), /no-cache/);
      assert.match(String(sse.headers.connection), /keep-alive/);

      const ready = await sse.readUntil((raw) => raw.includes("event: ready"));
      assert.match(ready, /"roomId":"channel-general"/);

      publishRoomEvent("channel-general", "message", { action: "create", id: "msg-1" });
      const withMsg = await sse.readUntil((raw) => raw.includes('"id":"msg-1"'));
      assert.match(withMsg, /event: message/);

      app.ctx.store.guild.setLiveTurn("channel-general", {
        botId: "bot-infra",
        thinking: "checking",
        steps: [{ name: "read", detail: "a.ts", running: true }],
      });
      const withLive = await sse.readUntil((raw) => raw.includes("event: live"));
      assert.match(withLive, /"botId":"bot-infra"/);
      app.ctx.store.guild.abortTurn("channel-general", "bot-infra");
    } finally {
      sse.close();
    }

    // DM alias resolution: /rooms/<botId>/events subscribes to dm-<botId>
    const bot = app.ctx.store.guild.listBots()[0]!;
    app.ctx.store.guild.openDm(bot.id);
    const dmSse = await openSse(app.origin, `/rooms/${encodeURIComponent(bot.id)}/events`);
    try {
      const dmReady = await dmSse.readUntil((raw) => raw.includes("event: ready"));
      assert.match(dmReady, new RegExp(`"roomId":"dm-${bot.id}"`));
      publishRoomEvent(`dm-${bot.id}`, "message", { action: "create", id: "dm-1" });
      const dmMsg = await dmSse.readUntil((raw) => raw.includes('"id":"dm-1"'));
      assert.match(dmMsg, /event: message/);
    } finally {
      dmSse.close();
    }
  } finally {
    await closeApp(app);
  }
});

test("interrupted live turns survive DB reopen, appear in /live/pending, and dismiss cleanly", async () => {
  const home = tempHome();
  assert.equal(SCHEMA_VERSION, "2");

  const first = new GuildStore(home);
  const bot = first.listBots()[0]!;
  first.setLiveTurn("channel-general", {
    botId: bot.id,
    thinking: "halfway done",
    steps: [{ name: "run", detail: "npm test", running: true }],
    asked: "Fix the failing test",
    startedAt: "2026-12-25T00:00:00.000Z",
    traces: [{ name: "read", text: "ok" }],
  });
  first.pushSteer("channel-general", "also check lint", bot.id);

  // Completed turn should NOT survive reopen
  const other = first.createChannel("clean-room");
  const sig = first.beginTurn(other.id, [bot.id]);
  first.setLiveTurn(other.id, {
    botId: bot.id,
    thinking: "done",
    steps: [],
  });
  first.endTurn(other.id, sig);
  first.close();

  const app = await listen(home);
  try {
    assert.equal(app.ctx.store.guild.listLiveTurns().length, 0);
    const interrupted = app.ctx.store.guild.listInterruptedLiveTurns();
    assert.equal(interrupted.length, 1);
    assert.equal(interrupted[0]!.roomId, "channel-general");
    assert.equal(interrupted[0]!.turn.botId, bot.id);
    assert.equal(interrupted[0]!.turn.interrupted, true);
    assert.equal(interrupted[0]!.turn.asked, "Fix the failing test");
    assert.deepEqual(interrupted[0]!.steers, ["also check lint"]);

    const pendingApproval = requestApproval({
      id: "ap-test-1",
      roomId: "channel-general",
      botId: bot.id,
      tool: "run",
      target: "rm -rf build",
    });

    const pendingRes = await fetch(`${app.origin}/live/pending`);
    assert.equal(pendingRes.status, 200);
    const pendingBody = (await pendingRes.json()) as {
      pending: Array<{ roomId: string; turn: { botId: string; interrupted?: boolean } }>;
      approvals: Array<{ id: string; tool: string }>;
    };
    assert.equal(pendingBody.pending.length, 1);
    assert.equal(pendingBody.pending[0]!.turn.interrupted, true);
    assert.equal(pendingBody.approvals.length, 1);
    assert.equal(pendingBody.approvals[0]!.id, "ap-test-1");
    assert.equal(resolveApproval("ap-test-1", false), true);
    assert.equal(await pendingApproval, false);

    // Dismiss removes from memory and SQLite
    const dismissRes = await fetch(
      `${app.origin}/live/channel-general/${encodeURIComponent(bot.id)}/dismiss`,
      { method: "POST" },
    );
    assert.equal(dismissRes.status, 200);
    assert.equal(app.ctx.store.guild.listInterruptedLiveTurns().length, 0);

    const dismissAgain = await fetch(
      `${app.origin}/live/channel-general/${encodeURIComponent(bot.id)}/dismiss`,
      { method: "POST" },
    );
    assert.equal(dismissAgain.status, 404);
  } finally {
    await closeApp(app);
  }

  // Reopen confirms dismissed turn is gone
  const third = new GuildStore(home);
  try {
    assert.equal(third.listInterruptedLiveTurns().length, 0);
  } finally {
    third.close();
  }
});

test("POST /live/:roomId/:botId/resume stages interrupted turn as paused with steers", async () => {
  const home = tempHome();
  const first = new GuildStore(home);
  const bot = first.listBots()[0]!;
  first.setLiveTurn("channel-general", {
    botId: bot.id,
    thinking: "paused thought",
    steps: [],
    asked: "Continue me",
  });
  first.pushSteer("channel-general", "prefer minimal diff", bot.id);
  first.close();

  const app = await listen(home);
  try {
    const res = await fetch(
      `${app.origin}/live/channel-general/${encodeURIComponent(bot.id)}/resume`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      turn: { paused?: boolean; interrupted?: boolean; thinking: string };
      steers: string[];
    };
    assert.equal(body.ok, true);
    assert.equal(body.turn.paused, true);
    assert.equal(body.turn.interrupted, false);
    assert.deepEqual(body.steers, ["prefer minimal diff"]);
    assert.equal(app.ctx.store.guild.listInterruptedLiveTurns().length, 0);
    const active = app.ctx.store.guild.getLiveBotTurn("channel-general", bot.id);
    assert.equal(active?.paused, true);
    assert.deepEqual(app.ctx.store.guild.peekSteers("channel-general", bot.id), [
      "prefer minimal diff",
    ]);
  } finally {
    await closeApp(app);
  }
});

test("LiveTurnRegistry works purely in-memory without persistence", () => {
  let idleRoom = "";
  const reg = new LiveTurnRegistry((roomId) => {
    idleRoom = roomId;
  });
  reg.setLiveTurn("r1", { botId: "b1", thinking: "t", steps: [] });
  assert.equal(reg.getLiveBotTurn("r1", "b1")?.thinking, "t");
  assert.equal(reg.listInterruptedLiveTurns().length, 0);
  reg.abortTurn("r1", "b1");
  assert.equal(idleRoom, "r1");
  assert.equal(reg.getLiveTurn("r1"), null);
});

test("legacy live_turns.payload column migrates cleanly to payload_json", () => {
  const home = tempHome();
  const initial = new GuildStore(home);
  const bot = initial.listBots()[0]!;
  initial.close();

  const db = new DatabaseSync(join(home, "guild.sqlite"));
  db.exec(`
    DROP TABLE live_turns;
    CREATE TABLE live_turns (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (room_id, bot_id)
    );
  `);
  db.prepare(
    "INSERT INTO live_turns (room_id, bot_id, payload, updated_at) VALUES (?, ?, ?, ?)",
  ).run(
    "channel-general",
    bot.id,
    JSON.stringify({ botId: bot.id, thinking: "legacy thought", steps: [] }),
    "2026-09-02T07:31:07.974Z",
  );
  db.close();

  const reopened = new GuildStore(home);
  try {
    const pending = reopened.listInterruptedLiveTurns();
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.roomId, "channel-general");
    assert.equal(pending[0]!.turn.botId, bot.id);
    assert.equal(pending[0]!.turn.thinking, "legacy thought");
  } finally {
    reopened.close();
  }
});
