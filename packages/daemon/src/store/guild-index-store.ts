import type { Bot, Room } from "@guild/protocol";
import type { GuildDb } from "../db.ts";
import {
  dropHandle,
  dropRoom,
  followUpRoom,
  formatGuildIndex,
  recordNote,
  renameChannelLabel,
  renameHandle,
  reportNote,
  type GuildIndexNote,
} from "../guild-index.ts";
import { mentionedHandles } from "../mention.ts";
import { GUILD_INDEX_META } from "./helpers.ts";

export class GuildIndexStore {
  constructor(
    private readonly db: GuildDb,
    private readonly getRoom: (id: string) => Room | null,
    private readonly listBots: () => Bot[],
    private readonly getBot: (id: string) => Bot | null,
  ) {}

  private readGuildNotes(): GuildIndexNote[] {
    const raw = this.db.getMeta(GUILD_INDEX_META).trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is GuildIndexNote => {
        if (!item || typeof item !== "object") return false;
        const note = item as GuildIndexNote;
        return (
          typeof note.id === "string" &&
          typeof note.roomId === "string" &&
          typeof note.channel === "string" &&
          Array.isArray(note.handles) &&
          typeof note.task === "string" &&
          (note.status === "open" || note.status === "reported")
        );
      });
    } catch {
      return [];
    }
  }

  private writeGuildNotes(notes: GuildIndexNote[]): void {
    this.db.setMeta(GUILD_INDEX_META, JSON.stringify(notes));
  }

  /** Notes whose seats are still on that channel. */
  guildNotes(): GuildIndexNote[] {
    return this.readGuildNotes().filter((note) => {
      const room = this.getRoom(note.roomId);
      if (!room || room.kind !== "channel") return false;
      return note.handles.some((handle) => {
        const bot = this.listBots().find(
          (item) => item.handle.toLowerCase() === handle.toLowerCase(),
        );
        return Boolean(bot && room.memberIds.includes(bot.id));
      });
    });
  }

  guildIndexBlock(): string {
    return formatGuildIndex(this.guildNotes());
  }

  recordAssignment(input: {
    roomId: string;
    channel: string;
    handles: string[];
    task: string;
  }): void {
    this.writeGuildNotes(recordNote(this.readGuildNotes(), input));
  }

  noteSeatReport(roomId: string, botId: string, body: string): void {
    const handle = this.getBot(botId)?.handle;
    if (!handle) return;
    this.writeGuildNotes(reportNote(this.readGuildNotes(), roomId, handle, body));
  }

  /**
   * Follow-up in the guild master's whisper that names seats already on one quest.
   * Null when the text names nobody, a new seat, or two quests.
   */
  followUpTarget(
    text: string,
  ): { roomId: string; channel: string; handles: string[] } | null {
    const bots = this.listBots();
    const mentioned = mentionedHandles(
      text,
      bots.map((bot) => bot.handle),
    );
    const hit = followUpRoom(this.guildNotes(), mentioned, (roomId, handle) => {
      const room = this.getRoom(roomId);
      const bot = bots.find((item) => item.handle.toLowerCase() === handle);
      return Boolean(room && bot && room.memberIds.includes(bot.id));
    });
    if (!hit) return null;
    const room = this.getRoom(hit.roomId);
    if (!room || room.kind !== "channel") return null;
    return { roomId: room.id, channel: room.name, handles: hit.handles };
  }

  recallAssignment(id: string): string | null {
    const key = id.trim();
    const note = this.readGuildNotes().find((item) => item.id === key);
    if (!note) return null;
    const who = note.handles.map((handle) => `@${handle}`).join(" ");
    const conclusion = note.report
      ? `conclusion: ${note.report}`
      : "conclusion: not reported yet";
    return `${note.id} #${note.channel} ${who}\ntask: ${note.task}\n${conclusion}`;
  }

  dropHandle(handle: string): void {
    this.writeGuildNotes(dropHandle(this.readGuildNotes(), handle));
  }

  dropRoom(roomId: string): void {
    this.writeGuildNotes(dropRoom(this.readGuildNotes(), roomId));
  }

  renameHandle(from: string, to: string): void {
    this.writeGuildNotes(renameHandle(this.readGuildNotes(), from, to));
  }

  renameChannelLabel(roomId: string, name: string): void {
    this.writeGuildNotes(renameChannelLabel(this.readGuildNotes(), roomId, name));
  }
}
