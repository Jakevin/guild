import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeModelsFile } from "../src/llm.ts";
import { closeServer, listen as listenApp } from "./app.ts";
import { getLiveTurn, listRoomTrajectory } from "../src/handlers.ts";
import { GuildStore } from "../src/store.ts";
import {
  liveTrajectoryEvents,
  promoteSpawnEvent,
  synthesizeTrajectory,
  turnTrajectoryEvents,
  userTrajectoryEvent,
} from "../src/trajectory.ts";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "guild-traj-"));
}

test("turnTrajectoryEvents records system, tool, and assistant", () => {
  const events = turnTrajectoryEvents({
    turnId: "t1",
    botId: "bot-rd",
    system: "You are RD.",
    model: { provider: "xai-oauth", model: "grok-4.6" },
    thinking: "need to list files",
    traces: [
      {
        name: "run",
        args: { command: "ls" },
        text: "chat.html\n",
        isError: false,
      },
    ],
    text: "看到 chat.html 了。",
    source: "llm",
  });
  const kinds = events.map((e) => e.kind);
  assert.deepEqual(kinds, ["model", "system", "thinking", "tool", "assistant"]);
  assert.match(JSON.stringify(events[3].payload), /ls/);
});

test("turnTrajectoryEvents records spawn as its own kind", () => {
  const events = turnTrajectoryEvents({
    turnId: "t-spawn",
    botId: "bot-pm",
    traces: [
      {
        name: "spawn",
        args: {
          name: "explorer",
          description: "find README gaps",
          prompt: "List every README that omits /slug",
        },
        text: "# explorer\nagent: Explorer\n\nREADME.md is missing /slug.",
        isError: false,
      },
    ],
    text: "explorer 看過了。",
  });
  const spawn = events.find((event) => event.kind === "spawn");
  assert.ok(spawn);
  assert.match(String(spawn?.summary), /explorer/);
  assert.doesNotMatch(String(spawn?.summary), /^spawn spawn$/);
  assert.ok(!events.some((event) => event.kind === "tool"));
});

test("turnTrajectoryEvents records read_spawn as spawn kind", () => {
  const events = turnTrajectoryEvents({
    turnId: "t-read-spawn",
    botId: "bot-pm",
    traces: [
      {
        name: "read_spawn",
        args: { agent_id: "ee7b0bbf-edd5-42ae-b8a7-aff83809acf3", block: true },
        text: "unknown agent_id",
        isError: true,
      },
    ],
    text: "waiting",
  });
  const row = events.find((event) => event.kind === "spawn");
  assert.ok(row);
  assert.match(String(row?.summary), /^read ee7b0bbf/);
  assert.equal(row?.isError, true);
});

test("promoteSpawnEvent lifts old TOOL spawn spawn rows", () => {
  const promoted = promoteSpawnEvent({
    seq: 1,
    ts: new Date().toISOString(),
    turnId: "old",
    botId: "bot-pm",
    kind: "tool",
    summary: "spawn spawn",
    payload: {
      name: "spawn",
      args: { name: "explorer", prompt: "Find README gaps" },
    },
    result: "# explorer\nagent: Explorer",
  });
  assert.equal(promoted.kind, "spawn");
  assert.match(promoted.summary, /explorer/);
  assert.match(promoted.summary, /README/);
  assert.doesNotMatch(promoted.summary, /^spawn spawn$/);
});

test("listRoomTrajectory presents legacy spawn tool rows as spawn", () => {
  const store = new GuildStore(tempHome());
  try {
    store.appendTrajectory("channel-general", [
      {
        ts: new Date().toISOString(),
        turnId: "legacy-spawn",
        botId: "bot-rd",
        kind: "tool",
        summary: "spawn spawn",
        payload: {
          name: "spawn",
          args: { name: "reviewer", prompt: "Critique the i18n diff" },
        },
      },
    ]);
    const listed = listRoomTrajectory(store, "channel-general");
    const spawn = listed.events.find((event) => event.kind === "spawn");
    assert.ok(spawn);
    assert.match(String(spawn?.summary), /reviewer/);
    assert.doesNotMatch(String(spawn?.summary), /^spawn spawn$/);
  } finally {
    store.close();
  }
});

