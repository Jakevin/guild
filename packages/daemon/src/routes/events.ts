import { listPendingApprovals } from "../approval.ts";
import { StoreError } from "../errors.ts";
import { publishRoomEvent, subscribeRoomEvents } from "../events.ts";
import { continueLiveTurn } from "../handlers/turns.ts";
import { asRecord, json, readJson, str, type RouteContext } from "./http.ts";

const HEARTBEAT_MS = 25_000;

function resolveRoomId(store: RouteContext["store"], rawId: string): string | null {
  if (store.getRoom(rawId)) return rawId;
  const dmAlias = `dm-${rawId}`;
  if (store.getRoom(dmAlias)) return dmAlias;
  return null;
}

function writeSseEvent(
  res: RouteContext["res"],
  event: string,
  data: unknown,
): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function handleRoomEvents(ctx: RouteContext, rawRoomId: string): void {
  const roomId = resolveRoomId(ctx.store, rawRoomId);
  if (!roomId) {
    throw new StoreError(404, "room not found");
  }
  const { req, res } = ctx;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders?.();

  let closed = false;
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  };

  unsubscribe = subscribeRoomEvents(roomId, (event) => {
    if (closed) return;
    writeSseEvent(res, event.type, event);
  });

  heartbeat = setInterval(() => {
    if (closed || res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    res.write(": ping\n\n");
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);

  writeSseEvent(res, "ready", {
    roomId,
    ts: new Date().toISOString(),
  });
}

async function handleDismiss(
  ctx: RouteContext,
  roomId: string,
  botId: string,
): Promise<void> {
  const room = roomId.trim();
  const bot = botId.trim();
  if (!room || !bot) throw new StoreError(400, "roomId and botId are required");
  const removed = ctx.store.dismissInterruptedLiveTurn(room, bot);
  if (!removed) throw new StoreError(404, "no interrupted live turn");
  publishRoomEvent(room, "live", { action: "dismiss", botId: bot });
  json(ctx.res, 200, { ok: true, roomId: room, botId: bot });
}

async function handleResume(
  ctx: RouteContext,
  roomId: string,
  botId: string,
  runContinue: boolean,
): Promise<void> {
  const room = roomId.trim();
  const bot = botId.trim();
  if (!room || !bot) throw new StoreError(400, "roomId and botId are required");
  const snap = ctx.store.takeInterruptedLiveTurn(room, bot);
  if (!snap) throw new StoreError(404, "no interrupted live turn");
  const staged = { ...snap.turn, botId: bot, interrupted: false, paused: true };
  ctx.store.setLiveTurn(room, staged);
  for (const steer of snap.steers) {
    ctx.store.pushSteer(room, steer, bot);
  }
  publishRoomEvent(room, "live", { action: "resume", botId: bot });
  if (runContinue) {
    const result = await continueLiveTurn(
      ctx.store,
      room,
      bot,
      ctx.env,
      ctx.extras,
    );
    json(ctx.res, 200, { ok: true, roomId: room, botId: bot, ...result });
    return;
  }
  json(ctx.res, 200, {
    ok: true,
    roomId: room,
    botId: bot,
    turn: staged,
    steers: snap.steers,
  });
}

export async function handleEventRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, path, store } = ctx;

  const roomEvents = path.match(/^\/rooms\/([^/]+)\/events$/);
  if (roomEvents && method === "GET") {
    handleRoomEvents(ctx, decodeURIComponent(roomEvents[1]));
    return true;
  }

  if (method === "GET" && path === "/live/pending") {
    json(res, 200, {
      pending: store.listInterruptedLiveTurns(),
      approvals: listPendingApprovals(),
    });
    return true;
  }

  const dismissMatch = path.match(/^\/live\/([^/]+)\/([^/]+)\/dismiss$/);
  if (dismissMatch && method === "POST") {
    await handleDismiss(
      ctx,
      decodeURIComponent(dismissMatch[1]),
      decodeURIComponent(dismissMatch[2]),
    );
    return true;
  }

  if (method === "POST" && path === "/live/dismiss") {
    const body = asRecord(await readJson(req));
    await handleDismiss(ctx, str(body, "roomId"), str(body, "botId"));
    return true;
  }

  const resumeMatch = path.match(/^\/live\/([^/]+)\/([^/]+)\/resume$/);
  if (resumeMatch && method === "POST") {
    const body = asRecord(await readJson(req));
    await handleResume(
      ctx,
      decodeURIComponent(resumeMatch[1]),
      decodeURIComponent(resumeMatch[2]),
      body.continue === true,
    );
    return true;
  }

  if (method === "POST" && path === "/live/resume") {
    const body = asRecord(await readJson(req));
    await handleResume(
      ctx,
      str(body, "roomId"),
      str(body, "botId"),
      body.continue === true,
    );
    return true;
  }

  return false;
}
