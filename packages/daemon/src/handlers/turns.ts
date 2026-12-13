import type {
  ChatAttachment,
  ChatMessage,
  ChatPart,
} from "@guild/protocol";
import { toolArgDetail } from "../chat-parts.ts";
import { toHistoryItem, type HistoryItem } from "../compact.ts";
import {
  answerComputerGrant,
  pendingComputerGrant,
  waitComputerGrant,
} from "../computer-grant.ts";
import { StoreError } from "../errors.ts";
import { buildChatSystem, chatReply, type ChatReply } from "../generate.ts";
import { listHostSkills } from "../host-skills.ts";
import { listMcpToolRefs, type McpToolRef } from "../mcp.ts";
import { harvestBotMemory, harvestChannelMemory } from "../memory.ts";
import {
  assignmentFor,
  dismissAssign,
  isBroadcastMention,
  messageMentionIds,
  parseAssignmentWaves,
  parseMentionIds,
  sanitizeMentionIds,
} from "../mention.ts";
import { slashNames } from "../slash.ts";
import {
  CHANNEL_ROSTER_CAP,
  GuildStore,
  isBareDmId,
  type LiveStep,
  type LiveTurn,
} from "../store.ts";
import { listSpawnRefs } from "../subagent.ts";
import type {
  SkillRef,
  SubAgentRef,
  ToolProgress,
  ToolTrace,
} from "../tools.ts";
import {
  liveTrajectoryEvents,
  promoteSpawnEvent,
  synthesizeTrajectory,
  turnTrajectoryEvents,
  userTrajectoryEvent,
} from "../trajectory.ts";
import { channelMarkdownForRoom } from "./rooms.ts";
import { parseAttachments, type HandlerExtras } from "./types.ts";

/** A seat may speak twice in one turn so report-back can resume the assigner. */
const HANDOFF_SEAT_CAP = 2;

function peerHistoryFor(
  store: GuildStore,
  peerId: string,
  listenerId: string,
): HistoryItem[] {
  return store.listMessages(peerId).map((message) => {
    if (message.author === listenerId) return toHistoryItem(message);
    const from = store.getBot(message.author);
    const label = from ? `@${from.handle}` : message.author;
    return {
      author: "you" as const,
      body:
        message.author === "you"
          ? message.body
          : `（${label}）\n${message.body}`,
      ...(message.parts && message.parts.length ? { parts: message.parts } : {}),
    };
  });
}

function filePeerHandoff(
  store: GuildStore,
  fromId: string,
  toId: string,
  spec: string,
): { peerId: string; history: HistoryItem[] } {
  const peer = store.openPeer(fromId, toId);
  store.appendMessage(
    peer.id,
    fromId,
    spec,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [toId],
  );
  const history = peerHistoryFor(store, peer.id, toId);
  history.pop();
  return { peerId: peer.id, history };
}

/** What was just said this turn. The older quest log stays out of a hop. */
function thisTurnHistory(
  asked: string,
  fresh: ChatMessage[],
  bots: { id: string; handle: string }[],
): HistoryItem[] {
  const out: HistoryItem[] = [];
  const human = asked.trim();
  if (human) out.push({ author: "you", body: human });
  for (const reply of fresh) {
    const text = reply.body.trim();
    if (!text) continue;
    if (reply.author === "you") {
      out.push({ author: "you", body: text });
      continue;
    }
    const handle = bots.find((bot) => bot.id === reply.author)?.handle;
    const label = handle ? `@${handle}` : reply.author;
    out.push({ author: "you", body: `（${label}）\n${text}` });
  }
  return out;
}

function handoffTargets(
  store: GuildStore,
  memberIds: string[],
  replies: ChatMessage[],
  asked: string,
  _history: HistoryItem[],
  fresh: ChatMessage[],
): {
  botId: string;
  fromHandle: string;
  fromMessageId: string;
  peerId: string;
  asked: string;
  history: HistoryItem[];
}[] {
  const bots = store.listBots();
  const handles = bots.map((bot) => bot.handle);
  const tail = thisTurnHistory(asked, replies, bots);
  const spoke = new Map<string, number>();
  for (const row of replies) {
    spoke.set(row.author, (spoke.get(row.author) || 0) + 1);
  }
  const hops: {
    botId: string;
    fromHandle: string;
    fromMessageId: string;
    peerId: string;
    asked: string;
    history: HistoryItem[];
  }[] = [];
  const queued = new Set<string>();
  for (const reply of fresh) {
    if (isBroadcastMention(reply.body)) continue;
    const ids = messageMentionIds(reply, bots);
    if (!ids.length) continue;
    const from = bots.find((bot) => bot.id === reply.author);
    if (!from) continue;
    const fromHandle = from.handle;
    for (const bot of bots) {
      if (!ids.includes(bot.id)) continue;
      if (!memberIds.includes(bot.id)) continue;
      if (bot.id === reply.author) continue;
      if ((spoke.get(bot.id) || 0) >= HANDOFF_SEAT_CAP || queued.has(bot.id)) continue;
      queued.add(bot.id);
      const spec = assignmentFor(reply.body, bot.handle, handles);
      const filed = filePeerHandoff(store, from.id, bot.id, spec);
      hops.push({
        botId: bot.id,
        fromHandle,
        fromMessageId: reply.id,
        peerId: filed.peerId,
        asked: `（@${fromHandle} 交棒給 @${bot.handle}）\n${spec}`,
        history: [...tail, ...filed.history],
      });
    }
  }
  return hops;
}