test("empty live turn does not invent a Think event", () => {
  const store = new GuildStore(tempHome());
  try {
    store.setLiveTurn("channel-general", {
      botId: "bot-infra",
      thinking: "",
      startedAt: new Date().toISOString(),
      steps: [],
    });
    const listed = listRoomTrajectory(store, "channel-general");
    assert.equal(listed.live, true);
    assert.equal(
      listed.events.some((event) => event.live && event.kind === "thinking"),
      false,
    );
  } finally {
    store.close();
  }
});

test("liveTrajectoryEvents skips assistant and marks live", () => {
  const events = liveTrajectoryEvents({
    botId: "bot-pm",
    thinking: "read files",
    traces: [
      {
        name: "read",
        args: { path: "README.md" },
        text: "# hi",
        running: true,
      },
    ],
    startedAt: "2026-08-28T00:00:00.000Z",
  });
  assert.ok(events.every((event) => event.live && event.kind !== "assistant"));
  assert.ok(events.some((event) => event.kind === "thinking"));
  const tool = events.find((event) => event.kind === "tool");
  assert.ok(tool);
  assert.match(String(tool?.summary), /README/);
});

test("listRoomTrajectory appends live traces and GET live omits them", () => {
  const store = new GuildStore(tempHome());
  try {
    store.setLiveTurn("channel-general", {
      botId: "bot-pm",
      thinking: "plan the work",
      startedAt: "2026-08-28T00:00:00.000Z",
      messageId: "11111111-2222-3333-4444-555555555555",
      steps: [
        { name: "think", detail: "plan the work" },
        { name: "read", detail: "README.md", running: true },
      ],
      traces: [
        {
          name: "read",
          args: { path: "README.md" },
          text: "# Guild",
          isError: false,
          running: true,
        },
      ],
    });
    const listed = listRoomTrajectory(store, "channel-general");
    assert.equal(listed.live, true);
    assert.ok(
      listed.events.some(
        (event) =>
          event.kind === "tool" && event.live && /README/.test(String(event.summary)),
      ),
    );
    const live = getLiveTurn(store, "channel-general") as {
      thinking: string;
      messageId?: string;
      traces?: unknown;
      bots: { traces?: unknown; messageId?: string }[];
      traj: { kind: string; live?: boolean; summary: string }[];
    };
    assert.equal(live.thinking, "plan the work");
    assert.equal(live.messageId, "11111111-2222-3333-4444-555555555555");
    assert.equal(live.bots[0]?.messageId, "11111111-2222-3333-4444-555555555555");
    assert.equal(live.traces, undefined);
    assert.equal(live.bots[0]?.traces, undefined);
    assert.ok(live.traj.some((event) => event.kind === "tool" && event.live));
    assert.match(live.traj.find((event) => event.kind === "tool")?.summary || "", /README/);
  } finally {
    store.close();
  }
});

test("listRoomTrajectory drops live events after the assistant is logged", () => {
  const store = new GuildStore(tempHome());
  try {
    store.appendTrajectory("channel-general", [
      {
        ts: "2026-08-28T00:00:10.000Z",
        turnId: "m1",
        botId: "bot-pm",
        kind: "assistant",
        summary: "done",
        result: "done",
      },
    ]);
    store.setLiveTurn("channel-general", {
      botId: "bot-pm",
      thinking: "stale",
      startedAt: "2026-08-28T00:00:00.000Z",
      steps: [],
      traces: [
        { name: "read", args: { path: "old.ts" }, text: "x", isError: false },
      ],
    });
    const listed = listRoomTrajectory(store, "channel-general");
    assert.equal(listed.live, false);
    assert.ok(!listed.events.some((event) => event.live));
  } finally {
    store.close();
  }
});

