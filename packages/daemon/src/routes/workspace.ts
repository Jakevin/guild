import { publishRoomEvent } from "../events.ts";
import { StoreError } from "../errors.ts";
import {
  createBot,
  deleteBot,
  generateBotLook,
  getBotDetail,
  getMainBot,
  pickBotSkills,
  setMainBot,
  updateBot,
} from "../handlers/bots.ts";
import {
  createLibraryItem,
  draftListing,
  generateKind,
  importSkills,
  listBench,
  listLibrary,
} from "../handlers/library.ts";
import {
  getBotMemory,
  getBotMemoryLog,
  getChannelMemory,
  getChannelMemoryLog,
  restoreBotMemory,
  restoreChannelMemory,
  setBotMemory,
  setChannelMemory,
  tidyBotMemory,
  tidyChannelMemory,
} from "../handlers/memory.ts";
import {
  addChannelMember,
  clearBareDm,
  closeBranch,
  createBranch,
  createChannel,
  deleteChannel,
  deleteRoomMessage,
  getChannelMd,
  healthPayload,
  listRoomMessages,
  removeChannelMember,
  renameChannel,
  resolveDm,
  setChannelMd,
  workspace,
} from "../handlers/rooms.ts";
import {
  abortLiveTurn,
  answerComputerUse,
  continueLiveTurn,
  getLiveTurn,
  listRoomTrajectory,
  pauseLiveTurn,
  postUserMessage,
  retryMessage,
  steerUserMessage,
} from "../handlers/turns.ts";
import { parseAttachments } from "../handlers/types.ts";
import { listHostAgents } from "../host-agents.ts";
import { listHostSkills } from "../host-skills.ts";
import { handleEventRoutes } from "./events.ts";
import {
  asRecord,
  draft,
  extrasWithMentions,
  json,
  libraryKindFromPath,
  modelRefFrom,
  readJson,
  requestUrl,
  skillPickCatalog,
  str,
  strList,
  type RouteContext,
} from "./http.ts";

