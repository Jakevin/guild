import type { HealthResponse } from "@guild/protocol";
import { StoreError } from "../errors.ts";
import { mergeQuestMemory } from "../memory.ts";
import { GuildStore, isBareDmId } from "../store.ts";
import {
  createWorktree,
  isGitRepo,
  isWorktreeDirty,
  listWorktrees,
  removeWorktree,
  safeWorktreeId,
} from "../worktree.ts";

export function healthPayload(): HealthResponse {
  return {
    status: "ok",
    ready: true,
    service: "guildd",
  };
}

function byUpdatedAtDesc<T extends { updatedAt?: string }>(a: T, b: T): number {
  const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
  const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
  const na = Number.isFinite(ta) ? ta : 0;
  const nb = Number.isFinite(tb) ? tb : 0;
  return nb - na;
}

export function workspace(store: GuildStore) {
  const bots = store.listBots();
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const channels = store.listChannels().map((room) => {
    const last = store.lastMessagePreview(room.id);
    return {
      ...room,
      members: room.memberIds
        .map((id) => byId.get(id))
        .filter((bot): bot is NonNullable<typeof bot> => Boolean(bot)),
      updatedAt: last?.createdAt,
      lastMessage: last ?? null,
    };
  });
  const mainId = store.mainBotId();
  const listed = bots.map((bot) => {
    const last = store.lastMessagePreview(`dm-${bot.id}`);
    return {
      ...bot,
      ...(bot.id === mainId ? { main: true as const } : {}),
      updatedAt: last?.createdAt,
      lastMessage: last ?? null,
    };
  });
  channels.sort(byUpdatedAtDesc);
  listed.sort(byUpdatedAtDesc);
  const peers = store.listPeers().map((room) => {
    const last = store.lastMessagePreview(room.id);
    return {
      ...room,
      members: room.memberIds
        .map((id) => byId.get(id))
        .filter((bot): bot is NonNullable<typeof bot> => Boolean(bot)),
      updatedAt: last?.createdAt,
      lastMessage: last ?? null,
    };
  });
  peers.sort(byUpdatedAtDesc);
  const live = store.listLiveTurns().flatMap(({ roomId, turn }) => {
    if (!turn.botId) return [];
    const room = store.getRoom(roomId);
    if (!room || room.kind === "cron") return [];
    const id =
      room.kind === "dm"
        ? roomId.startsWith("peer-") || isBareDmId(roomId)
          ? roomId
          : roomId.replace(/^dm-/, "")
        : roomId;
    return [
      {
        kind: room.kind,
        id,
        botId: turn.botId,
        startedAt: turn.startedAt || "",
        thinking: turn.thinking,
        steps: turn.steps,
        ...(turn.paused ? { paused: true } : {}),
        ...(turn.grant ? { grant: turn.grant } : {}),
        ...(turn.messageId ? { messageId: turn.messageId } : {}),
      },
    ];
  });
  return { channels, bots: listed, live, peers };
}

export function createChannel(store: GuildStore, name: string) {
  return store.createChannel(name);
}

export function branchWorktreeId(branchId: string): string {
  const sanitized = branchId
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 56);
  return safeWorktreeId(`branch-${sanitized || "wt"}`);
}

export function createBranch(
  store: GuildStore,
  parentId: string,
  messageId: string,
  name?: string,
  opts?: { isolate?: "worktree"; workspace?: string },
) {
  const room = store.createBranch(parentId, messageId, name);
  if (opts?.isolate !== "worktree") return room;
  const workspace = opts.workspace?.trim();
  if (!workspace || !isGitRepo(workspace)) {
    return {
      ...room,
      worktreeWarning:
        "workspace is not a git repo; branch created without worktree",
    };
  }
  const wt = createWorktree(store.dataDir, branchWorktreeId(room.id), workspace);
  return { ...room, worktreePath: wt.path };
}

export function deleteChannel(store: GuildStore, id: string) {
  const room = store.getRoom(id);
  if (room?.parentId) {
    throw new StoreError(400, "close the branch instead");
  }
  return store.deleteChannel(id);
}

export async function closeBranch(
  store: GuildStore,
  id: string,
  merge = false,
  env: NodeJS.ProcessEnv = process.env,
  opts?: { workspace?: string },
) {
  const room = store.getRoom(id);
  if (!room) throw new StoreError(404, "channel not found");
  if (room.kind !== "channel") throw new StoreError(400, "not a channel");
  if (!room.parentId) throw new StoreError(400, "not a branch");
  const parent = store.getRoom(room.parentId);
  if (!parent) throw new StoreError(404, "parent not found");
  if (merge) {
    for (const child of store
      .listChannels()
      .filter((item) => item.parentId === id)) {
      await closeBranch(store, child.id, true, env, opts);
    }
    await mergeQuestMemory({
      store,
      parentId: parent.id,
      childId: id,
      questName: room.name,
      env,
    });
  }
  store.deleteChannel(id);
  const wtId = branchWorktreeId(id);
  const wt = listWorktrees(store.dataDir).find((entry) => entry.id === wtId);
  if (wt) {
    if (isWorktreeDirty(wt.path)) {
      return {
        ok: true as const,
        id,
        parentId: parent.id,
        merged: Boolean(merge),
        worktreePath: wt.path,
        worktreeDirty: true,
      };
    }
    removeWorktree(wt.path, opts?.workspace);
    return {
      ok: true as const,
      id,
      parentId: parent.id,
      merged: Boolean(merge),
      worktreeRemoved: true,
    };
  }
  return { ok: true as const, id, parentId: parent.id, merged: Boolean(merge) };
}

export function renameChannel(store: GuildStore, id: string, name: string) {
  return store.renameChannel(id, name);
}

export function addChannelMember(
  store: GuildStore,
  roomId: string,
  botId: string,
) {
  return store.addMember(roomId, botId);
}

export function removeChannelMember(
  store: GuildStore,
  roomId: string,
  botId: string,
) {
  return store.removeMember(roomId, botId);
}

export function listRoomMessages(store: GuildStore, roomId: string) {
  return store.listMessages(roomId);
}

export function deleteRoomMessage(
  store: GuildStore,
  roomId: string,
  messageId: string,
) {
  const removed = store.deleteMessage(roomId, messageId);
  return { ok: true, id: removed.id };
}

export function openDm(store: GuildStore, botId: string) {
  return store.openDm(botId);
}

export function clearBareDm(store: GuildStore, roomId: string) {
  return store.clearBareRoom(roomId);
}

export function resolveDm(store: GuildStore, raw: string) {
  const id = decodeURIComponent(raw || "").trim();
  if (!id) throw new StoreError(400, "missing id");
  if (id.startsWith("peer-")) {
    const room = store.getRoom(id);
    if (!room || room.kind !== "dm") throw new StoreError(404, "room not found");
    return room;
  }
  if (isBareDmId(id)) {
    const botId = id.slice("bare-".length);
    if (!botId) throw new StoreError(400, "missing id");
    return store.openBareDm(botId);
  }
  return store.openDm(id);
}

export function channelMarkdownForRoom(
  store: GuildStore,
  roomId: string,
): string {
  const room = store.getRoom(roomId);
  if (!room || (room.kind !== "channel" && room.kind !== "cron")) return "";
  return store.readChannelMd(roomId);
}

export function getChannelMd(store: GuildStore, roomId: string) {
  return { body: store.readChannelMd(roomId) };
}

export function setChannelMd(
  store: GuildStore,
  roomId: string,
  body: string,
) {
  return { body: store.writeChannelMd(roomId, body) };
}
