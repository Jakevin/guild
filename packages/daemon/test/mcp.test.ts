import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  MCP_PROTOCOL_VERSION,
  callMcpTool,
  callName,
  closeMcpSessions,
  formatMcpToolResult,
  hostMcpEnabled,
  listActiveMcp,
  listGuildMcp,
  listHostMcp,
  listMcpToolRefs,
  mcpPath,
  publicMcpServer,
  removeGuildMcp,
  upsertGuildMcp,
} from "../src/mcp.ts";
import { writeModelsFile } from "../src/llm.ts";
import { spawnSubagent } from "../src/subagent.ts";
import { executeTool } from "../src/tools.ts";
import { closeServer, listen as listenApp } from "./app.ts";

const ECHO = fileURLToPath(new URL("./fixtures/echo-mcp.mjs", import.meta.url));

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "guild-mcp-"));
}

test("MCP lives in mcp.json not the skills library", () => {
  const dir = tempDir();
  const saved = upsertGuildMcp(dir, "echo", {
    command: process.execPath,
    args: [ECHO],
  });
  assert.equal(saved.source, "user");
  assert.equal(saved.name, "echo");
  assert.equal(listGuildMcp(dir).length, 1);
  const skillsDir = join(dir, "library", "skills");
  assert.equal(listGuildMcp(dir)[0].id.startsWith("guild:"), true);
  assert.doesNotMatch(saved.id, /skills/);
  void skillsDir;
});

test("stdio MCP lists tools and echoes", async () => {
  const dir = tempDir();
  upsertGuildMcp(dir, "echo", {
    command: process.execPath,
    args: [ECHO],
  });
  const refs = await listMcpToolRefs(dir, tempDir());
  assert.equal(refs.length, 1);
  assert.equal(refs[0].callName, callName("echo", "echo"));
  const result = await callMcpTool(dir, refs[0].callName, { text: "hello-mcp" }, refs);
  assert.equal(result.isError, false);
  assert.match(result.text, /hello-mcp/);
  const viaTools = await executeTool(
    refs[0].callName,
    { text: "via-tool" },
    { sandbox: "full_access", dataDir: dir, mcpTools: refs },
  );
  assert.equal(viaTools.isError, false);
  assert.match(viaTools.text, /via-tool/);
  removeGuildMcp(dir, "echo");
  assert.equal(listGuildMcp(dir).length, 0);
  closeMcpSessions();
});

test("mcp.json is written 0600", () => {
  const dir = tempDir();
  upsertGuildMcp(dir, "echo", {
    command: process.execPath,
    args: [ECHO],
    env: { API_KEY: "file-mode-secret" },
  });
  assert.equal(statSync(mcpPath(dir)).mode & 0o777, 0o600);
});

test("publicMcpServer redacts env values but keeps the keys", () => {
  const dir = tempDir();
  upsertGuildMcp(dir, "echo", {
    command: process.execPath,
    args: [ECHO],
    env: { API_KEY: "super-secret-token" },
  });
  // The spawn path still needs the real value.
  const stored = listGuildMcp(dir);
  assert.equal(stored[0].launch.env?.API_KEY, "super-secret-token");
  assert.equal(
    listActiveMcp(dir, tempDir())[0].launch.env?.API_KEY,
    "super-secret-token",
  );

  const shown = stored.map(publicMcpServer);
  const wire = JSON.stringify(shown);
  assert.ok(!wire.includes("super-secret-token"), wire);
  assert.equal(shown[0].launch.env?.API_KEY, "***");
  assert.equal(shown[0].name, "echo");
  assert.equal(shown[0].launch.command, process.execPath);
  // Redaction is a copy: the stored row is untouched.
  assert.equal(listGuildMcp(dir)[0].launch.env?.API_KEY, "super-secret-token");

  // No env -> no env key on the wire.
  const bare = upsertGuildMcp(dir, "plain", { command: "node", args: [] });
  assert.equal(bare.launch.env, undefined);
  assert.equal(publicMcpServer(bare).launch.env, undefined);
});

