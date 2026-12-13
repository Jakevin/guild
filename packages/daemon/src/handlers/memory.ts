import { StoreError } from "../errors.ts";
import { stampMemoryUpdated, tidyMemory } from "../memory.ts";
import type { GuildStore } from "../store.ts";
import { channelMarkdownForRoom } from "./rooms.ts";

export function getBotMemory(store: GuildStore, botId: string) {
  return { body: store.readBotMemory(botId) };
}

export function setBotMemory(store: GuildStore, botId: string, body: string) {
  return { body: store.writeBotMemory(botId, stampMemoryUpdated(body)) };
}

export function getChannelMemory(store: GuildStore, roomId: string) {
  return { body: store.readChannelMemory(roomId) };
}

export function setChannelMemory(
  store: GuildStore,
  roomId: string,
  body: string,
) {
  return { body: store.writeChannelMemory(roomId, stampMemoryUpdated(body)) };
}

export function getBotMemoryLog(store: GuildStore, botId: string) {
  return { entries: store.listBotMemoryLog(botId) };
}

export function restoreBotMemory(store: GuildStore, botId: string, id: string) {
  const token = String(id || "").trim();
  if (!token) throw new StoreError(400, "memory log id is required");
  return { body: store.restoreBotMemory(botId, token) };
}

export function getChannelMemoryLog(store: GuildStore, roomId: string) {
  return { entries: store.listChannelMemoryLog(roomId) };
}

export function restoreChannelMemory(
  store: GuildStore,
  roomId: string,
  id: string,
) {
  const token = String(id || "").trim();
  if (!token) throw new StoreError(400, "memory log id is required");
  return { body: store.restoreChannelMemory(roomId, token) };
}

export async function tidyBotMemory(
  store: GuildStore,
  botId: string,
  input: { body?: string; ask?: string; env?: NodeJS.ProcessEnv } = {},
) {
  if (!store.getBot(botId)) throw new StoreError(404, "bot not found");
  const result = await tidyMemory({
    store,
    scope: "bot",
    current: input.body ?? store.readBotMemory(botId),
    ask: input.ask,
    env: input.env,
    prefer: store.getBot(botId)?.model ?? null,
  });
  return { ...result, ...setBotMemory(store, botId, result.body) };
}

export async function tidyChannelMemory(
  store: GuildStore,
  roomId: string,
  input: {
    body?: string;
    channelMd?: string;
    ask?: string;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const result = await tidyMemory({
    store,
    scope: "channel",
    current: input.body ?? store.readChannelMemory(roomId),
    channelMd: input.channelMd ?? channelMarkdownForRoom(store, roomId),
    ask: input.ask,
    env: input.env,
  });
  return { ...result, ...setChannelMemory(store, roomId, result.body) };
}