function replyBots(
  store: GuildStore,
  memberIds: string[],
  userMessage: { author?: string; body: string; mentions?: string[] },
  extraBotId?: string,
): string[] {
  if (isBroadcastMention(userMessage.body)) return memberIds;
  const mentioned = new Set(
    messageMentionIds(
      { author: userMessage.author || "you", body: userMessage.body, mentions: userMessage.mentions },
      store.listBots(),
    ),
  );
  if (mentioned.size > 0) {
    return memberIds.filter((id) => mentioned.has(id));
  }
  if (extraBotId) return memberIds.filter((id) => id === extraBotId);
  if (memberIds.length === 1) return memberIds;
  return [];
}

function turnUserMessage(
  store: GuildStore,
  parent: ChatMessage | undefined,
  body: string,
): string {
  if (!parent || parent.author === "you") return body;
  const handle =
    store.listBots().find((bot) => bot.id === parent.author)?.handle ||
    parent.author;
  const preview = parent.body.replace(/\s+/g, " ").trim().slice(0, 240);
  return [
    `（回覆 @${handle}。只做下一句；引言裡的交棒已經發生過，不要再叫別人。）`,
    `> ${preview}`,
    body,
  ].join("\n");
}

function askedText(
  store: GuildStore,
  parent: ChatMessage | undefined,
  userMessage: { body: string; attachments?: ChatAttachment[] },
): string {
  const asked = turnUserMessage(store, parent, userMessage.body);
  const atts = userMessage.attachments;
  if (!atts?.length) return asked;
  const legend = atts
    .map((att) => `${att.token} ${att.title}\n${att.body}`.trim())
    .join("\n\n");
  return `附件：\n${legend}\n\n${asked}`;
}

/** Roster is staffed in the members panel. @handle never pulls a new seat. */
export function inviteMentionedBots(
  store: GuildStore,
  roomId: string,
  _userMessage?: { author?: string; body: string; mentions?: string[] },
): string[] {
  const room = store.getRoom(roomId);
  return room?.memberIds ?? [];
}

