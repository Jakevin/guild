import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  A2A_AGENT_CARD_PATH,
  A2A_SEND_MESSAGE_PATH,
  handleA2aRoute,
  type A2aRouteOptions,
} from "../src/a2a.ts";
import { StoreError } from "../src/errors.ts";
import { json, pathname } from "../src/routes/http.ts";
import { GuildStore } from "../src/store.ts";

async function withServer(
  store: GuildStore,
  env: NodeJS.ProcessEnv,
  options: A2aRouteOptions,
  fn: (baseUrl: string) => Promise<void>,
) {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const handled = await handleA2aRoute(
        {
          req,
          res,
          method: req.method ?? "GET",
          path: pathname(req),
          store,
          env,
          extras: {},
        },
        options,
      );
      if (!handled) json(res, 404, { error: "not_handled" });
    } catch (error) {
      if (error instanceof StoreError) {
        json(res, error.status, { error: error.message });
        return;
      }
      json(res, 500, { error: String(error) });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("A2A routes return false when GUILD_A2A_ENABLED is not 1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-a2a-off-"));
  const store = new GuildStore(dir);
  try {
    await withServer(store, {}, {}, async (baseUrl) => {
      const card = await fetch(`${baseUrl}${A2A_AGENT_CARD_PATH}`);
      assert.equal(card.status, 404);
      const send = await fetch(`${baseUrl}${A2A_SEND_MESSAGE_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: { parts: [{ text: "hi" }] } }),
      });
      assert.equal(send.status, 404);
    });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A2A agent card and SendMessage work when GUILD_A2A_ENABLED=1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-a2a-on-"));
  const store = new GuildStore(dir);
  try {
    await withServer(
      store,
      { GUILD_A2A_ENABLED: "1" },
      {
        onMessage: async ({ text, contextId }) => ({
          text: `handled:${text}:${contextId}`,
        }),
      },
      async (baseUrl) => {
        const cardRes = await fetch(`${baseUrl}${A2A_AGENT_CARD_PATH}`);
        assert.equal(cardRes.status, 200);
        const card = (await cardRes.json()) as {
          name: string;
          supportedInterfaces: Array<{ url: string; protocolVersion: string }>;
          defaultInputModes: string[];
          defaultOutputModes: string[];
          skills: Array<{ id: string; name: string }>;
        };
        assert.equal(card.name, "Guild");
        assert.equal(card.supportedInterfaces[0].protocolVersion, "1.0");
        assert.deepEqual(card.defaultInputModes, ["text/plain"]);
        assert.deepEqual(card.defaultOutputModes, ["text/plain"]);
        assert.ok(card.skills.length >= 1);

        // Validation error on empty parts
        const badRes = await fetch(`${baseUrl}${A2A_SEND_MESSAGE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: { parts: [] } }),
        });
        assert.equal(badRes.status, 400);

        const sendRes = await fetch(`${baseUrl}${A2A_SEND_MESSAGE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message: {
              contextId: "ext-task-1",
              role: "ROLE_USER",
              parts: [{ text: "hello" }, { text: "world" }],
            },
          }),
        });
        assert.equal(sendRes.status, 200);
        const payload = (await sendRes.json()) as {
          task: {
            id: string;
            contextId: string;
            status: { state: string };
            artifacts: Array<{ parts: Array<{ text: string }> }>;
          };
        };
        assert.ok(payload.task.id);
        assert.equal(payload.task.status.state, "TASK_STATE_COMPLETED");
        assert.equal(
          payload.task.artifacts[0].parts[0].text,
          `handled:hello\nworld:${payload.task.contextId}`,
        );
        assert.equal(store.listMessages(payload.task.contextId).length, 2);
      },
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
