import type { ChatMessage, ChatPart, Room } from "@guild/protocol";
import { StoreError } from "./errors.ts";
import { redactSecrets } from "./memory.ts";
import { uniqueChannelName } from "./store/helpers.ts";
import type { GuildStore } from "./store.ts";

export const HANDOFF_BRIEF_CAP = 3_500;
const DEFAULT_MAX_DECISIONS = 6;
const DEFAULT_MAX_TASKS = 8;
const DEFAULT_MAX_FILES = 20;
const MAX_ITEM_CHARS = 220;
const MAX_ROOM_NAME_CHARS = 48;

export type HandoffMessage = {
  id?: string;
  author: string;
  body: string;
  parts?: ChatPart[];
};

export type HandoffBriefOptions = {
  goal?: string;
  maxChars?: number;
  maxDecisions?: number;
  maxTasks?: number;
  maxFiles?: number;
  summarize?: (messages: HandoffMessage[]) => string;
};

export type CreateHandoffRoomOptions = Omit<HandoffBriefOptions, "summarize"> & {
  name?: string;
  copyChannelMd?: boolean;
  summarize?: (messages: HandoffMessage[]) => string | Promise<string>;
};

export type HandoffRoomResult = {
  room: Room;
  brief: string;
  seedMessage: ChatMessage;
  sourceRoomId: string;
};

const DECISION_CUE =
  /\b(?:decided|decision|chose|chosen|agreed|switched to|adopted|resolved|shipped|fixed|implemented|merged|committed|kept|will use|let's use|we will|we'll)\b|決定|採用|改用|選擇|已確認|完成|修復|保留|維持/i;

const OPEN_TASK_CUE =
  /^(?:TODO|FIXME|NEXT|OPEN|PENDING|ACTION|BLOCKED)\s*:|\b(?:need to|needs to|still need|remaining|next step|follow[- ]up|haven't|to do)\b|待辦|下一步|尚待|還沒|需要/i;

const UNCHECKED_BOX = /^[-*]\s*\[\s\]\s+(.+)$/;
const CHECKED_BOX = /^[-*]\s*\[[xX]\]\s+/;
const GREETING_ONLY =
  /^(?:hi|hello|hey|yo|ok|okay|thanks|thank you|continue|go|yes|no|早安|午安|晚安|嗨|你好|好|謝謝)[\s!！。.~…]*$/i;
const HANDOFF_CMD = /^\/handoff(?:\s|$)/i;

const FILE_EXT =
  "ts|tsx|js|jsx|mjs|cjs|json|jsonl|md|mdx|css|scss|html|yml|yaml|toml|sql|sh|py|rs|go|java|kt|swift|c|h|cc|cpp|txt|lock";
const FILE_PATH_RE = new RegExp(
  `(?:^|[\\s(\\[{\`"'])((?:\\.{0,2}\\/)?[A-Za-z0-9._-]+(?:\\/[A-Za-z0-9._-]+)*\\.(?:${FILE_EXT}))(?=$|[\\s)\\]}\`"',:;!?])`,
  "g",
);

function stripMarkdownFluff(text: string): string {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*]{3,}\s*$/gm, "")
    .replace(/(\*\*|__|\*|~~)/g, "")
    .replace(/`([^`]+)`/g, "$1");
}

function cleanLine(line: string): string {
  const stripped = stripMarkdownFluff(line)
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length <= MAX_ITEM_CHARS) return stripped;
  return `${stripped.slice(0, MAX_ITEM_CHARS - 1).trimEnd()}…`;
}

function capBrief(text: string, cap: number): string {
  const limit = Math.max(1, Math.floor(cap));
  const clean = redactSecrets(String(text || "").replace(/\r\n/g, "\n").trim());
  if (clean.length <= limit) return clean;
  const lines = clean.split("\n");
  const out: string[] = [];
  let len = 0;
  for (const line of lines) {
    const add = out.length ? line.length + 1 : line.length;
    if (len + add > limit - 1) break;
    out.push(line);
    len += add;
  }
  if (!out.length) return `${clean.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
  return `${out.join("\n").trimEnd()}…`;
}

function pushUnique(target: string[], value: string, max: number): void {
  if (!value || max <= 0) return;
  const key = value.toLowerCase();
  if (target.some((item) => item.toLowerCase() === key)) return;
  target.push(value);
  if (target.length > max) target.shift();
}

function extractFilePaths(messages: HandoffMessage[], max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const scan = (raw: string) => {
    const text = String(raw || "").replace(/https?:\/\/\S+/gi, " ");
    FILE_PATH_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FILE_PATH_RE.exec(text)) !== null) {
      const path = match[1].replace(/^\.\//, "");
      if (!path || path.includes("..")) continue;
      if (seen.has(path)) continue;
      seen.add(path);
      out.push(path);
      if (out.length >= max) return;
    }
  };
  for (const msg of messages) {
    if (out.length >= max) break;
    scan(String(msg.body || "").replace(/```[\s\S]*?```/g, " "));
    if (!msg.parts?.length) continue;
    for (const part of msg.parts) {
      if (out.length >= max) break;
      if (part.type === "tool" && part.detail) scan(part.detail);
    }
  }
  return out;
}

