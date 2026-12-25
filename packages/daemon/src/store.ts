import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Bot,
  ChatAttachment,
  ChatMessage,
  ChatPart,
  ChatUsage,
  LibraryItem,
  LibraryKind,
  ModelRef,
  Room,
} from "@guild/protocol";
import { DEFAULT_BOTS } from "./catalog/default-bots.ts";
import { CATALOG_SKILLS } from "./catalog/skills.ts";
import { CATALOG_SUBAGENTS } from "./catalog/subagents.ts";
import {
  closeGuildDb,
  openGuildDb,
  type CronJobRow,
  type CronRunRow,
  type GuildDb,
} from "./db.ts";
import { StoreError } from "./errors.ts";
import type { GuildIndexNote } from "./guild-index.ts";
import type { MemoryLogEntry } from "./memory-log.ts";
import {
  dismissAssign,
  mergeAssign,
  parseMentionIds,
  promoteAssign,
  sanitizeMentionIds,
  sanitizeWaves,
  withoutDeferredIds,
} from "./mention.ts";
import { GuildIndexStore } from "./store/guild-index-store.ts";
import {
  BARE_DM_PREFIX,
  BRANCH_CONTEXT_CAP,
  BRANCH_DEPTH_CAP,
  CHANNEL_ROSTER_CAP,
  GENERAL_CHANNEL_ID,
  MAIN_BOT_META,
  bareDmRoomId,
  clipBranchName,
  clipNavPreview,
  cloneBranchMessages,
  defaultDataDir,
  isBareDmId,
  isFailedAssistantReply,
  isGeneralChannel,
  normalizePortrait,
  slugify,
  uniqueChannelName,
  uniqueSlug,
} from "./store/helpers.ts";
import { LibraryFileStore } from "./store/library-files.ts";
import {
  LiveTurnRegistry,
  type InterruptedLiveTurn,
  type LiveStep,
  type LiveTrace,
  type LiveTurn,
} from "./store/live-turns.ts";
import type { TrajectoryDraft, TrajectoryEvent } from "./trajectory.ts";
import { parseUsageAnchor, type UsageAnchor } from "./usage-anchor.ts";

export {
  BARE_DM_PREFIX,
  BRANCH_CONTEXT_CAP,
  BRANCH_DEPTH_CAP,
  CHANNEL_ROSTER_CAP,
  StoreError,
  bareDmRoomId,
  clipNavPreview,
  defaultDataDir,
  isBareDmId,
  isFailedAssistantReply,
  isGeneralChannel,
  slugify,
  type InterruptedLiveTurn,
  type LiveStep,
  type LiveTrace,
  type LiveTurn,
};

export class GuildStore {
  private readonly db: GuildDb;
  private readonly live: LiveTurnRegistry;
  private readonly files: LibraryFileStore;
  private readonly index: GuildIndexStore;
  private closed = false;

  constructor(readonly dataDir: string) {
    this.db = openGuildDb(dataDir);
    this.live = new LiveTurnRegistry(
      (roomId) => {
        this.db.spillColdTrajectory(roomId);
      },
      {
        upsert: (roomId, botId, payloadJson, updatedAt) =>
          this.db.upsertLiveTurn(roomId, botId, payloadJson, updatedAt),
        delete: (roomId, botId) => this.db.deleteLiveTurn(roomId, botId),
        clearRoom: (roomId) => this.db.clearLiveTurns(roomId),
        listAll: () => this.db.listLiveTurnRows(),
      },
    );
    this.files = new LibraryFileStore(dataDir, (id) => this.getRoom(id));
    this.index = new GuildIndexStore(
      this.db,
      (id) => this.getRoom(id),
      () => this.listBots(),
      (id) => this.getBot(id),
    );
    this.db.importLegacyFiles(dataDir);
    this.seedCatalog();
    this.seedDefaultBots();
    this.ensureGeneralChannel();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    closeGuildDb(this.db);
  }

