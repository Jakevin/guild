import {
  createCronJob,
  fireCronJob,
  pauseCronJob,
  publicCronJob,
  publicCronRun,
  removeCronJob,
  resumeCronJob,
  updateCronJob,
} from "../cron.ts";
import {
  createMcpServer,
  deleteMcpServer,
  importMcpServer,
  listHostMcpServers,
  listMcpServers,
} from "../handlers/library.ts";
import { hostGit, hostList, hostOpen, hostRead, hostTree } from "../host-browse.ts";
import {
  asRecord,
  json,
  readJson,
  requestUrl,
  str,
  strList,
  type RouteContext,
} from "./http.ts";

export async function handleIntegrationRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, path, store, env, extras } = ctx;

  if (path === "/cron" && method === "GET") {
    const room = requestUrl(req).searchParams.get("room") || "";
    json(res, 200, {
      jobs: store.listCronJobs(room || undefined).map(publicCronJob),
    });
    return true;
  }
  if (path === "/cron" && method === "POST") {
    const body = asRecord(await readJson(req));
    const job = createCronJob(store, {
      roomId: str(body, "roomId") || str(body, "room_id"),
      botId: str(body, "botId") || str(body, "bot_id"),
      prompt: str(body, "prompt"),
      schedule: str(body, "schedule"),
      name: str(body, "name"),
      scope: str(body, "scope") === "bot" ? "bot" : "channel",
      delivery: str(body, "delivery") === "sheet" ? "sheet" : "hall",
    });
    json(res, 201, publicCronJob(job));
    return true;
  }
  const cronAct = path.match(/^\/cron\/([^/]+)\/(pause|resume|run)$/);
  if (cronAct && method === "POST") {
    const id = decodeURIComponent(cronAct[1]);
    if (cronAct[2] === "pause") {
      json(res, 200, publicCronJob(pauseCronJob(store, id)));
      return true;
    }
    if (cronAct[2] === "resume") {
      json(res, 200, publicCronJob(resumeCronJob(store, id)));
      return true;
    }
    json(res, 200, await fireCronJob(store, id, env, {}, { force: true }));
    return true;
  }
  const cronOne = path.match(/^\/cron\/([^/]+)$/);
  if (cronOne && method === "GET") {
    const id = decodeURIComponent(cronOne[1]);
    const job = store.getCronJob(id);
    const pub = publicCronJob(job);
    const sessionId =
      pub.delivery === "sheet"
        ? job.sessionRoomId || store.cronSessionRoomId(job.id)
        : "";
    json(res, 200, {
      ...pub,
      runs: store.listCronRuns(id).map(publicCronRun),
      messages: sessionId ? store.listMessages(sessionId) : [],
    });
    return true;
  }
  if (cronOne && method === "PATCH") {
    const id = decodeURIComponent(cronOne[1]);
    const body = asRecord(await readJson(req));
    const job = updateCronJob(store, id, {
      name: str(body, "name") || undefined,
      prompt: str(body, "prompt") || undefined,
      schedule: str(body, "schedule") || undefined,
      delivery:
        str(body, "delivery") === "sheet"
          ? "sheet"
          : str(body, "delivery") === "hall"
            ? "hall"
            : undefined,
    });
    const pub = publicCronJob(job);
    const sessionId =
      pub.delivery === "sheet"
        ? job.sessionRoomId || store.cronSessionRoomId(job.id)
        : "";
    json(res, 200, {
      ...pub,
      runs: store.listCronRuns(id).map(publicCronRun),
      messages: sessionId ? store.listMessages(sessionId) : [],
    });
    return true;
  }
  if (cronOne && method === "DELETE") {
    json(res, 200, removeCronJob(store, decodeURIComponent(cronOne[1])));
    return true;
  }

  if (method === "GET" && path === "/host/ls") {
    json(res, 200, hostList(requestUrl(req).searchParams.get("path") || "~"));
    return true;
  }
  if (method === "GET" && path === "/host/read") {
    json(res, 200, hostRead(requestUrl(req).searchParams.get("path") || ""));
    return true;
  }
  if (method === "GET" && path === "/host/tree") {
    json(res, 200, hostTree(requestUrl(req).searchParams.get("path") || "~"));
    return true;
  }
  if (method === "GET" && path === "/host/git") {
    json(res, 200, await hostGit(requestUrl(req).searchParams.get("path") || "~"));
    return true;
  }
  if (method === "POST" && path === "/host/open") {
    const body = asRecord(await readJson(req));
    json(res, 200, await hostOpen(str(body, "path")));
    return true;
  }

  if (method === "GET" && path === "/mcp/servers") {
    if (extras.mcp === false) {
      json(res, 200, []);
      return true;
    }
    json(res, 200, listMcpServers(store));
    return true;
  }
  if (method === "GET" && path === "/mcp/host") {
    json(res, 200, listHostMcpServers());
    return true;
  }
  if (method === "POST" && path === "/mcp/servers") {
    if (extras.mcp === false) {
      json(res, 503, { error: "mcp_disabled" });
      return true;
    }
    const body = asRecord(await readJson(req));
    const envValue = body.env;
    const mcpEnv: Record<string, string> = {};
    if (envValue && typeof envValue === "object" && !Array.isArray(envValue)) {
      for (const [key, value] of Object.entries(
        envValue as Record<string, unknown>,
      )) {
        if (typeof value === "string") mcpEnv[key] = value;
      }
    }
    json(
      res,
      201,
      createMcpServer(store, {
        name: str(body, "name"),
        command: str(body, "command"),
        args: strList(body, "args"),
        env: Object.keys(mcpEnv).length ? mcpEnv : undefined,
        cwd: str(body, "cwd") || undefined,
        url: str(body, "url") || undefined,
      }),
    );
    return true;
  }
  if (method === "POST" && path === "/mcp/import") {
    if (extras.mcp === false) {
      json(res, 503, { error: "mcp_disabled" });
      return true;
    }
    const body = asRecord(await readJson(req));
    json(res, 201, importMcpServer(store, str(body, "id")));
    return true;
  }
  const mcpOne = path.match(/^\/mcp\/servers\/([^/]+)$/);
  if (mcpOne && method === "DELETE") {
    if (extras.mcp === false) {
      json(res, 503, { error: "mcp_disabled" });
      return true;
    }
    json(res, 200, deleteMcpServer(store, decodeURIComponent(mcpOne[1])));
    return true;
  }

  return false;
}
