import type { ChatAttachment, ChatPart } from "@guild/protocol";
import type { chatReply, ChatReply } from "../generate.ts";
import type { McpToolRef } from "../mcp.ts";

export type TurnComplete = {
  roomId: string;
  botId: string;
  userText: string;
  reply: string;
  parts?: ChatPart[];
};

export type HandlerExtras = {
  mcp?: boolean;
  oauth?: boolean;
  freebuff?: boolean;
  harvest?: boolean;
  mcpTools?: McpToolRef[] | Promise<McpToolRef[]>;
  onTurnComplete?: (turn: TurnComplete) => void;
  turn?: (input: Parameters<typeof chatReply>[0]) => Promise<ChatReply>;
  /** Bot ids the client already resolved from @mentions. */
  mentions?: string[];
  /** Hermes: cron child sessions cannot manage cron. */
  cronRun?: boolean;
  /** Isolated cron still reads this quest's Channel.md / MEMORY.md. */
  questRoomId?: string;
  /** Keep hop quote / 1:1 peer when retrying a bot bubble. */
  retryHop?: { replyTo?: string; peerId?: string };
};

export type MarkdownDraft = { name: string; body: string };

const ATTACH_TOKEN = /^\[[A-Za-z]+ #\d+\]$/;
const PREVIEW_RE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const PREVIEW_CAP = 100_000;

function parsePreview(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!value || value.length > PREVIEW_CAP) return undefined;
  if (!PREVIEW_RE.test(value)) return undefined;
  return value;
}

export function parseAttachments(raw: unknown): ChatAttachment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ChatAttachment[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const token = typeof rec.token === "string" ? rec.token.trim() : "";
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const body = typeof rec.body === "string" ? rec.body : "";
    if (!ATTACH_TOKEN.test(token) || !title) continue;
    const preview = parsePreview(rec.preview);
    out.push({
      token,
      title,
      body: body.slice(0, 48_000),
      ...(preview ? { preview } : {}),
    });
  }
  return out.length ? out : undefined;
}