  private seedCatalog(): void {
    for (const skill of CATALOG_SKILLS) {
      const item: LibraryItem = {
        id: `catalog-${skill.slug}`,
        slug: skill.slug,
        name: skill.name,
        body: skill.body,
        description: skill.description,
        tags: skill.tags,
        source: "catalog",
        featured: skill.featured,
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      this.files.writeLibraryItem("skills", item);
    }
    for (const agent of CATALOG_SUBAGENTS) {
      const item: LibraryItem = {
        id: `catalog-subagent-${agent.slug}`,
        slug: agent.slug,
        name: agent.name,
        body: agent.body,
        description: agent.description,
        tags: agent.tags,
        source: "catalog",
        featured: agent.featured,
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      this.files.writeLibraryItem("subagents", item);
    }
  }

  private seedDefaultBots(): void {
    const skillBySlug = new Map(
      this.listLibrary("skills").map((item) => [item.slug, item.id]),
    );
    const existingByHandle = new Map(
      this.listBots().map((bot) => [bot.handle, bot]),
    );
    const retired = this.files.readRetired();
    for (const seed of DEFAULT_BOTS) {
      if (retired.has(seed.handle)) continue;
      const existing = existingByHandle.get(seed.handle);
      if (existing) {
        if (!existing.oneLiner) {
          this.files.writeBot({ ...existing, oneLiner: seed.oneLiner });
        }
        continue;
      }
      const soulId = `soul-${seed.handle}`;
      const agentId = `agent-${seed.handle}`;
      const positionId = `position-${seed.handle}`;
      if (!this.getLibrary("souls", soulId)) {
        this.files.writeLibraryItem("souls", {
          id: soulId,
          slug: `soul-${seed.handle}`,
          name: `${seed.name} · Soul`,
          body: seed.soul,
          source: "catalog",
          createdAt: "2026-01-01T00:00:00.000Z",
        });
      }
      if (!this.getLibrary("agents", agentId)) {
        this.files.writeLibraryItem("agents", {
          id: agentId,
          slug: `agent-${seed.handle}`,
          name: `${seed.name} · Agent`,
          body: seed.agent,
          source: "catalog",
          createdAt: "2026-01-01T00:00:00.000Z",
        });
      }
      if (!this.getLibrary("positions", positionId)) {
        this.files.writeLibraryItem("positions", {
          id: positionId,
          slug: `position-${seed.handle}`,
          name: seed.name,
          body: seed.position,
          source: "catalog",
          createdAt: "2026-01-01T00:00:00.000Z",
        });
      }
      const skillIds = seed.skillSlugs.map((slug) => {
        const id = skillBySlug.get(slug);
        if (!id) throw new Error(`missing catalog skill: ${slug}`);
        return id;
      });
      const bot: Bot = {
        id: `bot-${seed.handle}`,
        handle: seed.handle,
        name: seed.name,
        status: "bench",
        soulId,
        agentTemplateId: agentId,
        skillIds,
        defaultPositionId: positionId,
        oneLiner: seed.oneLiner,
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      this.files.writeBot(bot);
    }
  }

  listLibrary(kind: LibraryKind): LibraryItem[] {
    return this.files.listLibrary(kind);
  }

  getLibrary(kind: LibraryKind, id: string): LibraryItem | null {
    return this.files.getLibrary(kind, id);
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
    return this.files.createLibrary(kind, input);
  }

  setLiveTurn(roomId: string, turn: LiveTurn): void {
    this.live.setLiveTurn(roomId, turn);
  }

  clearLiveTurn(roomId: string): void {
    this.live.clearLiveTurn(roomId);
  }

  dropLiveBotTurn(roomId: string, botId: string): void {
    this.live.dropLiveBotTurn(roomId, botId);
  }

  getLiveTurn(roomId: string): LiveTurn | null {
    return this.live.getLiveTurn(roomId);
  }

  getLiveBotTurn(roomId: string, botId: string): LiveTurn | null {
    return this.live.getLiveBotTurn(roomId, botId);
  }

  listLiveRoomTurns(roomId: string): LiveTurn[] {
    return this.live.listLiveRoomTurns(roomId);
  }

  listLiveTurns(): { roomId: string; turn: LiveTurn }[] {
    return this.live.listLiveTurns();
  }

  listInterruptedLiveTurns(roomId?: string): InterruptedLiveTurn[] {
    return this.live.listInterruptedLiveTurns(roomId);
  }

  dismissInterruptedLiveTurn(roomId: string, botId: string): boolean {
    return this.live.dismissInterruptedLiveTurn(roomId, botId);
  }

  takeInterruptedLiveTurn(
    roomId: string,
    botId: string,
  ): InterruptedLiveTurn | null {
    return this.live.takeInterruptedLiveTurn(roomId, botId);
  }

  beginTurn(roomId: string, botIds: string[] = [""]): AbortSignal {
    return this.live.beginTurn(roomId, botIds);
  }

  armBotTurn(roomId: string, botId: string, parent: AbortSignal): AbortSignal {
    return this.live.armBotTurn(roomId, botId, parent);
  }

  adoptTurn(roomId: string, botId: string, signal: AbortSignal): void {
    this.live.adoptTurn(roomId, botId, signal);
  }

  abortTurn(roomId: string, botId?: string): boolean {
    return this.live.abortTurn(roomId, botId);
  }

  pauseTurn(roomId: string, botId?: string): boolean {
    return this.live.pauseTurn(roomId, botId);
  }

  endTurn(roomId: string, signal?: AbortSignal): void {
    this.live.endTurn(roomId, signal);
  }

  pushSteer(roomId: string, text: string, botId?: string): void {
    this.live.pushSteer(roomId, text, botId);
  }

  drainSteers(roomId: string, botId?: string): string[] {
    return this.live.drainSteers(roomId, botId);
  }

  peekSteers(roomId: string, botId?: string): string[] {
    return this.live.peekSteers(roomId, botId);
  }

  listBots(): Bot[] {
    return this.files.listBots();
  }

  createBot(input: {
    name: string;
    handle: string;
    oneLiner?: string;
    soulId?: string;
    agentTemplateId?: string;
    defaultPositionId?: string;
    soul?: { name: string; body: string };
    agent?: { name: string; body: string };
    position?: { name: string; body: string };
    skillIds: string[];
    model?: ModelRef | null;
  }): Bot {
    const name = input.name.trim();
    const handle = input.handle.trim().replace(/^@/, "");
    if (!name) throw new StoreError(400, "name is required");
    if (!handle) throw new StoreError(400, "handle is required");
    if (this.listBots().some((bot) => bot.handle === handle)) {
      throw new StoreError(409, `handle already taken: ${handle}`);
    }

    const soulId = this.files.resolveMarkdownRef("souls", input.soulId, input.soul);
    const agentTemplateId = this.files.resolveMarkdownRef(
      "agents",
      input.agentTemplateId,
      input.agent,
    );
    const defaultPositionId = this.files.resolveMarkdownRef(
      "positions",
      input.defaultPositionId,
      input.position,
    );

    if (input.skillIds.length === 0) {
      throw new StoreError(400, "at least one skill is required");
    }
    for (const skillId of input.skillIds) {
      if (!this.getLibrary("skills", skillId)) {
        throw new StoreError(400, `skillId does not exist: ${skillId}`);
      }
    }
    const id = randomUUID();
    const bot: Bot = {
      id,
      handle,
      name,
      status: "bench",
      soulId,
      agentTemplateId,
      skillIds: input.skillIds,
      defaultPositionId,
      oneLiner: input.oneLiner?.trim() || undefined,
      model: input.model ?? null,
      createdAt: new Date().toISOString(),
    };
    this.files.writeBot(bot);
    this.addMember(GENERAL_CHANNEL_ID, bot.id);
    this.files.clearRetired(handle);
    return bot;
  }

  deleteBot(id: string): { ok: true; id: string } {
    const bot = this.getBot(id);
    if (!bot) throw new StoreError(404, "bot not found");
    for (const roomId of this.live.activeBotRoomIds(id)) {
      this.abortTurn(roomId, id);
    }
    for (const channel of this.listChannels()) {
      if (!channel.memberIds.includes(id)) continue;
      this.writeRoom({
        ...channel,
        memberIds: channel.memberIds.filter((memberId) => memberId !== id),
      });
    }
    const dm = this.getRoom(`dm-${id}`);
    if (dm) this.removeRoomDir(dm.id);
    const bare = this.getRoom(bareDmRoomId(id));
    if (bare) this.removeRoomDir(bare.id);
    for (const peer of this.listPeers()) {
      if (peer.memberIds.includes(id)) this.removeRoomDir(peer.id);
    }
    this.files.removeBotDir(bot.id);
    this.files.markRetired(bot.handle);
    this.index.dropHandle(bot.handle);
    if (this.db.getMeta(MAIN_BOT_META) === id) this.db.deleteMeta(MAIN_BOT_META);
    return { ok: true, id: bot.id };
  }

  /** The guild master. Empty when unset or the seat is gone. */
  mainBotId(): string {
    const id = this.db.getMeta(MAIN_BOT_META).trim();
    if (!id || !this.getBot(id)) return "";
    return id;
  }

  isMainBot(id: string): boolean {
    return Boolean(id) && this.mainBotId() === id;
  }

  /** A former guild master is a normal seat again, so #general takes them back. */
  private seatOnGeneral(botId: string): void {
    if (!botId || !this.getBot(botId)) return;
    const room = this.getRoom(GENERAL_CHANNEL_ID);
    if (!room || room.memberIds.includes(botId)) return;
    this.writeRoom({ ...room, memberIds: [...room.memberIds, botId] });
  }

  /**
   * Mark one seat as guild master and pull it out of every channel roster.
   * The guild master runs the guild and is not a seat on a quest.
   */
  setMainBot(botId: string): Bot {
    const bot = this.getBot(botId);
    if (!bot) throw new StoreError(404, "bot not found");
    const prev = this.mainBotId();
    this.db.setMeta(MAIN_BOT_META, bot.id);
    for (const channel of this.listChannels()) {
      const memberIds = channel.memberIds.filter((id) => id !== bot.id);
      const assign = channel.assign
        ?.map((wave) => wave.filter((id) => id !== bot.id))
        .filter((wave) => wave.length > 0);
      const membersChanged = memberIds.length !== channel.memberIds.length;
      const assignChanged = Boolean(channel.assign?.some((wave) => wave.includes(bot.id)));
      if (!membersChanged && !assignChanged) continue;
      this.writeRoom({
        ...channel,
        memberIds,
        assign: assign?.length ? assign : undefined,
      });
    }
    if (prev && prev !== bot.id) this.seatOnGeneral(prev);
    return bot;
  }

  clearMainBot(): void {
    const prev = this.mainBotId();
    this.db.deleteMeta(MAIN_BOT_META);
    if (prev) this.seatOnGeneral(prev);
  }

  guildNotes(): GuildIndexNote[] {
    return this.index.guildNotes();
  }

  guildIndexBlock(): string {
    return this.index.guildIndexBlock();
  }

  recordAssignment(input: {
    roomId: string;
    channel: string;
    handles: string[];
    task: string;
  }): void {
    this.index.recordAssignment(input);
  }

  noteSeatReport(roomId: string, botId: string, body: string): void {
    this.index.noteSeatReport(roomId, botId, body);
  }

  followUpTarget(
    text: string,
  ): { roomId: string; channel: string; handles: string[] } | null {
    return this.index.followUpTarget(text);
  }

  recallAssignment(id: string): string | null {
    return this.index.recallAssignment(id);
  }

  deleteChannel(id: string): { ok: true; id: string } {
    const room = this.getRoom(id);
    if (!room) throw new StoreError(404, "channel not found");
    if (room.kind !== "channel") {
      throw new StoreError(400, "not a channel");
    }
    if (room.id === GENERAL_CHANNEL_ID || room.name === "general") {
      throw new StoreError(400, "cannot delete #general");
    }
    for (const child of this.listChannels().filter((item) => item.parentId === id)) {
      this.deleteChannel(child.id);
    }
    this.removeRoomDir(room.id);
    this.index.dropRoom(room.id);
    return { ok: true, id: room.id };
  }

  getBot(id: string): Bot | null {
    return this.files.readBot(id);
  }

  botDetail(id: string) {
    const bot = this.files.readBot(id);
    if (!bot) throw new StoreError(404, "bot not found");
    return {
      ...bot,
      soul: this.getLibrary("souls", bot.soulId),
      agent: this.getLibrary("agents", bot.agentTemplateId),
      position: this.getLibrary("positions", bot.defaultPositionId),
    };
  }

  updateBot(
    id: string,
    input: {
      name?: string;
      handle?: string;
      oneLiner?: string;
      portrait?: string | null;
      skillIds?: string[];
      soul?: { name: string; body: string };
      agent?: { name: string; body: string };
      position?: { name: string; body: string };
      model?: ModelRef | null;
    },
  ): Bot {
    const bot = this.files.readBot(id);
    if (!bot) throw new StoreError(404, "bot not found");
    const name = input.name?.trim() || bot.name;
    const handle = input.handle?.trim().replace(/^@/, "") || bot.handle;
    if (
      handle !== bot.handle &&
      this.listBots().some((other) => other.handle === handle)
    ) {
      throw new StoreError(409, `handle already taken: ${handle}`);
    }
    const skillIds = input.skillIds ?? bot.skillIds;
    if (skillIds.length === 0) {
      throw new StoreError(400, "at least one skill is required");
    }
    for (const skillId of skillIds) {
      if (!this.getLibrary("skills", skillId)) {
        throw new StoreError(400, `skillId does not exist: ${skillId}`);
      }
    }
    if (input.soul?.body.trim()) {
      this.files.patchLibrary("souls", bot.soulId, input.soul);
    }
    if (input.agent?.body.trim()) {
      this.files.patchLibrary("agents", bot.agentTemplateId, input.agent);
    }
    if (input.position?.body.trim()) {
      this.files.patchLibrary("positions", bot.defaultPositionId, input.position);
    }
    const next: Bot = {
      ...bot,
      name,
      handle,
      skillIds,
      oneLiner: input.oneLiner?.trim() || bot.oneLiner,
      portrait: Object.hasOwn(input, "portrait")
        ? normalizePortrait(input.portrait)
        : bot.portrait,
      model: Object.hasOwn(input, "model") ? input.model ?? null : bot.model,
    };
    this.files.writeBot(next);
    if (handle !== bot.handle) {
      this.index.renameHandle(bot.handle, handle);
    }
    return next;
  }

  private ensureGeneralChannel(): void {
    let room = this.getRoom(GENERAL_CHANNEL_ID);
    if (!room) {
      room = {
        id: GENERAL_CHANNEL_ID,
        kind: "channel",
        name: "general",
        memberIds: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      this.writeRoom(room);
      this.writeMessages(GENERAL_CHANNEL_ID, []);
    }
    this.syncGeneralMembers(room);
  }

  private syncGeneralMembers(room: Room): void {
    const main = this.mainBotId();
    const botIds = this.listBots()
      .map((bot) => bot.id)
      .filter((id) => id !== main);
    const same =
      botIds.length === room.memberIds.length &&
      botIds.every((id) => room.memberIds.includes(id));
    if (same) return;
    this.writeRoom({ ...room, memberIds: botIds });
  }

  listChannels(): Room[] {
    return this.listRooms().filter((room) => room.kind === "channel");
  }

  listAllRooms(): Room[] {
    return this.listRooms();
  }

  cronDeskDir(jobId: string): string {
    return this.files.cronDeskDir(jobId);
  }

  cronSessionRoomId(jobId: string): string {
    return `cron-${jobId}`;
  }

  ensureCronSession(jobId: string, name: string, memberIds: string[]): Room {
    const id = this.cronSessionRoomId(jobId);
    const existing = this.getRoom(id);
    const members = [...new Set(memberIds.filter(Boolean))];
    if (existing) {
      const same =
        existing.kind === "cron" &&
        existing.memberIds.length === members.length &&
        members.every((item) => existing.memberIds.includes(item));
      if (same && existing.name === name) return existing;
      const next = {
        ...existing,
        kind: "cron" as const,
        name,
        memberIds: members,
      };
      this.writeRoom(next);
      return next;
    }
    const room: Room = {
      id,
      kind: "cron",
      name,
      memberIds: members,
      createdAt: new Date().toISOString(),
    };
    this.writeRoom(room);
    this.writeMessages(id, []);
    mkdirSync(this.cronDeskDir(jobId), { recursive: true });
    return room;
  }

  deleteCronSession(jobId: string): void {
    const id = this.cronSessionRoomId(jobId);
    const room = this.getRoom(id);
    if (!room || room.kind !== "cron") return;
    this.removeRoomDir(id);
    rmSync(this.cronDeskDir(jobId), { recursive: true, force: true });
  }

  getRoom(id: string): Room | null {
    return this.db.getRoom(id);
  }

  assignList(roomId: string): string[][] {
    const room = this.getRoom(roomId);
    if (!room || room.kind !== "channel") return [];
    const members = new Set(room.memberIds);
    return sanitizeWaves(room.assign, this.listBots())
      .map((wave) => wave.filter((id) => members.has(id)))
      .filter((wave) => wave.length > 0);
  }

  enqueueAssign(roomId: string, incoming: string[][]): string[][] {
    const room = this.getRoom(roomId);
    if (!room || room.kind !== "channel") return [];
    const members = new Set(room.memberIds);
    const waves = incoming
      .map((wave) => wave.filter((id) => members.has(id)))
      .filter((wave) => wave.length > 0);
    const next = mergeAssign(this.assignList(roomId), waves);
    this.writeRoom({ ...room, assign: next.length ? next : undefined });
    return next;
  }

  completeAssign(roomId: string, botId: string): string[][] {
    const room = this.getRoom(roomId);
    if (!room || room.kind !== "channel") return [];
    const next = dismissAssign(this.assignList(roomId), botId);
    this.writeRoom({ ...room, assign: next.length ? next : undefined });
    return next;
  }

  promoteAssign(roomId: string, ids: string[]): string[][] {
    const room = this.getRoom(roomId);
    if (!room || room.kind !== "channel") return [];
    const next = promoteAssign(this.assignList(roomId), ids);
    this.writeRoom({ ...room, assign: next.length ? next : undefined });
    return next;
  }

  createChannel(name: string): Room {
    const trimmed = name.replace(/^#/, "").trim();
    if (!trimmed) {
      throw new StoreError(400, "channel name is required");
    }
    if (trimmed === "general") {
      throw new StoreError(400, "cannot create #general");
    }
    if (this.listChannels().some((room) => room.name === trimmed)) {
      throw new StoreError(409, `channel already exists: ${trimmed}`);
    }
    const slug = slugify(trimmed);
    const existingIds = this.listChannels().map((room) => room.id);
    const baseId =
      slug && slug !== "item" && slug !== "general"
        ? `channel-${slug}`
        : `channel-${randomUUID().slice(0, 8)}`;
    const room: Room = {
      id: uniqueSlug(baseId, existingIds),
      kind: "channel",
      name: trimmed,
      memberIds: [],
      createdAt: new Date().toISOString(),
    };
    this.writeRoom(room);
    this.writeMessages(room.id, []);
    return room;
  }

  createBranch(parentId: string, messageId: string, name?: string): Room {
    const parent = this.getRoom(parentId);
    if (!parent) throw new StoreError(404, "channel not found");
    if (parent.kind !== "channel") {
      throw new StoreError(400, "can only branch a channel");
    }
    const source = this.listMessages(parentId).find((item) => item.id === messageId);
    if (!source) throw new StoreError(404, "message not found");
    if (branchDepth(this, parent) >= BRANCH_DEPTH_CAP) {
      throw new StoreError(400, "too many nested branches");
    }
    const trimmed =
      String(name || "").replace(/^#/, "").trim() || clipBranchName(source.body);
    if (trimmed === "general") {
      throw new StoreError(400, "cannot create #general");
    }
    const taken = this.listChannels().map((room) => room.name);
    const uniqueName = uniqueChannelName(trimmed, taken);
    const existingIds = this.listChannels().map((room) => room.id);
    const slug = slugify(uniqueName);
    const baseId =
      slug && slug !== "item" && slug !== "general"
        ? `channel-${slug}`
        : `channel-${randomUUID().slice(0, 8)}`;
    const room: Room = {
      id: uniqueSlug(baseId, existingIds),
      kind: "channel",
      name: uniqueName,
      memberIds: [...parent.memberIds],
      createdAt: new Date().toISOString(),
      parentId: parent.id,
      branchFromId: source.id,
    };
    this.writeRoom(room);
    this.writeChannelMd(room.id, this.readChannelMd(parent.id));
    const history = this.listMessages(parent.id);
    const at = history.findIndex((item) => item.id === source.id);
    const from = Math.max(0, at + 1 - BRANCH_CONTEXT_CAP);
    const window = at < 0 ? [source] : history.slice(from, at + 1);
    this.writeMessages(room.id, cloneBranchMessages(window, room.id));
    return room;
  }

  renameChannel(id: string, name: string): Room {
    const trimmed = String(name || "").trim();
    if (!trimmed) throw new StoreError(400, "channel name is required");
    const room = this.getRoom(id);
    if (!room) throw new StoreError(404, "channel not found");
    if (room.kind !== "channel") {
      throw new StoreError(400, "not a channel");
    }
    if (room.id === GENERAL_CHANNEL_ID || room.name === "general") {
      throw new StoreError(400, "cannot rename #general");
    }
    if (trimmed === "general") {
      throw new StoreError(400, "cannot rename #general");
    }
    if (
      this.listChannels().some((other) => other.id !== room.id && other.name === trimmed)
    ) {
      throw new StoreError(409, `channel already exists: ${trimmed}`);
    }
    if (room.name === trimmed) return room;
    const next = { ...room, name: trimmed };
    this.writeRoom(next);
    this.index.renameChannelLabel(room.id, trimmed);
    return next;
  }

  openDm(botId: string): Room {
    const bot = this.getBot(botId);
    if (!bot) throw new StoreError(404, "bot not found");
    const id = `dm-${botId}`;
    const existing = this.getRoom(id);
    if (existing) return existing;
    const room: Room = {
      id,
      kind: "dm",
      name: bot.handle,
      memberIds: [botId],
      createdAt: new Date().toISOString(),
    };
    this.writeRoom(room);
    this.writeMessages(id, []);
    return room;
  }

  /** Wipe one 1:1 whisper log. The other whisper and MEMORY.md stay. */
  clearBareRoom(roomId: string): { ok: true; id: string } {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    const whisper =
      room.kind === "dm" && (roomId.startsWith("dm-") || isBareDmId(roomId));
    if (!whisper) throw new StoreError(400, "can only clear a whisper");
    this.abortTurn(roomId);
    this.db.clearRoomHistory(roomId);
    return { ok: true, id: roomId };
  }

  /** Whisper without MEMORY.md inject or harvest. Probes Soul / Agent / Position. */
  openBareDm(botId: string): Room {
    const bot = this.getBot(botId);
    if (!bot) throw new StoreError(404, "bot not found");
    const id = bareDmRoomId(botId);
    const existing = this.getRoom(id);
    if (existing) return existing;
    const room: Room = {
      id,
      kind: "dm",
      name: `@${bot.handle} · bare`,
      memberIds: [botId],
      createdAt: new Date().toISOString(),
    };
    this.writeRoom(room);
    this.writeMessages(id, []);
    return room;
  }

  /** Hermes-shaped bot-to-bot inbox. Pairwise, durable, inspectable. */
  static peerRoomId(a: string, b: string): string {
    const [x, y] = [a, b].slice().sort();
    return `peer-${x}-${y}`;
  }

  openPeer(a: string, b: string): Room {
    const left = this.getBot(a);
    const right = this.getBot(b);
    if (!left || !right) throw new StoreError(404, "bot not found");
    if (a === b) throw new StoreError(400, "peer needs two seats");
    const id = GuildStore.peerRoomId(a, b);
    const existing = this.getRoom(id);
    if (existing) return existing;
    const [first, second] = [left, right].sort((x, y) =>
      x.id < y.id ? -1 : 1,
    );
    const room: Room = {
      id,
      kind: "dm",
      name: `@${first.handle} ↔ @${second.handle}`,
      memberIds: [first.id, second.id],
      createdAt: new Date().toISOString(),
    };
    this.writeRoom(room);
    this.writeMessages(id, []);
    return room;
  }

  listPeers(): Room[] {
    return this.listRooms().filter(
      (room) => room.kind === "dm" && room.id.startsWith("peer-"),
    );
  }

  addMember(roomId: string, botId: string): Room {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "channel not found");
    if (room.kind !== "channel") {
      throw new StoreError(400, "can only add bots to a channel");
    }
    if (!this.getBot(botId)) throw new StoreError(400, "bot not found");
    if (this.isMainBot(botId)) {
      throw new StoreError(400, "公會會長不進據點編制。");
    }
    if (room.memberIds.includes(botId)) return room;
    if (
      !isGeneralChannel(room) &&
      room.memberIds.length >= CHANNEL_ROSTER_CAP
    ) {
      throw new StoreError(
        400,
        `這個據點最多 ${CHANNEL_ROSTER_CAP} 席。先移出一位，或改 @ 現有編制。`,
      );
    }
    const next = { ...room, memberIds: [...room.memberIds, botId] };
    this.writeRoom(next);
    return next;
  }

  removeMember(roomId: string, botId: string): Room {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "channel not found");
    if (room.kind !== "channel") {
      throw new StoreError(400, "can only remove bots from a channel");
    }
    if (room.id === GENERAL_CHANNEL_ID || room.name === "general") {
      throw new StoreError(400, "bots cannot leave #general");
    }
    const next = {
      ...room,
      memberIds: room.memberIds.filter((id) => id !== botId),
    };
    this.writeRoom(next);
    return next;
  }

  listMessages(roomId: string): ChatMessage[] {
    if (!this.getRoom(roomId)) throw new StoreError(404, "room not found");
    return this.db.listMessages(roomId);
  }

  lastMessageAt(roomId: string): string | undefined {
    return this.lastMessagePreview(roomId)?.createdAt;
  }

  lastMessagePreview(roomId: string): {
    author: string;
    body: string;
    createdAt: string;
  } | undefined {
    const message = this.db.peekLastMessage(roomId);
    if (!message) return undefined;
    return {
      author: message.author,
      body: clipNavPreview(message.body),
      createdAt: message.finishedAt || message.createdAt,
    };
  }

  listTrajectory(roomId: string): TrajectoryEvent[] {
    return this.db.listTrajectory(roomId);
  }

  appendTrajectory(roomId: string, drafts: TrajectoryDraft[]): TrajectoryEvent[] {
    if (!drafts.length) return [];
    if (!this.getRoom(roomId)) return [];
    return this.db.appendTrajectory(roomId, drafts);
  }

  appendMessage(
    roomId: string,
    author: "you" | string,
    body: string,
    parts?: ChatPart[],
    replyTo?: string,
    attachments?: ChatAttachment[],
    usage?: ChatUsage,
    steer?: boolean,
    steerBotId?: string,
    mentions?: string[],
  ): ChatMessage {
    const room = this.getRoom(roomId);
    if (!room) throw new StoreError(404, "room not found");
    const text = body.trim();
    if (!text) throw new StoreError(400, "message is required");
    const now = new Date().toISOString();
    const startedAt = author !== "you" ? usage?.startedAt : undefined;
    const bots = this.listBots();
    const mentionIds = withoutDeferredIds(
      (mentions !== undefined
        ? sanitizeMentionIds(mentions, bots)
        : parseMentionIds(text, bots, author === "you" ? "user" : "bot")
      ).filter((id) => id !== author),
      text,
      bots,
    );
    const message: ChatMessage = {
      id: randomUUID(),
      roomId,
      author,
      body: text,
      ...(parts && parts.length ? { parts } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(attachments && attachments.length ? { attachments } : {}),
      ...(usage ? { usage } : {}),
      createdAt: startedAt || now,
      ...(author !== "you" ? { finishedAt: now } : {}),
      ...(steer ? { steer: true } : {}),
      ...(steer && steerBotId ? { steerBotId } : {}),
      mentions: mentionIds,
    };
    this.db.appendMessage(message);
    return message;
  }

  updateMessage(
    roomId: string,
    messageId: string,
    body: string,
    mentions?: string[],
  ): ChatMessage {
    const text = body.trim();
    if (!text) throw new StoreError(400, "message is required");
    const bots = this.listBots();
    const mentionIds = withoutDeferredIds(
      mentions !== undefined
        ? sanitizeMentionIds(mentions, bots)
        : parseMentionIds(text, bots, "user"),
      text,
      bots,
    );
    const next = this.db.updateMessageBody(roomId, messageId, text, mentionIds);
    if (!next) throw new StoreError(404, "message not found");
    return next;
  }

  replaceMessage(
    roomId: string,
    messageId: string,
    body: string,
    parts?: ChatPart[],
    usage?: ChatUsage,
  ): ChatMessage {
    const text = body.trim();
    if (!text) throw new StoreError(400, "message is required");
    const now = new Date().toISOString();
    const current = this.listMessages(roomId).find((item) => item.id === messageId);
    const bots = this.listBots();
    const mentionIds = parseMentionIds(text, bots, "bot").filter(
      (id) => id !== current?.author,
    );
    const next = this.db.replaceMessage(roomId, messageId, {
      body: text,
      parts: parts && parts.length ? parts : undefined,
      usage,
      createdAt: usage?.startedAt || now,
      finishedAt: now,
      mentions: mentionIds,
    });
    if (!next) throw new StoreError(404, "message not found");
    return next;
  }

  dropLastFailedReply(roomId: string, botId: string): ChatMessage | null {
    if (!botId || !this.getRoom(roomId)) return null;
    const messages = this.listMessages(roomId);
    for (let i = messages.length - 1; i >= 0; i--) {
      const item = messages[i];
      if (item.author !== botId) continue;
      if (!isFailedAssistantReply(item.body)) return null;
      return this.db.deleteMessage(roomId, item.id);
    }
    return null;
  }

  deleteMessage(roomId: string, messageId: string): ChatMessage {
    if (!this.getRoom(roomId)) throw new StoreError(404, "room not found");
    const messages = this.listMessages(roomId);
    const current = messages.find((item) => item.id === messageId);
    if (!current) throw new StoreError(404, "message not found");
    if (current.author !== "you") {
      this.abortTurn(roomId, current.author);
    } else {
      const laterYou = messages.some(
        (item, index) =>
          index > messages.indexOf(current) && item.author === "you",
      );
      if (!laterYou) this.abortTurn(roomId);
    }
    const removed = this.db.deleteMessage(roomId, messageId);
    if (!removed) throw new StoreError(404, "message not found");
    return removed;
  }

  truncateAfter(roomId: string, messageId: string): ChatMessage[] {
    const kept = this.db.truncateAfter(roomId, messageId);
    if (!kept) throw new StoreError(404, "message not found");
    return kept;
  }

  private listRooms(): Room[] {
    return this.db.listRooms();
  }

  private writeRoom(room: Room): void {
    this.db.upsertRoom(room);
    this.files.ensureRoomDir(room.id);
  }

  private removeRoomDir(roomId: string): void {
    if (!roomId || /[\\/]/.test(roomId) || roomId.includes("..")) {
      throw new StoreError(400, "bad room id");
    }
    this.db.deleteRoom(roomId);
    this.files.removeRoomDir(roomId);
  }

  readChannelMd(roomId: string): string {
    return this.files.readChannelMd(roomId);
  }

  writeChannelMd(roomId: string, body: string): string {
    return this.files.writeChannelMd(roomId, body);
  }

  readBotMemory(botId: string): string {
    return this.files.readBotMemory(botId);
  }

  writeBotMemory(botId: string, body: string): string {
    return this.files.writeBotMemory(botId, body);
  }

  listBotMemoryLog(botId: string): MemoryLogEntry[] {
    return this.files.listBotMemoryLog(botId);
  }

  restoreBotMemory(botId: string, id: string): string {
    return this.files.restoreBotMemory(botId, id);
  }

  readChannelMemory(roomId: string): string {
    return this.files.readChannelMemory(roomId);
  }

  writeChannelMemory(roomId: string, body: string): string {
    return this.files.writeChannelMemory(roomId, body);
  }

  listChannelMemoryLog(roomId: string): MemoryLogEntry[] {
    return this.files.listChannelMemoryLog(roomId);
  }

  restoreChannelMemory(roomId: string, id: string): string {
    return this.files.restoreChannelMemory(roomId, id);
  }

  private writeMessages(roomId: string, messages: ChatMessage[]): void {
    this.db.replaceMessages(roomId, messages);
  }

  readCompact(roomId: string): {
    throughId: string;
    summary: string;
    updatedAt: string;
    messageCount: number;
    usageAnchor?: UsageAnchor | null;
  } | null {
    if (!this.getRoom(roomId)) throw new StoreError(404, "room not found");
    const row = this.db.readCompact(roomId);
    if (!row) return null;
    let usageAnchor: UsageAnchor | null = null;
    if (row.usageAnchor) {
      try {
        usageAnchor = parseUsageAnchor(JSON.parse(row.usageAnchor));
      } catch {
        usageAnchor = null;
      }
    }
    return { ...row, usageAnchor };
  }

  writeCompact(
    roomId: string,
    compact: {
      throughId: string;
      summary: string;
      updatedAt: string;
      messageCount: number;
      usageAnchor?: UsageAnchor | null;
    },
  ): void {
    if (!this.getRoom(roomId)) throw new StoreError(404, "room not found");
    this.db.writeCompact(roomId, {
      throughId: compact.throughId,
      summary: compact.summary,
      updatedAt: compact.updatedAt,
      messageCount: compact.messageCount,
      usageAnchor: compact.usageAnchor
        ? JSON.stringify(compact.usageAnchor)
        : null,
    });
  }

  listCronJobs(roomId?: string) {
    if (roomId && !this.getRoom(roomId)) throw new StoreError(404, "room not found");
    return this.db.listCronJobs(roomId);
  }

  getCronJob(id: string) {
    const job = this.db.getCronJob(id);
    if (!job) throw new StoreError(404, "cron job not found");
    return job;
  }

  writeCronJob(job: CronJobRow): void {
    if (!this.getRoom(job.roomId)) throw new StoreError(404, "room not found");
    if (!this.getBot(job.botId)) throw new StoreError(400, "bot not found");
    this.db.upsertCronJob(job);
  }

  deleteCronJob(id: string): boolean {
    return this.db.deleteCronJob(id);
  }

  listCronRuns(jobId: string) {
    this.getCronJob(jobId);
    return this.db.listCronRuns(jobId);
  }

  addCronRun(run: CronRunRow, keep = 50): void {
    this.getCronJob(run.jobId);
    this.db.insertCronRun(run);
    this.db.pruneCronRuns(run.jobId, keep);
  }
}

function branchDepth(store: GuildStore, room: Room): number {
  let depth = 0;
  let current: Room | null = room;
  const seen = new Set<string>();
  while (current?.parentId) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    depth += 1;
    current = store.getRoom(current.parentId);
    if (depth > 16) break;
  }
  return depth;
}
