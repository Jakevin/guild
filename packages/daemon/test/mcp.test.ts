import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  callMcpTool,
  callName,
  closeMcpSessions,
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