function staffedSkills(store: GuildStore, botId: string): SkillRef[] {
  const detail = store.botDetail(botId);
  return (detail.skillIds ?? [])
    .map((id) => store.getLibrary("skills", id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .map((item) => ({
      name: item.name,
      slug: item.slug,
      body: item.body,
      description: item.description,
    }));
}

function skillLookupKey(value: string): string {
  return value.trim().replace(/^\/+/, "").toLowerCase();
}

/** Skills named with `/slug` this turn, including host leftover not staffed on the bot. */
export function extraTurnSkills(store: GuildStore, text: string): SkillRef[] {
  const names = slashNames(text).slice(0, 8);
  if (!names.length) return [];
  const want = new Set(names);
  const out: SkillRef[] = [];
  const seen = new Set<string>();
  const push = (item: {
    name: string;
    slug: string;
    body: string;
    description?: string;
    path?: string;
  }) => {
    const slug = skillLookupKey(item.slug || item.name);
    const name = skillLookupKey(item.name);
    if (!want.has(slug) && !want.has(name)) return;
    if (seen.has(slug) || seen.has(name)) return;
    seen.add(slug);
    if (name) seen.add(name);
    out.push({
      name: item.name,
      slug: item.slug,
      body: item.body,
      description: item.description,
      path: item.path,
    });
  };
  for (const item of store.listLibrary("skills")) push(item);
  for (const item of listHostSkills()) push(item);
  return out;
}

export function extraTurnSubagents(
  text: string,
  agents: SubAgentRef[],
): SubAgentRef[] {
  const names = new Set(slashNames(text).map((name) => name.toLowerCase()));
  if (!names.size) return [];
  const out: SubAgentRef[] = [];
  const seen = new Set<string>();
  for (const item of agents) {
    const slug = skillLookupKey(item.slug || item.name);
    const name = skillLookupKey(item.name);
    if (!names.has(slug) && !names.has(name)) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push(item);
  }
  return out;
}

function mergeSkillRefs(staffed: SkillRef[], extra: SkillRef[]): SkillRef[] {
  const seen = new Set(
    staffed.map((item) => skillLookupKey(item.slug || item.name)),
  );
  const out = staffed.slice();
  for (const item of extra) {
    const key = skillLookupKey(item.slug || item.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** POST /channels/:id/messages and DM replies share this turn input. */
export function chatTurnForBot(
  store: GuildStore,
  roomId: string,
  botId: string,
  history: HistoryItem[] = [],
  userMessage = "",
  slashText?: string,
  questRoomId?: string,
) {
  const detail = store.botDetail(botId);
  const room = store.getRoom(roomId);
  const asked = slashText ?? userMessage;
  const subagents = listSpawnRefs(store.listLibrary("subagents"));
  const mdRoomId =
    questRoomId && store.getRoom(questRoomId)?.kind === "channel"
      ? questRoomId
      : roomId;
  const mdRoom = store.getRoom(mdRoomId);
  const rosterRoom =
    mdRoom?.kind === "channel" || mdRoom?.kind === "cron" ? mdRoom : room;
  const rosterHandles =
    rosterRoom && rosterRoom.kind !== "dm"
      ? [
          ...new Set(
            rosterRoom.memberIds
              .map((id) => store.getBot(id)?.handle?.trim())
              .filter((handle): handle is string => Boolean(handle)),
          ),
        ]
      : [];
  return {
    botName: detail.name,
    handle: detail.handle,
    soul: detail.soul?.body ?? "",
    agent: detail.agent?.body ?? "",
    position: detail.position?.body ?? "",
    history,
    userMessage,
    dataDir: store.dataDir,
    roomId,
    botId,
    model: detail.model ?? null,
    skills: mergeSkillRefs(
      staffedSkills(store, botId),
      extraTurnSkills(store, asked),
    ),
    subagents,
    wantSpawn: extraTurnSubagents(asked, subagents),
    channelMd: isBareDmId(roomId) ? "" : channelMarkdownForRoom(store, mdRoomId),
    botMemory: isBareDmId(roomId) ? "" : store.readBotMemory(botId),
    channelMemory:
      isBareDmId(roomId)
        ? ""
        : mdRoom?.kind === "channel" || mdRoom?.kind === "cron"
          ? store.readChannelMemory(mdRoomId)
          : "",
    whisper: room?.kind === "dm" || isBareDmId(roomId),
    bare: isBareDmId(roomId),
    main: store.isMainBot(botId),
    rosterHandles,
    guildIndex: store.isMainBot(botId) ? store.guildIndexBlock() : "",
    compact: store.readCompact(roomId),
    onCompact: (checkpoint: Parameters<GuildStore["writeCompact"]>[1]) =>
      store.writeCompact(roomId, checkpoint),
  };
}

export function chatTurnSystem(
  store: GuildStore,
  roomId: string,
  botId: string,
): string {
  return buildChatSystem(chatTurnForBot(store, roomId, botId));
}

function liveDetail(trace: ToolTrace): string {
  const args = trace.args || {};
  if (trace.name === "run") {
    return String(args.description || args.command || "")
      .replace(/\s+/g, " ")
      .trim();
  }
  if (trace.name === "skill") return String(args.name || "");
  if (trace.name === "image_gen") return String(args.prompt || "");
  if (trace.name === "tts") return String(args.text || "");
  if (trace.name === "spawn") {
    return String(
      args.title ||
        args.description ||
        args.profile ||
        args.name ||
        args.task ||
        args.prompt ||
        "",
    );
  }
  if (trace.name === "read_spawn") {
    return String(args.agent_id || args.id || "");
  }
  if (trace.name.startsWith("mcp__")) {
    return JSON.stringify(args).slice(0, 120);
  }
  const acted = toolArgDetail(trace.name, args);
  if (
    acted ||
    trace.name === "browser" ||
    trace.name === "computer" ||
    trace.name === "cronjob" ||
    trace.name === "write"
  ) {
    return acted.replace(/\s+/g, " ").trim();
  }
  return String(args.path || "");
}

const LIVE_TRACE_CAP = 100;
const LIVE_TRACE_TEXT = 4_000;
const LIVE_ARGS_CAP = 4_000;

function clipLiveArgs(args: Record<string, unknown>): Record<string, unknown> {
  try {
    const raw = JSON.stringify(args);
    if (!raw || raw.length <= LIVE_ARGS_CAP) return args;
    return { preview: raw.slice(0, LIVE_ARGS_CAP) };
  } catch {
    return {};
  }
}

function clipLiveTraces(traces: ToolTrace[] | undefined): LiveTurn["traces"] {
  return (traces || []).slice(-LIVE_TRACE_CAP).map((tr) => ({
    name: tr.name,
    args: clipLiveArgs(tr.args || {}),
    text: String(tr.text || "").slice(0, LIVE_TRACE_TEXT),
    isError: Boolean(tr.isError),
    running: tr.running,
  }));
}

function publicLiveTurn(live: LiveTurn): LiveTurn {
  return {
    botId: live.botId,
    thinking: live.thinking,
    steps: live.steps,
    startedAt: live.startedAt,
    ...(live.paused ? { paused: true } : {}),
    ...(live.messageId ? { messageId: live.messageId } : {}),
    ...(live.draft ? { draft: live.draft } : {}),
    ...(live.grant ? { grant: live.grant } : {}),
  };
}

export function toLiveTurn(botId: string, update: ToolProgress): LiveTurn {
  const thinking = (update.thinking || "").trim();
  const tools: LiveStep[] = (update.traces || []).map((tr) => ({
    name: tr.name,
    detail: liveDetail(tr).slice(0, 120),
    running: tr.running,
  }));
  const steps: LiveStep[] = [];
  if (thinking) {
    steps.push({
      name: "think",
      detail: thinking.split(/\n/)[0].replace(/\s+/g, " ").trim().slice(0, 120),
    });
  }
  steps.push(...tools.slice(thinking ? -4 : -5));
  const draft = (update.draft || "").trim();
  return {
    botId,
    thinking,
    steps,
    traces: clipLiveTraces(update.traces),
    ...(draft ? { draft } : {}),
  };
}

function liveTrajectoryForRoom(
  store: GuildStore,
  roomId: string,
  logged?: { seq: number; botId?: string; kind: string; ts: string }[],
) {
  const liveTurns = store.listLiveRoomTurns(roomId);
  if (!liveTurns.length) return [];
  const events = logged ?? store.listTrajectory(roomId);
  let seq = events.length ? events[events.length - 1].seq + 1 : 0;
  return liveTurns.flatMap((turn) => {
    const started = turn.startedAt ? Date.parse(turn.startedAt) : 0;
    const already = events.some(
      (event) =>
        event.botId === turn.botId &&
        event.kind === "assistant" &&
        (!started || Date.parse(event.ts) >= started),
    );
    if (already) return [];
    return liveTrajectoryEvents({
      botId: turn.botId,
      thinking: turn.thinking,
      traces: turn.traces,
      startedAt: turn.startedAt,
    }).map((draft) => ({ ...draft, seq: seq++, live: true as const }));
  });
}

export function getLiveTurn(store: GuildStore, roomId: string) {
  if (!store.getRoom(roomId)) throw new StoreError(404, "room not found");
  const decorate = (live: LiveTurn): LiveTurn => {
    const shown = publicLiveTurn(live);
    const pending = store.peekSteers(roomId, live.botId);
    if (!pending.length) return shown;
    const steers: LiveStep[] = pending.map((text) => ({
      name: "steer",
      detail: text.replace(/\s+/g, " ").trim().slice(0, 120),
      running: true,
    }));
    const rest = shown.steps.filter((step) => step.name !== "steer");
    return { ...shown, steps: [...steers, ...rest].slice(0, 5) };
  };
  const bots = store.listLiveRoomTurns(roomId).map(decorate);
  const live = bots[bots.length - 1] ?? {
    botId: "",
    thinking: "",
    steps: store.peekSteers(roomId).map((text) => ({
      name: "steer" as const,
      detail: text.replace(/\s+/g, " ").trim().slice(0, 120),
      running: true,
    })),
  };
  const room = store.getRoom(roomId);
  return {
    ...live,
    bots,
    traj: liveTrajectoryForRoom(store, roomId),
    ...(room?.kind === "channel" ? { assign: store.assignList(roomId) } : {}),
  };
}

export function abortLiveTurn(
  store: GuildStore,
  roomId: string,
  botId?: string,
) {
  if (!store.getRoom(roomId)) throw new StoreError(404, "room not found");
  const live = botId
    ? store.getLiveBotTurn(roomId, botId)
    : store.getLiveTurn(roomId);
  const had = store.abortTurn(roomId, botId);
  if (!live && !had) throw new StoreError(409, "no live turn");
  return { ok: true };
}

export function answerComputerUse(
  store: GuildStore,
  roomId: string,
  botId: string,
  allow: boolean,
) {
  if (!store.getRoom(roomId)) throw new StoreError(404, "room not found");
  if (!botId.trim()) throw new StoreError(400, "botId is required");
  const ok = answerComputerGrant(roomId, botId, allow, store.dataDir);
  if (!ok) throw new StoreError(409, "no computer grant pending");
  const live = store.getLiveBotTurn(roomId, botId);
  if (live) {
    store.setLiveTurn(roomId, {
      ...live,
      grant: pendingComputerGrant(roomId, botId) ? "computer" : undefined,
    });
  }
  return { ok: true, allowed: allow };
}

export function pauseLiveTurn(
  store: GuildStore,
  roomId: string,
  botId?: string,
) {
  if (!store.getRoom(roomId)) throw new StoreError(404, "room not found");
  const live = botId
    ? store.getLiveBotTurn(roomId, botId)
    : store.getLiveTurn(roomId);
  if (live?.paused) return { ok: true, paused: true as const };
  const had = store.pauseTurn(roomId, botId);
  if (!live && !had) throw new StoreError(409, "no live turn");
  return { ok: true, paused: true as const };
}

function resumeSteer(live: LiveTurn): string {
  const lines = [
    "Paused mid-turn so the user could switch models. Continue from here. Do not redo finished tools unless you need a different result.",
  ];
  const thinking = (live.thinking || "").trim();
  if (thinking) lines.push(`Thinking so far:\n${thinking.slice(0, 6000)}`);
  const tools = (live.traces || []).filter((tr) => tr.name && tr.name !== "think");
  if (tools.length) {
    lines.push(
      "Tools already run:\n" +
        tools
          .slice(-20)
          .map((tr) => {
            const bit = String(tr.text || "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 400);
            return `- ${tr.name}${bit ? `: ${bit}` : ""}`;
          })
          .join("\n"),
    );
  }
  return lines.join("\n\n");
}

export async function continueLiveTurn(
  store: GuildStore,
  roomId: string,
  botId: string,
  env: NodeJS.ProcessEnv = process.env,
  extras: HandlerExtras = {},
) {
  if (!store.getRoom(roomId)) throw new StoreError(404, "room not found");
  const id = botId.trim();
  if (!id) throw new StoreError(400, "botId is required");
  const live = store.getLiveBotTurn(roomId, id);
  if (!live?.paused) throw new StoreError(409, "no paused turn");
  const messages = store.listMessages(roomId);
  let userIndex = messages.length - 1;
  while (userIndex >= 0 && messages[userIndex].author !== "you") userIndex -= 1;
  if (userIndex < 0) throw new StoreError(400, "no user message to continue");
  const userMessage = messages[userIndex];
  const asked = live.asked?.trim() || userMessage.body.trim();
  if (!asked) throw new StoreError(409, "nothing to continue");
  const history = live.peerId
    ? peerHistoryFor(store, live.peerId, id)
    : messages.slice(0, userIndex).map(toHistoryItem);
  const parent = parentMessage(messages.slice(0, userIndex), userMessage.replyTo);
  const room = store.getRoom(roomId);
  store.setLiveTurn(roomId, { ...live, paused: false });
  store.pushSteer(roomId, resumeSteer(live), id);
  const replies = await generateReplies(
    store,
    roomId,
    room?.memberIds ?? [id],
    { ...userMessage, body: asked },
    history,
    id,
    env,
    parent,
    extras,
  );
  return {
    replies,
    ...(room?.kind === "channel" ? { assign: store.assignList(roomId) } : {}),
  };
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "name" in err &&
      (err as { name: string }).name === "AbortError",
  );
}

export function steerUserMessage(
  store: GuildStore,
  roomId: string,
  body: string,
  attachments?: ChatAttachment[],
  replyTo?: string,
  botId?: string,
) {
  if (!store.getRoom(roomId)) throw new StoreError(404, "room not found");
  const live = store.listLiveRoomTurns(roomId);
  if (!live.length) {
    throw new StoreError(409, "no live turn");
  }
  const packed = parseAttachments(attachments);
  const tokens = packed?.map((att) => att.token).join(" ") || "";
  const text = body.trim() || tokens;
  const parent = parentMessage(store.listMessages(roomId), replyTo);
  const message = store.appendMessage(
    roomId,
    "you",
    text,
    undefined,
    parent?.id,
    packed,
    undefined,
    true,
    botId,
  );
  try {
    store.appendTrajectory(roomId, [
      userTrajectoryEvent(message.id, message.body, message.createdAt),
    ]);
  } catch {
    /* ignore */
  }
  const asked = askedText(store, parent, message);
  if (botId && live.some((turn) => turn.botId === botId)) {
    store.pushSteer(roomId, asked, botId);
  } else {
    for (const turn of live) store.pushSteer(roomId, asked, turn.botId);
  }
  return { message };
}

async function generateReplies(
  store: GuildStore,
  roomId: string,
  memberIds: string[],
  userMessage: {
    id?: string;
    author?: string;
    body: string;
    attachments?: ChatAttachment[];
    mentions?: string[];
  },
  history: HistoryItem[],
  onlyBotId?: string,
  env: NodeJS.ProcessEnv = process.env,
  parent?: ChatMessage,
  extras: HandlerExtras = {},
) {
  const extraBotId = hasExplicitSummon(store, userMessage)
    ? undefined
    : followBotId(store, history, parent);
  const asked = askedText(store, parent, userMessage);
  const roomKind = store.getRoom(roomId)?.kind;
  const incoming =
    roomKind === "channel" && !onlyBotId
      ? parseAssignmentWaves(userMessage.body, store.listBots(), "user")
      : [];
  if (roomKind === "channel" && !onlyBotId) {
    store.enqueueAssign(roomId, incoming);
    if (incoming[0]?.length) store.promoteAssign(roomId, incoming[0]);
  }
  const explicit = incoming[0]?.filter((id) => memberIds.includes(id)) ?? [];
  const targets = onlyBotId
    ? [onlyBotId]
    : explicit.length
      ? explicit
      : replyBots(store, memberIds, userMessage, extraBotId);
  const replies: ChatMessage[] = [];
  const harvested: {
    handle: string;
    author: string;
    body: string;
    parts: ChatPart[];
  }[] = [];
  const signal = store.beginTurn(roomId, targets);
  const turnMessageId =
    targets
      .map((id) => store.getLiveBotTurn(roomId, id)?.messageId)
      .find((id): id is string => Boolean(id?.trim())) ||
    userMessage.id?.trim() ||
    undefined;
  plantLiveTurns(store, roomId, targets, memberIds, onlyBotId, turnMessageId);
  const mcpTools = await resolveMcpTools(store, extras);
  const speak = async (
    botId: string,
    turnAsked: string,
    turnHistory: HistoryItem[],
    hop?: { replyTo?: string; peerId?: string },
  ) => {
    if (!memberIds.includes(botId)) return;
    if (signal.aborted) return;
    const prev = store.getLiveBotTurn(roomId, botId);
    if (!prev || prev.paused) return;
    const startedAt = prev?.startedAt || new Date().toISOString();
    const peerId = hop?.peerId || prev?.peerId;
    store.dropLastFailedReply(roomId, botId);
    store.setLiveTurn(roomId, {
      botId,
      thinking: prev?.thinking || "",
      steps: prev?.steps || [],
      traces: prev?.traces,
      asked: turnAsked,
      startedAt,
      paused: false,
      messageId: prev?.messageId || turnMessageId,
      peerId,
    });
    const botSignal = store.armBotTurn(roomId, botId, signal);
    let generated;
    try {
      generated = await (extras.turn ?? chatReply)({
        ...chatTurnForBot(
          store,
          roomId,
          botId,
          turnHistory,
          turnAsked,
          userMessage.body,
          extras.questRoomId,
        ),
        env,
        signal: botSignal,
        mcpTools,
        ...(extras.cronRun ? { cronRun: true } : {}),
        ...(extras.cronRun
          ? {}
          : {
              askComputer: () =>
                waitComputerGrant({
                  dataDir: store.dataDir,
                  roomId,
                  botId,
                  signal: botSignal,
                  onWait: () => {
                    const prev = store.getLiveBotTurn(roomId, botId);
                    if (!prev) return;
                    store.setLiveTurn(roomId, { ...prev, grant: "computer" });
                  },
                }),
            }),
        onProgress: (update) => {
          const prev = store.getLiveBotTurn(roomId, botId);
          if (prev?.paused) return;
          const next = toLiveTurn(botId, update);
          const handoff = (prev?.steps || []).find((step) => step.name === "handoff");
          const pendingSteers = store.peekSteers(roomId, botId).map((text) => ({
            name: "steer" as const,
            detail: text.replace(/\s+/g, " ").trim().slice(0, 120),
            running: true,
          }));
          const keptSteer =
            pendingSteers.length > 0
              ? pendingSteers
              : (prev?.steps || []).filter((step) => step.name === "steer");
          const rest = next.steps.filter(
            (step) => step.name !== "handoff" && step.name !== "steer",
          );
          store.setLiveTurn(roomId, {
            ...next,
            asked: prev?.asked || turnAsked,
            startedAt: prev?.startedAt || startedAt,
            paused: false,
            messageId: prev?.messageId || turnMessageId,
            peerId: prev?.peerId || peerId,
            draft: next.draft || prev?.draft,
            grant: pendingComputerGrant(roomId, botId) ? "computer" : undefined,
            steps: [...(handoff ? [handoff] : []), ...keptSteer, ...rest].slice(0, 5),
          });
        },
        pullSteers: () => store.drainSteers(roomId, botId),
      });
    } catch (err) {
      if (isAbortError(err) || botSignal.aborted || signal.aborted) return;
      throw err;
    }
    const usage = { ...(generated.usage || {}), startedAt };
    const hopMentions = parseMentionIds(
      generated.body,
      store.listBots(),
      "bot",
    ).filter((id) => id !== botId);
    const reply = store.appendMessage(
      roomId,
      botId,
      generated.body,
      generated.parts,
      hop?.replyTo,
      undefined,
      usage,
      undefined,
      undefined,
      hopMentions,
    );
    if (peerId) {
      try {
        store.appendMessage(
          peerId,
          botId,
          generated.body,
          generated.parts,
          undefined,
          undefined,
          usage,
          undefined,
          undefined,
          hopMentions,
        );
      } catch {
        /* peer mirror is inspectable inbox, not the public reply */
      }
    }
    store.dropLiveBotTurn(roomId, botId);
    if (store.getRoom(roomId)?.kind === "channel") {
      store.noteSeatReport(roomId, botId, generated.body);
      store.completeAssign(roomId, botId);
      store.enqueueAssign(
        roomId,
        dismissAssign(
          parseAssignmentWaves(generated.body, store.listBots(), "bot"),
          botId,
        ),
      );
    }
    recordTurn(store, roomId, botId, generated, reply);
    replies.push(reply);
    extras.onTurnComplete?.({
      roomId,
      botId,
      userText: turnAsked,
      reply: generated.body,
      parts: generated.parts,
    });
    if (generated.source === "llm") {
      harvested.push({
        handle: store.getBot(botId)?.handle || botId,
        author: botId,
        body: generated.body,
        parts: generated.parts,
      });
      if (extras.harvest !== false && !isBareDmId(roomId)) {
        void harvestBotMemory({
          store,
          botId,
          userMessage: turnAsked,
          reply: generated.body,
          parts: generated.parts,
          env,
          prefer: store.getBot(botId)?.model ?? null,
        }).catch(() => {});
      }
    }
  };
  try {
    const handleList = store.listBots().map((bot) => bot.handle);
    await Promise.all(
      targets.map((botId) => {
        const handle = store.getBot(botId)?.handle || "";
        const body = assignmentFor(userMessage.body, handle, handleList);
        const turnAsked = askedText(store, parent, {
          body,
          attachments: userMessage.attachments,
        });
        return speak(
          botId,
          turnAsked,
          history,
          onlyBotId === botId ? extras.retryHop : undefined,
        );
      }),
    );
    let seen = 0;
    const roomForHops = store.getRoom(roomId);
    for (let wave = 0; wave < CHANNEL_ROSTER_CAP && !signal.aborted; wave++) {
      if (roomForHops?.kind !== "channel" && roomForHops?.kind !== "cron") break;
      const fresh = replies.slice(seen);
      seen = replies.length;
      const hops = handoffTargets(store, memberIds, replies, asked, history, fresh);
      if (!hops.length) break;
      const hopAt = new Date().toISOString();
      for (const hop of hops) {
        store.adoptTurn(roomId, hop.botId, signal);
        store.setLiveTurn(roomId, {
          botId: hop.botId,
          thinking: "",
          steps: [
            {
              name: "handoff",
              detail: `@${hop.fromHandle}`,
              running: true,
            },
          ],
          startedAt: hopAt,
          messageId: turnMessageId,
          peerId: hop.peerId,
        });
      }
      await Promise.all(
        hops.map((hop) =>
          speak(hop.botId, hop.asked, hop.history, {
            replyTo: hop.fromMessageId,
            peerId: hop.peerId,
          }),
        ),
      );
    }
    const room = store.getRoom(roomId);
    if (
      (room?.kind === "channel" || room?.kind === "cron") &&
      harvested.length &&
      extras.harvest !== false
    ) {
      await harvestChannelMemory({
        store,
        roomId,
        userMessage: asked,
        replies: harvested,
        parts: harvested.flatMap((item) => item.parts),
        env,
        prefer: store.getBot(harvested[0].author)?.model ?? null,
      }).catch(() => {});
    }
    return replies;
  } finally {
    store.endTurn(roomId, signal);
  }
}

function recordTurn(
  store: GuildStore,
  roomId: string,
  botId: string,
  generated: ChatReply,
  reply: ChatMessage,
) {
  try {
    store.appendTrajectory(
      roomId,
      turnTrajectoryEvents({
        turnId: reply.id,
        botId,
        ts: reply.createdAt,
        system: generated.system,
        channelMd: channelMarkdownForRoom(store, roomId),
        model: generated.model,
        thinking: generated.thinking,
        traces: generated.traces,
        text: generated.body,
        source: generated.source,
      }),
    );
  } catch {
    /* trajectory must never break chat */
  }
}

export function listRoomTrajectory(store: GuildStore, roomId: string) {
  if (!store.getRoom(roomId)) throw new StoreError(404, "room not found");
  const logged = store.listTrajectory(roomId);
  const base = logged.length
    ? { source: "log" as const, events: logged }
    : {
        source: "derived" as const,
        events: synthesizeTrajectory(store.listMessages(roomId)),
      };
  const extra = liveTrajectoryForRoom(store, roomId, base.events);
  const open = store.listLiveRoomTurns(roomId).some((turn) => {
    const started = turn.startedAt ? Date.parse(turn.startedAt) : 0;
    return !base.events.some(
      (event) =>
        event.botId === turn.botId &&
        event.kind === "assistant" &&
        (!started || Date.parse(event.ts) >= started),
    );
  });
  return {
    ...base,
    events: base.events.map(promoteSpawnEvent).concat(extra),
    live: extra.length > 0 || open,
  };
}

function parentMessage(
  messages: ChatMessage[],
  replyTo?: string,
): ChatMessage | undefined {
  const id = replyTo?.trim();
  if (!id) return undefined;
  return messages.find((item) => item.id === id);
}

function lastBotSpeaker(
  store: GuildStore,
  messages: { author: string }[],
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const author = messages[i].author;
    if (author && author !== "you" && store.getBot(author)) return author;
  }
  return undefined;
}

function plantLiveTurns(
  store: GuildStore,
  roomId: string,
  botIds: string[],
  memberIds: string[],
  _onlyBotId?: string,
  messageId?: string,
): string {
  const startedAt = new Date().toISOString();
  for (const botId of botIds) {
    if (!botId) continue;
    if (!memberIds.includes(botId)) continue;
    store.dropLastFailedReply(roomId, botId);
    const prev = store.getLiveBotTurn(roomId, botId);
    store.setLiveTurn(roomId, {
      botId,
      thinking: prev?.thinking || "",
      steps: prev?.steps || [],
      traces: prev?.traces,
      asked: prev?.asked,
      startedAt: prev?.startedAt || startedAt,
      paused: false,
      messageId: prev?.messageId || messageId,
      peerId: prev?.peerId,
    });
  }
  return startedAt;
}

async function resolveMcpTools(
  store: GuildStore,
  extras: HandlerExtras,
): Promise<McpToolRef[]> {
  if (extras.mcp === false) return [];
  if (extras.mcpTools !== undefined) return extras.mcpTools;
  return listMcpToolRefs(store.dataDir);
}

function followBotId(
  store: GuildStore,
  messages: { author: string }[],
  parent?: ChatMessage,
): string | undefined {
  if (parent && parent.author !== "you" && store.getBot(parent.author)) {
    return parent.author;
  }
  return lastBotSpeaker(store, messages);
}

/** Reply-to-a-bot locks that seat. Client assigneeId cannot steal it unless the new text @mentions someone. */
function exclusiveReplyBot(
  store: GuildStore,
  userMessage: { author?: string; body: string; mentions?: string[] },
  parent: ChatMessage | undefined,
  assignee?: string,
): string | undefined {
  if (hasExplicitSummon(store, userMessage)) return assignee || undefined;
  if (parent && parent.author !== "you" && store.getBot(parent.author)) {
    return parent.author;
  }
  return assignee || undefined;
}

function hasExplicitSummon(
  store: GuildStore,
  userMessage: { author?: string; body: string; mentions?: string[] },
): boolean {
  if (isBroadcastMention(userMessage.body)) return true;
  return (
    messageMentionIds(
      {
        author: userMessage.author || "you",
        body: userMessage.body,
        mentions: userMessage.mentions,
      },
      store.listBots(),
    ).length > 0
  );
}

function inviteAssignee(
  store: GuildStore,
  roomId: string,
  assigneeId: string,
): string[] {
  const room = store.getRoom(roomId);
  if (!room) return [];
  if (room.kind !== "channel") return room.memberIds;
  if (!store.getBot(assigneeId)) {
    throw new StoreError(400, "assignee does not exist");
  }
  return room.memberIds;
}

export async function postUserMessage(
  store: GuildStore,
  roomId: string,
  body: string,
  env: NodeJS.ProcessEnv = process.env,
  replyTo?: string,
  attachments?: ChatAttachment[],
  assigneeId?: string,
  extras: HandlerExtras = {},
) {
  const room = store.getRoom(roomId);
  if (!room) throw new StoreError(404, "room not found");
  const previous = store.listMessages(roomId);
  const parent = parentMessage(previous, replyTo);
  const packed = parseAttachments(attachments);
  const tokens = packed?.map((att) => att.token).join(" ") || "";
  const text = body.trim() || tokens;
  const bots = store.listBots();
  const mentions =
    extras.mentions !== undefined
      ? sanitizeMentionIds(extras.mentions, bots)
      : parseMentionIds(text, bots, "user");
  const message = store.appendMessage(
    roomId,
    "you",
    text,
    undefined,
    parent ? parent.id : undefined,
    packed,
    undefined,
    undefined,
    undefined,
    mentions,
  );
  try {
    store.appendTrajectory(roomId, [
      userTrajectoryEvent(message.id, message.body, message.createdAt),
    ]);
  } catch {
    /* ignore */
  }
  const mainId = store.mainBotId();
  let masterDecides = false;
  if (room.kind === "dm" && mainId && room.id === `dm-${mainId}`) {
    const target = store.followUpTarget(text);
    if (target) {
      const wake = `@${target.handles.join(" @")}`;
      const handed = `${text}\n\n${wake}`;
      await postUserMessage(
        store,
        target.roomId,
        handed,
        env,
        undefined,
        undefined,
        undefined,
        { ...extras, mentions: undefined },
      );
      const reply = store.appendMessage(
        roomId,
        mainId,
        `已送到 #${target.channel}，@${target.handles.join(" @")} 接著做。`,
      );
      return { message, replies: [reply] };
    }
    masterDecides = true;
  }
  const history = previous.map(toHistoryItem);
  const assignee = assigneeId?.trim();
  const only = masterDecides
    ? mainId
    : exclusiveReplyBot(store, message, parent, assignee);
  const memberIds = only
    ? inviteAssignee(store, roomId, only)
    : inviteMentionedBots(store, roomId, message);
  const replies = await generateReplies(
    store,
    roomId,
    memberIds,
    message,
    history,
    only || undefined,
    env,
    parent,
    extras,
  );
  return {
    message,
    replies,
    ...(room.kind === "channel" ? { assign: store.assignList(roomId) } : {}),
  };
}

export async function retryMessage(
  store: GuildStore,
  roomId: string,
  messageId: string,
  body?: string,
  env: NodeJS.ProcessEnv = process.env,
  assigneeId?: string,
  extras: HandlerExtras = {},
) {
  const room = store.getRoom(roomId);
  if (!room) throw new StoreError(404, "room not found");
  const messages = store.listMessages(roomId);
  const index = messages.findIndex((item) => item.id === messageId);
  if (index < 0) throw new StoreError(404, "message not found");
  const current = messages[index];

  if (current.author === "you") {
    const bots = store.listBots();
    const mentions =
      extras.mentions !== undefined
        ? sanitizeMentionIds(extras.mentions, bots)
        : undefined;
    const message =
      typeof body === "string" && body.trim()
        ? store.updateMessage(roomId, messageId, body, mentions)
        : current;
    store.truncateAfter(roomId, messageId);
    const kept = store.listMessages(roomId);
    const history = kept.slice(0, -1).map(toHistoryItem);
    const parent = parentMessage(kept.slice(0, -1), message.replyTo);
    const assignee = assigneeId?.trim();
    const only = exclusiveReplyBot(store, message, parent, assignee);
    const memberIds = only
      ? inviteAssignee(store, roomId, only)
      : inviteMentionedBots(store, roomId, message);
    const replies = await generateReplies(
      store,
      roomId,
      memberIds,
      message,
      history,
      only || undefined,
      env,
      parent,
      extras,
    );
    return {
      message,
      replies,
      ...(room.kind === "channel" ? { assign: store.assignList(roomId) } : {}),
    };
  }

  let userIndex = index - 1;
  while (userIndex >= 0 && messages[userIndex].author !== "you") userIndex -= 1;
  if (userIndex < 0) throw new StoreError(400, "no user message to retry");
  const userMessage = messages[userIndex];
  const history = messages.slice(0, userIndex).map(toHistoryItem);
  const author = current.author;
  const replyTo = current.replyTo;
  store.truncateAfter(roomId, messages[index - 1].id);
  const parent = parentMessage(
    messages.slice(0, userIndex),
    userMessage.replyTo,
  );
  let peerId: string | undefined;
  if (replyTo) {
    const from = messages.find((item) => item.id === replyTo);
    if (from && from.author !== "you" && store.getBot(from.author)) {
      const id = GuildStore.peerRoomId(author, from.author);
      if (store.getRoom(id)) peerId = id;
    }
  }
  const replies = await generateReplies(
    store,
    roomId,
    inviteAssignee(store, roomId, author),
    userMessage,
    history,
    author,
    env,
    parent,
    {
      ...extras,
      retryHop: replyTo || peerId ? { replyTo, peerId } : undefined,
    },
  );
  return {
    message: userMessage,
    replies,
    ...(room.kind === "channel" ? { assign: store.assignList(roomId) } : {}),
  };
}
