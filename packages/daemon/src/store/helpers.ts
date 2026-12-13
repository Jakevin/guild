import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "@guild/protocol";
import { StoreError } from "../errors.ts";

export const GENERAL_CHANNEL_ID = "channel-general";
export const MAIN_BOT_META = "mainBotId";
export const GUILD_INDEX_META = "guildIndex";
const NAV_PREVIEW_CAP = 120;

/** Incognito whisper. kind stays dm — SCHEMA_VERSION 2 additive. */
export const BARE_DM_PREFIX = "bare-";

export function isBareDmId(id: string): boolean {
  return String(id || "").startsWith(BARE_DM_PREFIX);
}

export function bareDmRoomId(botId: string): string {
  return `${BARE_DM_PREFIX}${botId}`;
}

/** Project channels (not #general). Reuse seats first; human adds specialists. */
export const CHANNEL_ROSTER_CAP = 6;
/** Parent → child → grandchild. Deeper than this hides in the sidebar. */
export const BRANCH_DEPTH_CAP = 3;
/** Messages copied from the parent, ending at the branched row. */
export const BRANCH_CONTEXT_CAP = 20;

export function isGeneralChannel(room: { id: string; name: string }): boolean {
  return room.id === GENERAL_CHANNEL_ID || room.name === "general";
}

export function clipNavPreview(body: string): string {
  return String(body || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAV_PREVIEW_CAP);
}

/** Transport / login failures that should not stay in the thread once a new turn starts. */
export function isFailedAssistantReply(body: string): boolean {
  const text = String(body || "").trim();
  if (!text) return false;
  if (
    /^(connection error\.?|failed to fetch|load failed|networkerror\b.*)$/i.test(
      text,
    )
  ) {
    return true;
  }
  return /登入已失效|模型請求失敗|模型請求逾時|不是訂閱失效|這個 GitHub Copilot 帳號不支援|unauthorized|not logged in|econnrefused|econnreset|login failed/i.test(
    text.slice(0, 400),
  );
}

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.GUILD_HOME ?? join(homedir(), ".guild");
}

export function normalizePortrait(
  raw: string | null | undefined,
): string | undefined {
  if (raw == null) return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  if (!/^\/generated\/[A-Za-z0-9._-]+$/.test(value)) {
    throw new StoreError(400, "invalid portrait");
  }
  return value;
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

export function uniqueSlug(base: string, existing: string[]): string {
  if (!existing.includes(base)) return base;
  return `${base}-${randomUUID().slice(0, 8)}`;
}

export function cloneBranchMessages(
  items: ChatMessage[],
  roomId: string,
): ChatMessage[] {
  const idMap = new Map<string, string>();
  return items.map((item) => {
    const id = randomUUID();
    idMap.set(item.id, id);
    const next: ChatMessage = {
      id,
      roomId,
      author: item.author,
      body: item.body,
      createdAt: item.createdAt,
    };
    if (item.parts?.length) next.parts = item.parts;
    if (item.attachments?.length) next.attachments = item.attachments;
    if (item.usage) next.usage = item.usage;
    if (item.finishedAt) next.finishedAt = item.finishedAt;
    if (item.mentions) next.mentions = item.mentions;
    if (item.steer) next.steer = true;
    if (item.steerBotId) next.steerBotId = item.steerBotId;
    const replyTo = item.replyTo ? idMap.get(item.replyTo) : undefined;
    if (replyTo) next.replyTo = replyTo;
    return next;
  });
}

export function clipBranchName(body: string): string {
  return (
    String(body || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 28) || "branch"
  );
}

export function uniqueChannelName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name;
  for (let i = 2; i < 50; i++) {
    const next = `${name} ${i}`;
    if (!taken.includes(next)) return next;
  }
  return `${name} ${randomUUID().slice(0, 4)}`;
}