test("synthesizeTrajectory rebuilds a log from stored parts", () => {
  const events = synthesizeTrajectory([
    {
      id: "u1",
      roomId: "r",
      author: "you",
      body: "list files",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "a1",
      roomId: "r",
      author: "bot-rd",
      body: "ok",
      parts: [
        { type: "tool", name: "run", detail: "ls", output: "a.txt", isError: false },
        { type: "text", text: "ok" },
      ],
      createdAt: "2026-01-01T00:00:01.000Z",
    },
  ]);
  assert.equal(events[0].kind, "user");
  assert.equal(events[1].kind, "tool");
  assert.equal(events[1].botId, "bot-rd");
  assert.equal(events[2].kind, "assistant");
  assert.equal(events[2].botId, "bot-rd");
});

test("POST then GET trajectory includes the user event and a log file", async () => {
  const dataDir = tempHome();
  writeModelsFile(dataDir, { default: null, providers: {} });
  const { server, origin } = await listenApp(dataDir);
  try {
    const bots = (await fetch(`${origin}/workspace`).then((r) => r.json())) as {
      bots: { id: string; handle: string }[];
    };
    const rd = bots.bots.find((b) => b.handle === "rd");
    assert.ok(rd);
    const posted = await fetch(`${origin}/dms/${rd.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "ping trajectory" }),
    });
    assert.equal(posted.status, 201);
    const traj = await fetch(`${origin}/dms/${rd.id}/trajectory`).then((r) =>
      r.json(),
    );
    assert.equal(traj.source, "log");
    assert.ok(Array.isArray(traj.events));
    assert.ok(traj.events.some((e: { kind: string }) => e.kind === "user"));
    assert.ok(traj.events.some((e: { kind: string }) => e.kind === "assistant"));
    assert.ok(traj.events.some((e: { kind: string }) => e.kind === "system"));
  } finally {
    await closeServer(server);
  }
});

test("trajectory events redact secrets across user, turn, and synthesized records", () => {
  const secretKey = "sk-ant-api03-secretvalue123456";
  const ghToken = "ghp_123456789012345678901234567890";
  const url = "https://example.com/hook?access_token=abc999xyz&ok=1";

  const user = userTrajectoryEvent("u1", `curl "${url}" with ${secretKey}`);
  assert.doesNotMatch(JSON.stringify(user), /abc999xyz|sk-ant-api03/);
  assert.match(user.summary, /access_token=\[redacted\]&ok=1/);
  assert.match(user.summary, /\[redacted-key\]/);

  const turn = turnTrajectoryEvents({
    turnId: "t1",
    botId: "bot-rd",
    system: `env has ${ghToken}`,
    thinking: `saw ${secretKey}`,
    traces: [
      {
        name: "run",
        args: { command: `curl "${url}"` },
        text: `Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef`,
        isError: false,
      },
    ],
    text: `done with ${ghToken}`,
  });
  const dump = JSON.stringify(turn);
  assert.doesNotMatch(dump, /sk-ant-api03|ghp_123456|abc999xyz|eyJhbGciOiJIUzI1NiJ9/);
  assert.match(dump, /Bearer \[redacted\]/);

  const derived = synthesizeTrajectory([
    {
      id: "u1",
      roomId: "r1",
      author: "you",
      body: `key ${secretKey}`,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "a1",
      roomId: "r1",
      author: "bot-rd",
      body: `url ${url}`,
      parts: [
        { type: "tool", name: "run", detail: url, output: ghToken, isError: false },
      ],
      createdAt: "2026-01-01T00:00:01.000Z",
    },
  ]);
  const derivedDump = JSON.stringify(derived);
  assert.doesNotMatch(derivedDump, /sk-ant-api03|ghp_123456|abc999xyz/);
});