export async function handleWorkspaceRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, path, store, env, extras } = ctx;

  if (method === "GET" && path === "/health") {
    json(res, 200, healthPayload());
    return true;
  }

  if (method === "GET" && (path === "/bots" || path === "/bench")) {
    json(res, 200, listBench(store));
    return true;
  }

  if (method === "GET" && path === "/workspace") {
    json(res, 200, workspace(store));
    return true;
  }

  if (await handleEventRoutes(ctx)) return true;

  if (method === "POST" && path === "/channels") {
    const body = asRecord(await readJson(req));
    json(res, 201, createChannel(store, str(body, "name")));
    return true;
  }
  const channelBranch = path.match(/^\/channels\/([^/]+)\/branches$/);
  if (channelBranch && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      201,
      createBranch(
        store,
        decodeURIComponent(channelBranch[1]),
        str(body, "messageId"),
        str(body, "name") || undefined,
      ),
    );
    return true;
  }
  const channelClose = path.match(/^\/channels\/([^/]+)\/close$/);
  if (channelClose && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      await closeBranch(
        store,
        decodeURIComponent(channelClose[1]),
        body.merge === true,
        env,
      ),
    );
    return true;
  }
  const channelOne = path.match(/^\/channels\/([^/]+)$/);
  if (channelOne && method === "DELETE") {
    json(res, 200, deleteChannel(store, decodeURIComponent(channelOne[1])));
    return true;
  }
  if (channelOne && method === "PATCH") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      renameChannel(
        store,
        decodeURIComponent(channelOne[1]),
        str(body, "name"),
      ),
    );
    return true;
  }

  const channelMd = path.match(/^\/channels\/([^/]+)\/channel\.md$/);
  if (channelMd && method === "GET") {
    json(res, 200, getChannelMd(store, decodeURIComponent(channelMd[1])));
    return true;
  }
  if (channelMd && method === "PUT") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      setChannelMd(
        store,
        decodeURIComponent(channelMd[1]),
        typeof body.body === "string" ? body.body : "",
      ),
    );
    return true;
  }

  const dmChannelMd = path.match(/^\/dms\/([^/]+)\/channel\.md$/);
  if (dmChannelMd && (method === "GET" || method === "PUT")) {
    throw new StoreError(400, "Channel.md is only for channels");
  }

  const botMemoryLog = path.match(/^\/bots\/([^/]+)\/memory\.md\/log$/);
  if (botMemoryLog && method === "GET") {
    json(res, 200, getBotMemoryLog(store, decodeURIComponent(botMemoryLog[1])));
    return true;
  }
  const botMemoryRestore = path.match(/^\/bots\/([^/]+)\/memory\.md\/restore$/);
  if (botMemoryRestore && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      restoreBotMemory(
        store,
        decodeURIComponent(botMemoryRestore[1]),
        typeof body.id === "string" ? body.id : "",
      ),
    );
    return true;
  }

  const botMemoryTidy = path.match(/^\/bots\/([^/]+)\/memory\.md\/tidy$/);
  if (botMemoryTidy && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      await tidyBotMemory(store, decodeURIComponent(botMemoryTidy[1]), {
        body: typeof body.body === "string" ? body.body : undefined,
        ask: typeof body.ask === "string" ? body.ask : undefined,
        env,
      }),
    );
    return true;
  }

  const botMemory = path.match(/^\/bots\/([^/]+)\/memory\.md$/);
  if (botMemory && method === "GET") {
    json(res, 200, getBotMemory(store, decodeURIComponent(botMemory[1])));
    return true;
  }
  if (botMemory && method === "PUT") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      setBotMemory(
        store,
        decodeURIComponent(botMemory[1]),
        typeof body.body === "string" ? body.body : "",
      ),
    );
    return true;
  }

  const channelMemoryLog = path.match(
    /^\/channels\/([^/]+)\/memory\.md\/log$/,
  );
  if (channelMemoryLog && method === "GET") {
    json(
      res,
      200,
      getChannelMemoryLog(store, decodeURIComponent(channelMemoryLog[1])),
    );
    return true;
  }
  const channelMemoryRestore = path.match(
    /^\/channels\/([^/]+)\/memory\.md\/restore$/,
  );
  if (channelMemoryRestore && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      restoreChannelMemory(
        store,
        decodeURIComponent(channelMemoryRestore[1]),
        typeof body.id === "string" ? body.id : "",
      ),
    );
    return true;
  }

  const channelMemoryTidy = path.match(
    /^\/channels\/([^/]+)\/memory\.md\/tidy$/,
  );
  if (channelMemoryTidy && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      await tidyChannelMemory(
        store,
        decodeURIComponent(channelMemoryTidy[1]),
        {
          body: typeof body.body === "string" ? body.body : undefined,
          channelMd:
            typeof body.channelMd === "string" ? body.channelMd : undefined,
          ask: typeof body.ask === "string" ? body.ask : undefined,
          env,
        },
      ),
    );
    return true;
  }

  const channelMemory = path.match(/^\/channels\/([^/]+)\/memory\.md$/);
  if (channelMemory && method === "GET") {
    json(
      res,
      200,
      getChannelMemory(store, decodeURIComponent(channelMemory[1])),
    );
    return true;
  }
  if (channelMemory && method === "PUT") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      setChannelMemory(
        store,
        decodeURIComponent(channelMemory[1]),
        typeof body.body === "string" ? body.body : "",
      ),
    );
    return true;
  }

  const dmMemory = path.match(/^\/dms\/([^/]+)\/memory\.md$/);
  if (dmMemory && (method === "GET" || method === "PUT")) {
    throw new StoreError(400, "Channel MEMORY.md is only for channels");
  }

  const channelMember = path.match(
    /^\/channels\/([^/]+)\/members\/([^/]+)$/,
  );
  if (channelMember && method === "DELETE") {
    json(
      res,
      200,
      removeChannelMember(store, channelMember[1], channelMember[2]),
    );
    return true;
  }

  const channelMembers = path.match(/^\/channels\/([^/]+)\/members$/);
  if (channelMembers && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      addChannelMember(store, channelMembers[1], str(body, "botId")),
    );
    return true;
  }

  const retryChannel = path.match(
    /^\/channels\/([^/]+)\/messages\/([^/]+)\/retry$/,
  );
  if (retryChannel && method === "POST") {
    const roomId = retryChannel[1];
    const body = asRecord(await readJson(req));
    const result = await retryMessage(
      store,
      roomId,
      retryChannel[2],
      str(body, "body") || undefined,
      env,
      str(body, "assigneeId") || undefined,
      extrasWithMentions(extras, body),
    );
    publishRoomEvent(roomId, "message", { action: "retry", messageId: retryChannel[2] });
    json(res, 200, result);
    return true;
  }

  const retryDm = path.match(
    /^\/dms\/([^/]+)\/messages\/([^/]+)\/retry$/,
  );
  if (retryDm && method === "POST") {
    const room = resolveDm(store, retryDm[1]);
    const body = asRecord(await readJson(req));
    const result = await retryMessage(
      store,
      room.id,
      retryDm[2],
      str(body, "body") || undefined,
      env,
      str(body, "assigneeId") || undefined,
      extrasWithMentions(extras, body),
    );
    publishRoomEvent(room.id, "message", { action: "retry", messageId: retryDm[2] });
    json(res, 200, result);
    return true;
  }

  const channelTraj = path.match(/^\/channels\/([^/]+)\/trajectory$/);
  if (channelTraj && method === "GET") {
    json(res, 200, listRoomTrajectory(store, channelTraj[1]));
    return true;
  }
  const dmTraj = path.match(/^\/dms\/([^/]+)\/trajectory$/);
  if (dmTraj && method === "GET") {
    const room = resolveDm(store, dmTraj[1]);
    json(res, 200, listRoomTrajectory(store, room.id));
    return true;
  }

  const channelLive = path.match(/^\/channels\/([^/]+)\/live$/);
  if (channelLive && method === "GET") {
    json(res, 200, getLiveTurn(store, decodeURIComponent(channelLive[1])));
    return true;
  }
  const dmLive = path.match(/^\/dms\/([^/]+)\/live$/);
  if (dmLive && method === "GET") {
    const room = resolveDm(store, dmLive[1]);
    json(res, 200, getLiveTurn(store, room.id));
    return true;
  }

  const channelAbort = path.match(/^\/channels\/([^/]+)\/abort$/);
  if (channelAbort && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      abortLiveTurn(
        store,
        decodeURIComponent(channelAbort[1]),
        str(body, "botId") || undefined,
      ),
    );
    return true;
  }
  const dmAbort = path.match(/^\/dms\/([^/]+)\/abort$/);
  if (dmAbort && method === "POST") {
    const room = resolveDm(store, dmAbort[1]);
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      abortLiveTurn(store, room.id, str(body, "botId") || undefined),
    );
    return true;
  }

  const channelPause = path.match(/^\/channels\/([^/]+)\/pause$/);
  if (channelPause && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      pauseLiveTurn(
        store,
        decodeURIComponent(channelPause[1]),
        str(body, "botId") || undefined,
      ),
    );
    return true;
  }
  const dmPause = path.match(/^\/dms\/([^/]+)\/pause$/);
  if (dmPause && method === "POST") {
    const room = resolveDm(store, dmPause[1]);
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      pauseLiveTurn(store, room.id, str(body, "botId") || undefined),
    );
    return true;
  }

  const channelComputer = path.match(/^\/channels\/([^/]+)\/computer$/);
  if (channelComputer && method === "POST") {
    const roomId = decodeURIComponent(channelComputer[1]);
    const body = asRecord(await readJson(req));
    const result = answerComputerUse(
      store,
      roomId,
      str(body, "botId"),
      body.allow === true,
    );
    publishRoomEvent(roomId, "approval", {
      action: "resolved",
      tool: "computer",
      botId: str(body, "botId"),
      allowed: body.allow === true,
    });
    json(res, 200, result);
    return true;
  }
  const dmComputer = path.match(/^\/dms\/([^/]+)\/computer$/);
  if (dmComputer && method === "POST") {
    const room = resolveDm(store, dmComputer[1]);
    const body = asRecord(await readJson(req));
    const result = answerComputerUse(
      store,
      room.id,
      str(body, "botId"),
      body.allow === true,
    );
    publishRoomEvent(room.id, "approval", {
      action: "resolved",
      tool: "computer",
      botId: str(body, "botId"),
      allowed: body.allow === true,
    });
    json(res, 200, result);
    return true;
  }

  const channelContinue = path.match(/^\/channels\/([^/]+)\/continue$/);
  if (channelContinue && method === "POST") {
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      await continueLiveTurn(
        store,
        decodeURIComponent(channelContinue[1]),
        str(body, "botId"),
        env,
        extras,
      ),
    );
    return true;
  }
  const dmContinue = path.match(/^\/dms\/([^/]+)\/continue$/);
  if (dmContinue && method === "POST") {
    const room = resolveDm(store, dmContinue[1]);
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      await continueLiveTurn(
        store,
        room.id,
        str(body, "botId"),
        env,
        extras,
      ),
    );
    return true;
  }

  const channelSteer = path.match(/^\/channels\/([^/]+)\/steer$/);
  if (channelSteer && method === "POST") {
    const roomId = decodeURIComponent(channelSteer[1]);
    const body = asRecord(await readJson(req));
    const result = steerUserMessage(
      store,
      roomId,
      str(body, "body"),
      parseAttachments(body.attachments),
      str(body, "replyTo") || undefined,
      str(body, "botId") || undefined,
    );
    publishRoomEvent(roomId, "message", { action: "steer", botId: str(body, "botId") || undefined });
    json(res, 201, result);
    return true;
  }
  const dmSteer = path.match(/^\/dms\/([^/]+)\/steer$/);
  if (dmSteer && method === "POST") {
    const room = resolveDm(store, dmSteer[1]);
    const body = asRecord(await readJson(req));
    const result = steerUserMessage(
      store,
      room.id,
      str(body, "body"),
      parseAttachments(body.attachments),
      str(body, "replyTo") || undefined,
      str(body, "botId") || undefined,
    );
    publishRoomEvent(room.id, "message", { action: "steer", botId: str(body, "botId") || undefined });
    json(res, 201, result);
    return true;
  }

  const channelMessageOne = path.match(
    /^\/channels\/([^/]+)\/messages\/([^/]+)$/,
  );
  if (channelMessageOne && method === "DELETE") {
    const roomId = decodeURIComponent(channelMessageOne[1]);
    const messageId = decodeURIComponent(channelMessageOne[2]);
    const result = deleteRoomMessage(store, roomId, messageId);
    publishRoomEvent(roomId, "message", { action: "delete", messageId });
    json(res, 200, result);
    return true;
  }

  const dmMessageOne = path.match(/^\/dms\/([^/]+)\/messages\/([^/]+)$/);
  if (dmMessageOne && method === "DELETE") {
    const room = resolveDm(store, dmMessageOne[1]);
    const messageId = decodeURIComponent(dmMessageOne[2]);
    const result = deleteRoomMessage(store, room.id, messageId);
    publishRoomEvent(room.id, "message", { action: "delete", messageId });
    json(res, 200, result);
    return true;
  }

  const channelMessages = path.match(/^\/channels\/([^/]+)\/messages$/);
  if (channelMessages && method === "GET") {
    json(res, 200, listRoomMessages(store, channelMessages[1]));
    return true;
  }
  if (channelMessages && method === "POST") {
    const roomId = channelMessages[1];
    const body = asRecord(await readJson(req));
    const result = await postUserMessage(
      store,
      roomId,
      str(body, "body"),
      env,
      str(body, "replyTo") || undefined,
      parseAttachments(body.attachments),
      str(body, "assigneeId") || undefined,
      extrasWithMentions(extras, body),
    );
    publishRoomEvent(roomId, "message", { action: "create" });
    json(res, 201, result);
    return true;
  }

  const dmMessages = path.match(/^\/dms\/([^/]+)\/messages$/);
  if (dmMessages && method === "GET") {
    const room = resolveDm(store, dmMessages[1]);
    json(res, 200, listRoomMessages(store, room.id));
    return true;
  }
  if (dmMessages && method === "DELETE") {
    const room = resolveDm(store, dmMessages[1]);
    const result = clearBareDm(store, room.id);
    publishRoomEvent(room.id, "message", { action: "clear" });
    json(res, 200, result);
    return true;
  }
  if (dmMessages && method === "POST") {
    const room = resolveDm(store, dmMessages[1]);
    const body = asRecord(await readJson(req));
    const result = await postUserMessage(
      store,
      room.id,
      str(body, "body"),
      env,
      str(body, "replyTo") || undefined,
      parseAttachments(body.attachments),
      str(body, "assigneeId") || undefined,
      extrasWithMentions(extras, body),
    );
    publishRoomEvent(room.id, "message", { action: "create" });
    json(res, 201, result);
    return true;
  }

  if (method === "GET" && path === "/library/skills/host") {
    const url = requestUrl(req);
    const id = url.searchParams.get("id");
    const includeBody = id ? true : url.searchParams.get("body") !== "0";
    const listed = listHostSkills({ includeBody });
    if (id) {
      const hit = listed.find((item) => item.id === id);
      if (!hit) {
        json(res, 404, { error: "not_found" });
        return true;
      }
      json(res, 200, hit);
      return true;
    }
    json(res, 200, listed);
    return true;
  }

  if (method === "GET" && path === "/library/subagents/host") {
    const url = requestUrl(req);
    const id = url.searchParams.get("id");
    const includeBody = id ? true : url.searchParams.get("body") !== "0";
    const listed = listHostAgents({ includeBody });
    if (id) {
      const hit = listed.find((item) => item.id === id);
      if (!hit) {
        json(res, 404, { error: "not_found" });
        return true;
      }
      json(res, 200, hit);
      return true;
    }
    json(res, 200, listed);
    return true;
  }

  if (method === "POST" && path === "/library/skills/import") {
    const body = asRecord(await readJson(req));
    const imported = await importSkills(store, {
      source: str(body, "source"),
      url: str(body, "url") || undefined,
      repo: str(body, "repo") || undefined,
    });
    json(res, 201, { imported });
    return true;
  }

  if (method === "POST" && path === "/generate") {
    const body = asRecord(await readJson(req));
    const generated = await generateKind(
      store,
      str(body, "kind"),
      str(body, "prompt"),
      env,
    );
    json(res, 200, generated);
    return true;
  }

  if (method === "POST" && path === "/generate/listing") {
    const body = asRecord(await readJson(req));
    const result = await draftListing(str(body, "url"));
    json(res, 200, result);
    return true;
  }

  if (method === "POST" && path === "/generate/skills") {
    const body = asRecord(await readJson(req));
    const picked = await pickBotSkills(
      store,
      {
        name: str(body, "name"),
        handle: str(body, "handle"),
        oneLiner: str(body, "oneLiner"),
        soul: str(body, "soul"),
        agent: str(body, "agent"),
        position: str(body, "position"),
        skills: skillPickCatalog(body),
      },
      env,
    );
    json(res, 200, picked);
    return true;
  }

  if (path === "/main-bot" && method === "GET") {
    json(res, 200, getMainBot(store));
    return true;
  }
  if (path === "/main-bot" && method === "PUT") {
    const body = asRecord(await readJson(req));
    const botId = str(body, "botId");
    if (!botId) {
      json(res, 400, { error: "botId required" });
      return true;
    }
    json(res, 200, setMainBot(store, botId));
    return true;
  }
  if (path === "/main-bot" && method === "DELETE") {
    store.clearMainBot();
    json(res, 200, getMainBot(store));
    return true;
  }

  const lookId = path.match(/^\/bots\/([^/]+)\/look$/)?.[1];
  if (lookId && method === "POST") {
    json(res, 200, await generateBotLook(store, decodeURIComponent(lookId), env));
    return true;
  }

  const botId = path.match(/^\/bots\/([^/]+)$/)?.[1];
  if (botId && method === "GET") {
    json(res, 200, getBotDetail(store, botId));
    return true;
  }
  if (botId && method === "DELETE") {
    json(res, 200, deleteBot(store, decodeURIComponent(botId)));
    return true;
  }
  if (botId && method === "PATCH") {
    const body = asRecord(await readJson(req));
    const bot = updateBot(store, botId, {
      name: str(body, "name") || undefined,
      handle: str(body, "handle") || undefined,
      oneLiner: str(body, "oneLiner") || undefined,
      ...(Object.hasOwn(body, "portrait")
        ? { portrait: body.portrait == null ? null : str(body, "portrait") }
        : {}),
      skillIds: Object.hasOwn(body, "skillIds")
        ? strList(body, "skillIds")
        : undefined,
      soul: draft(body, "soul"),
      agent: draft(body, "agent"),
      position: draft(body, "position"),
      ...(Object.hasOwn(body, "model")
        ? { model: modelRefFrom(body.model) }
        : {}),
    });
    json(res, 200, bot);
    return true;
  }

  if (method === "POST" && path === "/bots") {
    const body = asRecord(await readJson(req));
    const bot = createBot(store, {
      name: str(body, "name"),
      handle: str(body, "handle"),
      oneLiner: str(body, "oneLiner") || undefined,
      soulId: str(body, "soulId") || undefined,
      agentTemplateId: str(body, "agentTemplateId") || undefined,
      defaultPositionId: str(body, "defaultPositionId") || undefined,
      soul: draft(body, "soul"),
      agent: draft(body, "agent"),
      position: draft(body, "position"),
      skillIds: strList(body, "skillIds"),
      skillId: str(body, "skillId") || undefined,
    });
    json(res, 201, bot);
    return true;
  }

  const kind = libraryKindFromPath(path);
  if (kind && method === "GET") {
    json(res, 200, listLibrary(store, kind));
    return true;
  }
  if (kind && method === "POST") {
    const body = asRecord(await readJson(req));
    const item = createLibraryItem(store, kind, {
      name: str(body, "name"),
      body: str(body, "body"),
      slug: str(body, "slug") || undefined,
      description: str(body, "description") || undefined,
    });
    json(res, 201, item);
    return true;
  }

  return false;
}
