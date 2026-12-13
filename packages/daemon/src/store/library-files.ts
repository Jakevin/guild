import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Bot, LibraryItem, LibraryKind, Room } from "@guild/protocol";
import { parseAgentFile } from "../agent-file.ts";
import { StoreError } from "../errors.ts";
import {
  listMemoryLog,
  restoreMemoryFile,
  snapshotMemoryFile,
  type MemoryLogEntry,
} from "../memory-log.ts";
import { slugify, uniqueSlug } from "./helpers.ts";

const MARKDOWN: Record<LibraryKind, string> = {
  souls: "SOUL.md",
  agents: "AGENTS.md",
  skills: "SKILL.md",
  positions: "POSITION.md",
  subagents: "SUBAGENT.toml",
};

export class LibraryFileStore {
  constructor(
    readonly dataDir: string,
    private readonly getRoom: (id: string) => Room | null,
  ) {
    mkdirSync(join(dataDir, "library", "souls"), { recursive: true });
    mkdirSync(join(dataDir, "library", "agents"), { recursive: true });
    mkdirSync(join(dataDir, "library", "skills"), { recursive: true });
    mkdirSync(join(dataDir, "library", "positions"), { recursive: true });
    mkdirSync(join(dataDir, "library", "subagents"), { recursive: true });
    mkdirSync(join(dataDir, "bots"), { recursive: true });
    mkdirSync(join(dataDir, "rooms"), { recursive: true });
  }