function extractGoal(messages: HandoffMessage[], explicit?: string): string {
  const override = explicit ? cleanLine(explicit) : "";
  if (override) return override;
  const users = messages.filter((msg) => msg.author === "you");
  for (let i = users.length - 1; i >= 0; i -= 1) {
    const raw = String(users[i].body || "").trim();
    if (!raw || HANDOFF_CMD.test(raw)) continue;
    const cleaned = cleanLine(raw);
    if (!cleaned || GREETING_ONLY.test(cleaned)) continue;
    return cleaned;
  }
  for (const msg of users) {
    const cleaned = cleanLine(msg.body);
    if (cleaned && !HANDOFF_CMD.test(cleaned)) return cleaned;
  }
  return "";
}

/**
 * Pure, deterministic context extractor for Amp-style clean `/handoff` rooms.
 * Strips raw markdown fluff, redacts secrets via `redactSecrets`, and caps cleanly.
 */
export function buildHandoffBrief(
  messages: HandoffMessage[],
  opts: HandoffBriefOptions = {},
): string {
  const maxChars = opts.maxChars ?? HANDOFF_BRIEF_CAP;
  const maxDecisions = opts.maxDecisions ?? DEFAULT_MAX_DECISIONS;
  const maxTasks = opts.maxTasks ?? DEFAULT_MAX_TASKS;
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;

  if (opts.summarize) {
    const custom = opts.summarize(messages);
    if (custom && custom.trim()) {
      return capBrief(custom, maxChars);
    }
  }

  const goal = extractGoal(messages, opts.goal);
  const decisions: string[] = [];
  const tasks: string[] = [];

  for (const msg of messages) {
    const withoutFences = String(msg.body || "").replace(/```[\s\S]*?```/g, "\n");
    for (const rawLine of withoutFences.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || CHECKED_BOX.test(trimmed) || HANDOFF_CMD.test(trimmed)) continue;
      const box = trimmed.match(UNCHECKED_BOX);
      if (box) {
        const cleaned = cleanLine(box[1]);
        if (cleaned) pushUnique(tasks, cleaned, maxTasks);
        continue;
      }
      const cleaned = cleanLine(trimmed);
      if (!cleaned || GREETING_ONLY.test(cleaned)) continue;
      if (OPEN_TASK_CUE.test(cleaned)) {
        pushUnique(tasks, cleaned, maxTasks);
      } else if (DECISION_CUE.test(cleaned)) {
        pushUnique(decisions, cleaned, maxDecisions);
      }
    }
  }

  const files = extractFilePaths(messages, maxFiles);
  const sections: string[] = ["# Handoff Brief"];

  if (goal) {
    sections.push(`## Active Goal\n${goal}`);
  }
  if (decisions.length) {
    sections.push(`## Recent Decisions\n${decisions.map((item) => `- ${item}`).join("\n")}`);
  }
  if (tasks.length) {
    sections.push(`## Open Tasks\n${tasks.map((item) => `- ${item}`).join("\n")}`);
  }
  if (files.length) {
    sections.push(`## Referenced Files\n${files.map((item) => `- ${item}`).join("\n")}`);
  }
  if (sections.length === 1) {
    sections.push("No prior context extracted.");
  }

  return capBrief(sections.join("\n\n"), maxChars);
}

function handoffRoomName(source: Room, requested?: string): string {
  const raw = String(requested || "").replace(/^#/, "").trim();
  const base = raw && raw !== "general" ? raw : `handoff-${source.name}`;
  const clipped = base.replace(/\s+/g, " ").trim().slice(0, MAX_ROOM_NAME_CHARS).trim();
  return clipped && clipped !== "general" ? clipped : "handoff";
}

/**
 * Create a clean child room seeded solely with the handoff brief (no stacked
 * lossy summaries or copied transcript). Explicit `mentions: []` avoids
 * triggering bots mentioned inside the quoted brief.
 */
export async function createHandoffRoom(
  store: GuildStore,
  sourceRoomId: string,
  opts: CreateHandoffRoomOptions = {},
): Promise<HandoffRoomResult> {
  const source = store.getRoom(sourceRoomId);
  if (!source) throw new StoreError(404, "room not found");
  const messages = store.listMessages(sourceRoomId);
  let customSummary = "";
  if (opts.summarize) {
    customSummary = String((await opts.summarize(messages)) || "");
  }
  const brief = buildHandoffBrief(messages, {
    goal: opts.goal,
    maxChars: opts.maxChars,
    maxDecisions: opts.maxDecisions,
    maxTasks: opts.maxTasks,
    maxFiles: opts.maxFiles,
    summarize: customSummary.trim() ? () => customSummary : undefined,
  });

  const taken = store.listChannels().map((room) => room.name);
  const name = uniqueChannelName(handoffRoomName(source, opts.name), taken);
  const room = store.createChannel(name);

  for (const botId of source.memberIds) {
    try {
      store.addMember(room.id, botId);
    } catch {
      /* skip retired/main bots or roster cap */
    }
  }
  if (opts.copyChannelMd) {
    const md = store.readChannelMd(sourceRoomId);
    if (md.trim()) store.writeChannelMd(room.id, md);
  }
  const seedMessage = store.appendMessage(
    room.id,
    "you",
    brief,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [],
  );
  return {
    room: store.getRoom(room.id) ?? room,
    brief,
    seedMessage,
    sourceRoomId,
  };
}
