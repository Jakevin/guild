import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { startAcpServer } from "../src/acp.ts";
import { GuildStore } from "../src/store.ts";

function collectJsonLines(stream: PassThrough) {
  const messages: Record<string, unknown>[] = [];
  let buf = "";
  stream.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) messages.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  async function waitFor(predicate: (msg: Record<string, unknown>) => boolean, label: string) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const hit = messages.find(predicate);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timed out waiting for ${label}; got=${JSON.stringify(messages)}`);
  }
  return { messages, waitFor };
}

test("ACP server: initialize, session/new, session/prompt, session/load, session/fork", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-acp-"));
  const store = new GuildStore(dir);
  const input = new PassThrough();
  const output = new PassThrough();
  const sink = collectJsonLines(output);

  const server = startAcpServer({
    store,
    input,
    output,
    runTurn: async ({ prompt, onProgress }) => {
      onProgress({
        thinking: "checking files",
        traces: [
          {
            name: "read",
            args: { path: "README.md" },
            text: "",
            isError: false,
            running: true,
          },
        ],
      });
      onProgress({
        thinking: "checking files",
        traces: [
          {
            name: "read",
            args: { path: "README.md" },
            text: "# Guild",
            isError: false,
            running: false,
          },
        ],
        draft: `Echo: ${prompt}`,
      });
      return { body: `Echo: ${prompt}` };
    },
  });

  try {
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
    const init = await sink.waitFor((m) => m.id === 1, "initialize");
    assert.equal((init.result as Record<string, unknown>).protocolVersion, 1);

    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: dir } })}\n`,
    );
    const created = await sink.waitFor((m) => m.id === 2, "session/new");
    const sessionId = String((created.result as Record<string, unknown>).sessionId);
    assert.ok(store.getRoom(sessionId));

    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text: "hello acp" }] },
      })}\n`,
    );
    const prompted = await sink.waitFor((m) => m.id === 3, "session/prompt");
    assert.equal((prompted.result as Record<string, unknown>).stopReason, "end_turn");

    const updates = sink.messages
      .filter((m) => m.method === "session/update")
      .map((m) => (m.params as Record<string, unknown>).update as Record<string, unknown>);
    assert.ok(updates.some((u) => u.sessionUpdate === "agent_thought_chunk"));
    assert.ok(updates.some((u) => u.sessionUpdate === "tool_call"));
    assert.ok(updates.some((u) => u.sessionUpdate === "tool_call_update"));
    assert.ok(updates.some((u) => u.sessionUpdate === "agent_message_chunk"));

    // Fork from existing session
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "session/fork",
        params: { sessionId },
      })}\n`,
    );
    const forked = await sink.waitFor((m) => m.id === 4, "session/fork");
    const forkedId = String((forked.result as Record<string, unknown>).sessionId);
    assert.notEqual(forkedId, sessionId);
    assert.equal(store.listMessages(forkedId).length, 2);

    // Load replays prior messages
    const beforeLoad = sink.messages.length;
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "session/load",
        params: { sessionId: forkedId },
      })}\n`,
    );
    await sink.waitFor((m) => m.id === 5, "session/load");
    const replayed = sink.messages.slice(beforeLoad).filter((m) => m.method === "session/update");
    assert.equal(replayed.length, 2);

    // Unknown method + parse error
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 6, method: "nope/method" })}\n`);
    const unknown = await sink.waitFor((m) => m.id === 6, "unknown method");
    assert.equal((unknown.error as Record<string, unknown>).code, -32601);

    input.write("{bad json\n");
    const parseErr = await sink.waitFor(
      (m) => (m.error as Record<string, unknown> | undefined)?.code === -32700,
      "parse error",
    );
    assert.ok(parseErr);
  } finally {
    server.close();
    await server.closed;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ACP server: session/cancel aborts an active turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-acp-cancel-"));
  const store = new GuildStore(dir);
  const input = new PassThrough();
  const output = new PassThrough();
  const sink = collectJsonLines(output);
  let aborted = false;

  const server = startAcpServer({
    store,
    input,
    output,
    runTurn: async ({ signal }) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        });
      });
      return { body: "should not emit" };
    },
  });

  try {
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new" })}\n`);
    const created = await sink.waitFor((m) => m.id === 1, "session/new");
    const sessionId = String((created.result as Record<string, unknown>).sessionId);

    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text: "wait forever" }] },
      })}\n`,
    );
    await new Promise((r) => setTimeout(r, 20));
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId },
      })}\n`,
    );
    const done = await sink.waitFor((m) => m.id === 2, "cancelled prompt");
    assert.equal(aborted, true);
    assert.equal((done.result as Record<string, unknown>).stopReason, "cancelled");
  } finally {
    server.close();
    await server.closed;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