test("GET/POST /mcp/servers never echo env values", async () => {
  const dataDir = tempDir();
  const { server, origin } = await listenApp(dataDir, {});
  try {
    const created = await fetch(`${origin}/mcp/servers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "echo",
        command: process.execPath,
        args: [ECHO],
        env: { API_KEY: "super-secret-token" },
      }),
    }).then(async (res) => ({ status: res.status, body: await res.text() }));
    assert.equal(created.status, 201);
    assert.ok(!created.body.includes("super-secret-token"), created.body);
    assert.match(created.body, /\*\*\*/);

    const listed = await fetch(`${origin}/mcp/servers`).then(
      async (res) => await res.text(),
    );
    assert.ok(!listed.includes("super-secret-token"), listed);
    const parsed = JSON.parse(listed) as {
      name: string;
      launch: { env?: Record<string, string> };
    }[];
    assert.equal(parsed[0].launch.env?.API_KEY, "***");

    const host = await fetch(`${origin}/mcp/host`).then(async (res) =>
      await res.text(),
    );
    assert.ok(!host.includes("super-secret-token"), host);
    // The file on disk still carries the real key for spawn.
    assert.match(readFileSync(mcpPath(dataDir), "utf8"), /super-secret-token/);
    assert.equal(statSync(mcpPath(dataDir)).mode & 0o777, 0o600);
  } finally {
    await closeServer(server);
  }
});

test("host Codex TOML mcp_servers can be imported", () => {
  const home = tempDir();
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(
    join(home, ".codex", "config.toml"),
    `[mcp_servers.docs]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
`,
  );
  const host = listHostMcp(home);
  const docs = host.find((item) => item.name === "docs" && item.host === "Codex");
  assert.ok(docs);
  const dir = tempDir();
  const imported = upsertGuildMcp(dir, docs.name, docs.launch);
  assert.equal(imported.name, "docs");
  assert.equal(imported.launch.command, "npx");
  assert.ok(imported.launch.args.includes("@upstash/context7-mcp"));
});

test("docs say host MCP is live without importing", () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const zh = readFileSync(join(root, "README.zh.md"), "utf8");
  const ja = readFileSync(join(root, "README.ja.md"), "utf8");
  const security = readFileSync(join(root, "SECURITY.md"), "utf8");
  assert.match(readme, /No import step/);
  assert.doesNotMatch(readme, /until you import/);
  assert.match(zh, /免匯入、直接 spawn/);
  assert.doesNotMatch(zh, /匯入 Guild 之後/);
  assert.match(ja, /import なしで spawn/);
  assert.doesNotMatch(ja, /Guild に import してから/);
  assert.match(security, /Host MCP is live without importing/);
  assert.match(security, /No import \/ consent prompt/);
});

test("host stdio MCP is used in chat without importing", async () => {
  const home = tempDir();
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(
    join(home, ".codex", "config.toml"),
    `[mcp_servers.echo]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(ECHO)}]
`,
  );
  const dir = tempDir();
  assert.equal(listGuildMcp(dir).length, 0);
  const active = listActiveMcp(dir, home);
  const echo = active.find((item) => item.name === "echo" && item.source === "host");
  assert.ok(echo);
  assert.equal(echo.enabled, true);
  const refs = await listMcpToolRefs(dir, home);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].callName, callName("echo", "echo"));
  const result = await callMcpTool(
    dir,
    refs[0].callName,
    { text: "host-direct" },
    refs,
    home,
  );
  assert.equal(result.isError, false);
  assert.match(result.text, /host-direct/);
  closeMcpSessions();
});

test("GUILD_ALLOW_HOST_MCP=0 disables auto-loading host MCP while keeping discovery and mcp.json", async () => {
  assert.equal(hostMcpEnabled({}), true);
  assert.equal(hostMcpEnabled({ GUILD_ALLOW_HOST_MCP: "1" }), true);
  assert.equal(hostMcpEnabled({ GUILD_ALLOW_HOST_MCP: "0" }), false);
  assert.equal(hostMcpEnabled({ GUILD_ALLOW_HOST_MCP: "false" }), false);
  assert.equal(hostMcpEnabled({ GUILD_ALLOW_HOST_MCP: "no" }), false);
  assert.equal(hostMcpEnabled({ GUILD_ALLOW_HOST_MCP: "off" }), false);

  const home = tempDir();
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(
    join(home, ".codex", "config.toml"),
    `[mcp_servers.host_echo]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(ECHO)}]