  listLibrary(kind: LibraryKind): LibraryItem[] {
    const root = join(this.dataDir, "library", kind);
    const ids = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    return ids
      .map((id) => this.readLibraryItem(kind, id))
      .filter((item): item is LibraryItem => item !== null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getLibrary(kind: LibraryKind, id: string): LibraryItem | null {
    return this.readLibraryItem(kind, id);
  }

  createLibrary(
    kind: LibraryKind,
    input: {
      name: string;
      body?: string;
      slug?: string;
      description?: string;
      tags?: string[];
    },
  ): LibraryItem {
    const name = input.name.trim();
    if (!name) {
      throw new StoreError(400, "name is required");
    }
    const id = randomUUID();
    const slug = uniqueSlug(
      input.slug?.trim() || slugify(name),
      this.listLibrary(kind).map((item) => item.slug),
    );
    let description = input.description;
    let displayName = name;
    const body = input.body ?? "";
    if (kind === "subagents" && !body.trim()) {
      throw new StoreError(400, "subagent TOML is required");
    }
    if (kind === "subagents" && body.trim()) {
      const parsed = parseAgentFile(body, slug);
      if (!description) description = parsed.description;
      if (parsed.name) displayName = parsed.name;
    }
    const item: LibraryItem = {
      id,
      slug,
      name: displayName,
      body,
      description,
      tags: input.tags,
      source: "user",
      createdAt: new Date().toISOString(),
    };
    this.writeLibraryItem(kind, item);
    return item;
  }

  patchLibrary(
    kind: "souls" | "agents" | "positions",
    id: string,
    draft: { name: string; body: string },
  ): void {
    const existing = this.getLibrary(kind, id);
    if (!existing) {
      throw new StoreError(400, `${kind} id does not exist`);
    }
    this.writeLibraryItem(kind, {
      ...existing,
      name: draft.name.trim() || existing.name,
      body: draft.body,
    });
  }

  resolveMarkdownRef(
    kind: "souls" | "agents" | "positions",
    existingId: string | undefined,
    draft: { name: string; body: string } | undefined,
  ): string {
    if (existingId) {
      if (!this.getLibrary(kind, existingId)) {
        throw new StoreError(400, `${kind} id does not exist`);
      }
      return existingId;
    }
    if (draft && draft.body.trim()) {
      const created = this.createLibrary(kind, {
        name: draft.name.trim() || kind,
        body: draft.body,
      });
      return created.id;
    }
    throw new StoreError(400, `${kind} markdown is required`);
  }

  readLibraryItem(kind: LibraryKind, id: string): LibraryItem | null {
    if (!id || /[\\/]/.test(id) || id === "." || id === "..") return null;
    try {
      const raw = readFileSync(
        join(this.dataDir, "library", kind, id, "item.json"),
        "utf8",
      );
      return JSON.parse(raw) as LibraryItem;
    } catch {
      return null;
    }
  }

  writeLibraryItem(kind: LibraryKind, item: LibraryItem): void {
    const dir = join(this.dataDir, "library", kind, item.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "item.json"), `${JSON.stringify(item, null, 2)}\n`);
    writeFileSync(join(dir, MARKDOWN[kind]), `${item.body}\n`);
  }

  listBots(): Bot[] {
    const root = join(this.dataDir, "bots");
    const ids = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    return ids
      .map((id) => this.readBot(id))
      .filter((bot): bot is Bot => bot !== null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  readBot(id: string): Bot | null {
    if (!id || /[\\/]/.test(id) || id === "." || id === "..") return null;
    try {
      const raw = readFileSync(join(this.dataDir, "bots", id, "bot.json"), "utf8");
      return JSON.parse(raw) as Bot;
    } catch {
      return null;
    }
  }

  writeBot(bot: Bot): void {
    const dir = join(this.dataDir, "bots", bot.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bot.json"), `${JSON.stringify(bot, null, 2)}\n`);
    writeFileSync(
      join(dir, "IDENTITY.md"),
      `# ${bot.name}\n\nhandle: @${bot.handle}\n\n${bot.oneLiner ?? ""}\n`,
    );
  }

  removeBotDir(botId: string): void {
    if (!botId || /[\\/]/.test(botId) || botId.includes("..")) {
      throw new StoreError(400, "bad bot id");
    }
    rmSync(join(this.dataDir, "bots", botId), { recursive: true, force: true });
  }

  ensureRoomDir(roomId: string): void {
    mkdirSync(join(this.dataDir, "rooms", roomId), { recursive: true });
  }

  removeRoomDir(roomId: string): void {
    if (!roomId || /[\\/]/.test(roomId) || roomId.includes("..")) {
      throw new StoreError(400, "bad room id");
    }
    rmSync(join(this.dataDir, "rooms", roomId), { recursive: true, force: true });
  }

  private retiredPath(): string {
    return join(this.dataDir, "retired.json");
  }

  readRetired(): Set<string> {
    try {
      const raw = JSON.parse(readFileSync(this.retiredPath(), "utf8")) as unknown;
      if (!Array.isArray(raw)) return new Set();
      return new Set(
        raw.filter((item): item is string => typeof item === "string" && item.trim() !== ""),
      );
    } catch {
      return new Set();
    }
  }

  private writeRetired(handles: Set<string>): void {
    writeFileSync(
      this.retiredPath(),
      `${JSON.stringify([...handles].sort(), null, 2)}\n`,
    );
  }

  markRetired(handle: string): void {
    const next = this.readRetired();
    next.add(handle);
    this.writeRetired(next);
  }

  clearRetired(handle: string): void {
    const next = this.readRetired();
    if (!next.has(handle)) return;
    next.delete(handle);
    this.writeRetired(next);
  }

  cronDeskDir(jobId: string): string {
    if (!jobId || /[\\/]/.test(jobId) || jobId.includes("..")) {
      throw new StoreError(400, "bad job id");
    }
    return join(this.dataDir, "cron", jobId);
  }

  private channelMdPath(roomId: string): string {
    const room = this.getRoom(roomId);
    if (room?.kind === "cron") {
      const jobId = roomId.replace(/^cron-/, "");
      return join(this.cronDeskDir(jobId), "CHANNEL.md");
    }
    return join(this.dataDir, "rooms", roomId, "CHANNEL.md");
  }

  readChannelMd(roomId: string): string {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    if (room.kind !== "channel" && room.kind !== "cron") {
      throw new StoreError(400, "Channel.md is only for channels");
    }
    const path = this.channelMdPath(roomId);
    if (!existsSync(path)) return "";
    return readFileSync(path, "utf8");
  }

  writeChannelMd(roomId: string, body: string): string {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    if (room.kind !== "channel" && room.kind !== "cron") {
      throw new StoreError(400, "Channel.md is only for channels");
    }
    const text = typeof body === "string" ? body : "";
    mkdirSync(dirname(this.channelMdPath(roomId)), { recursive: true });
    writeFileSync(this.channelMdPath(roomId), text);
    return text;
  }

  private botMemoryPath(botId: string): string {
    return join(this.dataDir, "bots", botId, "MEMORY.md");
  }

  private botMemoryLogDir(botId: string): string {
    return join(this.dataDir, "bots", botId, "memory-log");
  }

  readBotMemory(botId: string): string {
    if (!this.readBot(botId)) throw new StoreError(404, "bot not found");
    const path = this.botMemoryPath(botId);
    if (!existsSync(path)) return "";
    return readFileSync(path, "utf8");
  }

  writeBotMemory(botId: string, body: string): string {
    if (!this.readBot(botId)) throw new StoreError(404, "bot not found");
    const text = typeof body === "string" ? body : "";
    const path = this.botMemoryPath(botId);
    const prev = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (prev !== text) snapshotMemoryFile(path, this.botMemoryLogDir(botId));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return text;
  }

  listBotMemoryLog(botId: string): MemoryLogEntry[] {
    if (!this.readBot(botId)) throw new StoreError(404, "bot not found");
    return listMemoryLog(this.botMemoryLogDir(botId));
  }

  restoreBotMemory(botId: string, id: string): string {
    if (!this.readBot(botId)) throw new StoreError(404, "bot not found");
    try {
      return restoreMemoryFile(
        this.botMemoryPath(botId),
        this.botMemoryLogDir(botId),
        id,
      );
    } catch {
      throw new StoreError(404, "memory log not found");
    }
  }

  private channelMemoryPath(roomId: string): string {
    const room = this.getRoom(roomId);
    if (room?.kind === "cron") {
      const jobId = roomId.replace(/^cron-/, "");
      return join(this.cronDeskDir(jobId), "MEMORY.md");
    }
    return join(this.dataDir, "rooms", roomId, "MEMORY.md");
  }

  private channelMemoryLogDir(roomId: string): string {
    return join(dirname(this.channelMemoryPath(roomId)), "memory-log");
  }

  readChannelMemory(roomId: string): string {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    if (room.kind !== "channel" && room.kind !== "cron") {
      throw new StoreError(400, "Channel MEMORY.md is only for channels");
    }
    const path = this.channelMemoryPath(roomId);
    if (!existsSync(path)) return "";
    return readFileSync(path, "utf8");
  }

  writeChannelMemory(roomId: string, body: string): string {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    if (room.kind !== "channel" && room.kind !== "cron") {
      throw new StoreError(400, "Channel MEMORY.md is only for channels");
    }
    const text = typeof body === "string" ? body : "";
    const path = this.channelMemoryPath(roomId);
    const prev = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (prev !== text) snapshotMemoryFile(path, this.channelMemoryLogDir(roomId));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return text;
  }

  listChannelMemoryLog(roomId: string): MemoryLogEntry[] {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    if (room.kind !== "channel" && room.kind !== "cron") {
      throw new StoreError(400, "Channel MEMORY.md is only for channels");
    }
    return listMemoryLog(this.channelMemoryLogDir(roomId));
  }

  restoreChannelMemory(roomId: string, id: string): string {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    if (room.kind !== "channel" && room.kind !== "cron") {
      throw new StoreError(400, "Channel MEMORY.md is only for channels");
    }
    try {
      return restoreMemoryFile(
        this.channelMemoryPath(roomId),
        this.channelMemoryLogDir(roomId),
        id,
      );
    } catch {
      throw new StoreError(404, "memory log not found");
    }
  }
}