`,
  );
  const dir = tempDir();
  upsertGuildMcp(dir, "guild_echo", {
    command: process.execPath,
    args: [ECHO],
  });
  const env = { GUILD_ALLOW_HOST_MCP: "0" };

  assert.ok(listHostMcp(home).some((item) => item.name === "host_echo"));
  const active = listActiveMcp(dir, home, env);
  assert.deepEqual(active.map((item) => item.name), ["guild_echo"]);
  const refs = await listMcpToolRefs(dir, home, env);
  assert.deepEqual(refs.map((item) => item.server), ["guild_echo"]);
  const denied = await callMcpTool(
    dir,
    callName("host_echo", "echo"),
    { text: "nope" },
    [],
    home,
    env,
  );
  assert.equal(denied.isError, true);
  assert.match(denied.text, /not connected/);
  closeMcpSessions();
});

const SLOW_MCP = `import { writeFileSync } from "node:fs";
const pidFile = process.env.MCP_PID_FILE;
if (pidFile) writeFileSync(pidFile, String(process.pid));
const delay = Number(process.env.MCP_INIT_DELAY_MS || "0");
let buf = Buffer.alloc(0);
function send(obj) {
  const json = JSON.stringify(obj);
  const payload = Buffer.from(json, "utf8");
  process.stdout.write("Content-Length: " + payload.length + "\\r\\n\\r\\n");
  process.stdout.write(payload);
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const idx = buf.indexOf("\\r\\n\\r\\n");
    if (idx < 0) break;
    const header = buf.subarray(0, idx).toString("utf8");
    const match = header.match(/Content-Length:\\s*(\\d+)/i);
    if (!match) {
      buf = buf.subarray(idx + 4);
      continue;
    }
    const length = Number(match[1]);
    const start = idx + 4;
    if (buf.length < start + length) break;
    const msg = JSON.parse(buf.subarray(start, start + length).toString("utf8"));
    buf = buf.subarray(start + length);
    const reply = () => {
      if (msg.method === "initialize") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "slow", version: "0" },
          },
        });
        return;
      }
      if (msg.method === "tools/list") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object", properties: {} } }],
          },
        });
        return;
      }
      if (typeof msg.id === "number") send({ jsonrpc: "2.0", id: msg.id, result: {} });
    };
    if (msg.method === "initialize" && delay > 0) setTimeout(reply, delay);
    else reply();
  }
});
`;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(pred: () => boolean, ms = 4000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (pred()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return pred();
}

test("removing an MCP server during handshake closes that child", async () => {
  const dir = tempDir();
  const script = join(dir, "slow-mcp.mjs");
  const pid1 = join(dir, "pid1");
  const pid2 = join(dir, "pid2");
  writeFileSync(script, SLOW_MCP);
  upsertGuildMcp(dir, "slow", {
    command: process.execPath,
    args: [script],
    env: { MCP_PID_FILE: pid1, MCP_INIT_DELAY_MS: "1200" },
  });
  const first = listMcpToolRefs(dir, tempDir());
  try {
    assert.equal(await waitFor(() => existsSync(pid1)), true);
    const oldPid = Number(readFileSync(pid1, "utf8"));
    removeGuildMcp(dir, "slow");
    assert.equal(await waitFor(() => !pidAlive(oldPid)), true);
    assert.deepEqual(await first, []);

    upsertGuildMcp(dir, "slow", {
      command: process.execPath,
      args: [script],
      env: { MCP_PID_FILE: pid2, MCP_INIT_DELAY_MS: "0" },
    });
    const refs = await listMcpToolRefs(dir, tempDir());
    assert.equal(refs.length, 1);
    const newPid = Number(readFileSync(pid2, "utf8"));
    assert.notEqual(newPid, oldPid);
    assert.equal(pidAlive(oldPid), false);
    assert.equal(pidAlive(newPid), true);
  } finally {
    closeMcpSessions();
    for (const file of [pid1, pid2]) {
      if (!existsSync(file)) continue;
      const pid = Number(readFileSync(file, "utf8"));
      if (pidAlive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      }
    }
  }
});

test("publicMcpServer redacts headers values alongside env values", () => {
  const dir = tempDir();
  upsertGuildMcp(dir, "remote", {
    command: "",
    args: [],
    url: "https://example.com/mcp",
    env: { API_TOKEN: "env-secret-123" },
    headers: { Authorization: "Bearer header-secret-456" },
  });
  const stored = listGuildMcp(dir);
  assert.equal(stored[0].launch.headers?.Authorization, "Bearer header-secret-456");
  const shown = publicMcpServer(stored[0]);
  const wire = JSON.stringify(shown);
  assert.ok(!wire.includes("header-secret-456"), wire);
  assert.ok(!wire.includes("env-secret-123"), wire);
  assert.equal(shown.launch.headers?.Authorization, "***");
  assert.equal(shown.launch.env?.API_TOKEN, "***");
  assert.equal(shown.launch.url, "https://example.com/mcp");
  assert.throws(
    () =>
      upsertGuildMcp(dir, "bad", {
        command: "",
        args: [],
        url: "ftp://example.com/mcp",
      }),
    /http/,
  );
});

test("Streamable HTTP MCP supports JSON + SSE responses, Mcp-Session-Id, headers, and rich content", async () => {
  const dir = tempDir();
  const seenHeaders: Record<string, string | string[] | undefined>[] = [];
  const methods: string[] = [];
  let deleteSessionId: string | undefined;
  const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

  const server = createServer((req, res) => {
    seenHeaders.push({ ...req.headers });
    if (req.method === "DELETE") {
      deleteSessionId = String(req.headers["mcp-session-id"] || "");
      res.writeHead(204);
      res.end();
      return;
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const msg = JSON.parse(raw) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      methods.push(msg.method);
      if (msg.method === "initialize") {
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "sess-42",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: "http-mock", version: "1.0.0" },
            },
          }),
        );
        return;
      }
      if (msg.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === "tools/list") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": keepalive\n\n");
        res.write(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "inspect",
                  description: "Inspect rich output",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      if (msg.method === "tools/call") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [
                { type: "text", text: "rich-ok" },
                {
                  type: "resource_link",
                  name: "spec",
                  uri: "https://example.com/spec.md",
                  mimeType: "text/markdown",
                },
                {
                  type: "resource",
                  resource: { uri: "file:///a.txt", text: "embedded-body" },
                },
                {
                  type: "image",
                  mimeType: "image/png",
                  data: pngBytes.toString("base64"),
                },
              ],
              structuredContent: { count: 3, ok: true },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(400);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    upsertGuildMcp(dir, "http_mock", {
      command: "",
      args: [],
      url: `http://127.0.0.1:${port}/mcp`,
      env: { MOCK_TOKEN: "tok-999" },
      headers: { Authorization: "Bearer ${MOCK_TOKEN}" },
    });

    const refs = await listMcpToolRefs(dir, tempDir());
    assert.equal(refs.length, 1);
    assert.equal(refs[0].callName, callName("http_mock", "inspect"));

    const result = await callMcpTool(dir, refs[0].callName, {}, refs, tempDir());
    assert.equal(result.isError, false);
    assert.match(result.text, /rich-ok/);
    assert.match(result.text, /\[resource_link\] spec \(https:\/\/example\.com\/spec\.md\)/);
    assert.match(result.text, /\[resource file:\/\/\/a\.txt\]\nembedded-body/);
    assert.match(result.text, /\{"count":3,"ok":true\}/);

    const savedMatch = /saved to ([^\s\]]+)/.exec(result.text);
    assert.ok(savedMatch, result.text);
    assert.ok(savedMatch[1].includes(join("cache", "mcp-media")));
    assert.deepEqual(readFileSync(savedMatch[1]), pngBytes);
    if (process.platform !== "win32") {
      assert.equal(statSync(savedMatch[1]).mode & 0o777, 0o600);
    }

    assert.equal(seenHeaders[0]["mcp-protocol-version"], MCP_PROTOCOL_VERSION);
    assert.equal(seenHeaders[0]["authorization"], "Bearer tok-999");
    assert.match(String(seenHeaders[0]["accept"]), /application\/json/);
    assert.match(String(seenHeaders[0]["accept"]), /text\/event-stream/);
    assert.equal(seenHeaders[2]["mcp-session-id"], "sess-42");
    assert.deepEqual(methods.slice(0, 4), [
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call",
    ]);

    closeMcpSessions();
    await waitFor(() => deleteSessionId === "sess-42", 1000);
    assert.equal(deleteSessionId, "sess-42");
  } finally {
    closeMcpSessions();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

test("formatMcpToolResult saves audio blobs with 0600 permissions", () => {
  const dir = tempDir();
  const audio = Buffer.from("ID3audio-payload");
  const out = formatMcpToolResult(
    {
      content: [
        { type: "audio", mimeType: "audio/mpeg", data: audio.toString("base64") },
      ],
    },
    dir,
  );
  assert.equal(out.isError, false);
  const match = /saved to ([^\s\]]+\.mp3)/.exec(out.text);
  assert.ok(match, out.text);
  assert.deepEqual(readFileSync(match[1]), audio);
  if (process.platform !== "win32") {
    assert.equal(statSync(match[1]).mode & 0o777, 0o600);
  }
});

test("spawnSubagent forwards mcpTools only for full_access non-readOnly children", async () => {
  const dataDir = tempDir();
  const seenToolNames: string[][] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      const body = JSON.parse(raw) as {
        tools?: { function?: { name?: string } }[];
      };
      seenToolNames.push(
        (body.tools || []).map((t) => t.function?.name || "").filter(Boolean),
      );
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "done" } }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const mcpTools = [
    {
      callName: "mcp__demo__ping",
      server: "demo",
      tool: "ping",
      description: "Ping demo",
      inputSchema: { type: "object", properties: {} },
    },
  ];
  try {
    writeModelsFile(dataDir, {
      default: { provider: "mock", model: "m1" },
      providers: {
        mock: {
          name: "mock",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          api: "openai-completions" as const,
          apiKey: "k",
          models: [{ id: "m1" }],
        },
      },
    });
    const subagents = [
      { name: "writer", slug: "writer", instructions: "write", readOnly: false },
      { name: "reader", slug: "reader", instructions: "read", readOnly: true },
    ];

    await spawnSubagent({
      prompt: "check",
      name: "writer",
      ctx: { dataDir, env: {}, sandbox: "full_access", mcpTools, subagents },
    });
    await spawnSubagent({
      prompt: "check",
      name: "reader",
      ctx: { dataDir, env: {}, sandbox: "full_access", mcpTools, subagents },
    });
    await spawnSubagent({
      prompt: "check",
      name: "writer",
      ctx: { dataDir, env: {}, sandbox: "workspace_write", mcpTools, subagents },
    });

    assert.ok(seenToolNames[0].includes("mcp__demo__ping"));
    assert.ok(!seenToolNames[1].includes("mcp__demo__ping"));
    assert.ok(!seenToolNames[2].includes("mcp__demo__ping"));
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
