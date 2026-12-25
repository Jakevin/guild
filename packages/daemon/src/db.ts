import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ChatAttachment,
  ChatMessage,
  ChatPart,
  ChatUsage,
  Room,
} from "@guild/protocol";
import type { TrajectoryDraft, TrajectoryEvent } from "./trajectory.ts";

export const GUILD_DB_FILE = "guild.sqlite";
/** Per-room hot window in SQLite. Older rows spill to rooms/<id>/trajectory.jsonl. */
export const TRAJECTORY_HOT_CAP = 1000;
/** Bump when this guildd writes a shape an older guildd cannot read. */
export const SCHEMA_VERSION = "2";

/** Numeric view of a `meta.schema` value. Missing/garbage = 0 (migrate). */
function schemaVersionOf(raw: unknown): number {
  const value = Number(typeof raw === "string" ? raw.trim() : raw);
  return Number.isFinite(value) ? value : 0;
}
const WAREHOUSE_TAIL = 1024 * 1024;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('channel', 'dm', 'cron')),
  name TEXT NOT NULL,
  member_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  parent_id TEXT,
  branch_from_id TEXT,
  assign TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  parts TEXT,
  reply_to TEXT,
  attachments TEXT,
  usage TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  steer INTEGER NOT NULL DEFAULT 0,
  steer_bot_id TEXT,
  mentions TEXT,
  UNIQUE (room_id, seq)
);

CREATE INDEX IF NOT EXISTS messages_room_seq ON messages(room_id, seq);

CREATE TABLE IF NOT EXISTS trajectory (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  bot_id TEXT,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload TEXT,
  result TEXT,
  duration_ms INTEGER,
  is_error INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, seq)
);

CREATE TABLE IF NOT EXISTS compact (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  through_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  usage_anchor TEXT
);

CREATE TABLE IF NOT EXISTS cron_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('once', 'every', 'cron')),
  every_ms INTEGER,
  cron_expr TEXT,
  at_ms INTEGER,
  next_run_at TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  scope TEXT NOT NULL DEFAULT 'channel' CHECK (scope IN ('channel', 'bot')),
  delivery TEXT NOT NULL DEFAULT 'hall' CHECK (delivery IN ('hall', 'sheet')),
  session_room_id TEXT
);

CREATE INDEX IF NOT EXISTS cron_jobs_next ON cron_jobs(paused, next_run_at);

CREATE TABLE IF NOT EXISTS cron_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES cron_jobs(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  error TEXT
);

CREATE INDEX IF NOT EXISTS cron_runs_job ON cron_runs(job_id, started_at DESC);

CREATE TABLE IF NOT EXISTS live_turns (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (room_id, bot_id)
);
`;

type CompactRow = {
  throughId: string;
  summary: string;
  updatedAt: string;
  messageCount: number;
  usageAnchor?: string | null;
};

export type CronScope = "channel" | "bot";
export type CronDelivery = "hall" | "sheet";

export type CronJobRow = {
  id: string;
  name: string;
  roomId: string;
  botId: string;
  prompt: string;
  schedule: string;
  kind: "once" | "every" | "cron";
  everyMs?: number;
  cronExpr?: string;
  atMs?: number;
  nextRunAt: string;
  paused: boolean;
  createdAt: string;
  lastRunAt?: string;
  lastStatus?: string;
  lastError?: string;
  scope: CronScope;
  delivery: CronDelivery;
  sessionRoomId?: string;
};

export type CronRunRow = {
  id: string;
  jobId: string;
  startedAt: string;
  finishedAt?: string;
  status: "ok" | "failed" | "skipped";
  error?: string;
};

function cronRunFromRow(row: Record<string, unknown>): CronRunRow {
  const status = asString(row.status);
  const run: CronRunRow = {
    id: asString(row.id),
    jobId: asString(row.job_id),
    startedAt: asString(row.started_at),
    status: status === "failed" || status === "skipped" ? status : "ok",
  };
  const finished = asString(row.finished_at);
  if (finished) run.finishedAt = finished;
  const error = asString(row.error);
  if (error) run.error = error;
  return run;
}

function cronJobFromRow(row: Record<string, unknown>): CronJobRow {
  const rawKind = asString(row.kind);
  const job: CronJobRow = {
    id: asString(row.id),
    name: asString(row.name),
    roomId: asString(row.room_id),
    botId: asString(row.bot_id),
    prompt: asString(row.prompt),
    schedule: asString(row.schedule),
    kind: rawKind === "once" || rawKind === "cron" ? rawKind : "every",
    nextRunAt: asString(row.next_run_at),
    paused: asNumber(row.paused) === 1,
    createdAt: asString(row.created_at),
    scope: asString(row.scope) === "bot" ? "bot" : "channel",
    delivery: asString(row.delivery) === "sheet" ? "sheet" : "hall",
  };
  if (row.every_ms != null) job.everyMs = asNumber(row.every_ms);
  const cronExpr = asString(row.cron_expr);
  if (cronExpr) job.cronExpr = cronExpr;
  if (row.at_ms != null) job.atMs = asNumber(row.at_ms);
  const lastRun = asString(row.last_run_at);
  if (lastRun) job.lastRunAt = lastRun;
  const lastStatus = asString(row.last_status);
  if (lastStatus) job.lastStatus = lastStatus;
  const lastError = asString(row.last_error);
  if (lastError) job.lastError = lastError;
  const sessionRoomId = asString(row.session_room_id);
  if (sessionRoomId) job.sessionRoomId = sessionRoomId;
  return job;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    typeof rec.roomId === "string" &&
    typeof rec.author === "string" &&
    typeof rec.body === "string" &&
    typeof rec.createdAt === "string"
  );
}

function parseJsonlMessages(raw: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isChatMessage(parsed)) out.push(parsed);
    } catch {
      /* skip */
    }
  }
  return out;
}

function parseJsonlTrajectory(raw: string): TrajectoryEvent[] {
  const out: TrajectoryEvent[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as TrajectoryEvent;
      if (!parsed || typeof parsed.kind !== "string") continue;
      if (typeof parsed.seq !== "number" || !Number.isFinite(parsed.seq)) {
        parsed.seq = out.length;
      }
      out.push(parsed);
    } catch {
      /* skip */
    }
  }
  return out;
}

function lastJsonlSeq(path: string): number {
  if (!existsSync(path)) return -1;
  const stat = statSync(path);
  if (stat.size === 0) return -1;
  const fd = openSync(path, "r");
  try {
    const size = Math.min(stat.size, WAREHOUSE_TAIL);
    const buf = Buffer.alloc(size);
    readSync(fd, buf, 0, size, stat.size - size);
    const lines = buf.toString("utf8").split("\n");
    const start = stat.size > size ? 1 : 0;
    for (let i = lines.length - 1; i >= start; i--) {
      const trimmed = lines[i]!.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as { seq?: unknown };
        if (typeof parsed.seq === "number" && Number.isFinite(parsed.seq)) {
          return parsed.seq;
        }
      } catch {
        /* skip */
      }
    }
    return -1;
  } finally {
    closeSync(fd);
  }
}

function trajectoryValues(roomId: string, event: TrajectoryEvent) {
  return [
    roomId,
    event.seq,
    event.ts,
    event.turnId,
    event.botId ?? null,
    event.kind,
    event.summary,
    event.payload === undefined ? null : JSON.stringify(event.payload),
    event.result ?? null,
    event.durationMs ?? null,
    event.isError ? 1 : 0,
  ] as const;
}

function messageFromRow(row: Record<string, unknown>): ChatMessage {
  const parts = parseJson<ChatPart[] | null>(row.parts, null);
  const attachments = parseJson<ChatAttachment[] | null>(row.attachments, null);
  const usage = parseJson<ChatUsage | null>(row.usage, null);
  const message: ChatMessage = {
    id: asString(row.id),
    roomId: asString(row.room_id),
    author: asString(row.author),
    body: asString(row.body),
    createdAt: asString(row.created_at),
  };
  if (parts?.length) message.parts = parts;
  const replyTo = asString(row.reply_to);
  if (replyTo) message.replyTo = replyTo;
  if (attachments?.length) message.attachments = attachments;
  if (usage) message.usage = usage;
  const finishedAt = asString(row.finished_at);
  if (finishedAt) message.finishedAt = finishedAt;
  if (asNumber(row.steer) === 1) message.steer = true;
  const steerBotId = asString(row.steer_bot_id);
  if (steerBotId) message.steerBotId = steerBotId;
  if (typeof row.mentions === "string" && row.mentions) {
    const mentions = parseJson<string[]>(row.mentions, []);
    if (Array.isArray(mentions)) {
      message.mentions = mentions.filter((id) => typeof id === "string");
    }
  }
  return message;
}

function roomFromRow(row: Record<string, unknown>): Room {
  const memberIds = parseJson<string[]>(row.member_ids, []);
  const room: Room = {
    id: asString(row.id),
    kind:
      asString(row.kind) === "dm"
        ? "dm"
        : asString(row.kind) === "cron"
          ? "cron"
          : "channel",
    name: asString(row.name),
    memberIds: Array.isArray(memberIds)
      ? memberIds.filter((id) => typeof id === "string")
      : [],
    createdAt: asString(row.created_at),
  };
  const parentId = asString(row.parent_id);
  if (parentId) room.parentId = parentId;
  const branchFromId = asString(row.branch_from_id);
  if (branchFromId) room.branchFromId = branchFromId;
  if (typeof row.assign === "string" && row.assign) {
    const assign = parseJson<unknown>(row.assign, []);
    if (Array.isArray(assign)) {
      const waves: string[][] = [];
      for (const rowWave of assign) {
        if (!Array.isArray(rowWave)) continue;
        const ids = rowWave.filter((id): id is string => typeof id === "string");
        if (ids.length) waves.push(ids);
      }
      if (waves.length) room.assign = waves;
    }
  }
  return room;
}

function trajectoryFromRow(row: Record<string, unknown>): TrajectoryEvent {
  const event: TrajectoryEvent = {
    seq: asNumber(row.seq),
    ts: asString(row.ts),
    turnId: asString(row.turn_id),
    kind: asString(row.kind) as TrajectoryEvent["kind"],
    summary: asString(row.summary),
  };
  const botId = asString(row.bot_id);
  if (botId) event.botId = botId;
  if (row.payload != null && row.payload !== "") {
    event.payload = parseJson<unknown>(row.payload, undefined);
  }
  const result = asString(row.result);
  if (result) event.result = result;
  if (row.duration_ms != null) event.durationMs = asNumber(row.duration_ms);
  if (asNumber(row.is_error) === 1) event.isError = true;
  return event;
}

function migrateRoomsCronKind(sqlite: DatabaseSync): void {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'rooms'")
    .get() as { sql?: unknown } | undefined;
  const sql = typeof row?.sql === "string" ? row.sql : "";
  if (sql.includes("'cron'")) return;
  try {
    sqlite.exec("ALTER TABLE rooms ADD COLUMN assign TEXT");
  } catch {
    /* column already exists */
  }
  sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.exec("BEGIN");
  try {
    sqlite.exec(`
CREATE TABLE rooms_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('channel', 'dm', 'cron')),
  name TEXT NOT NULL,
  member_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  parent_id TEXT,
  branch_from_id TEXT,
  assign TEXT
)`);
    sqlite.exec(
      "INSERT INTO rooms_new (id, kind, name, member_ids, created_at, parent_id, branch_from_id, assign) SELECT id, kind, name, member_ids, created_at, parent_id, branch_from_id, assign FROM rooms",
    );
    sqlite.exec("DROP TABLE rooms");
    sqlite.exec("ALTER TABLE rooms_new RENAME TO rooms");
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
}

function migrateLiveTurnsColumn(sqlite: DatabaseSync): void {
  const cols = sqlite
    .prepare("PRAGMA table_info(live_turns)")
    .all() as Array<{ name?: unknown }>;
  const names = new Set(cols.map((col) => asString(col.name)));
  if (names.has("payload_json")) return;
  if (names.has("payload")) {
    sqlite.exec("ALTER TABLE live_turns RENAME COLUMN payload TO payload_json");
    return;
  }
  sqlite.exec(
    "ALTER TABLE live_turns ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}'",
  );
}

export class GuildDb {
  readonly sqlite: DatabaseSync;

  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.sqlite = new DatabaseSync(path, { timeout: 5000 });
    try {
      this.sqlite.exec(SCHEMA);
      // Refuse to open a DB written by a newer guildd: the ALTERs below and the
      // version upsert would silently migrate the file back down.
      const row = this.sqlite
        .prepare("SELECT value FROM meta WHERE key = 'schema'")
        .get() as { value?: unknown } | undefined;
      const stored = schemaVersionOf(row?.value);
      const current = schemaVersionOf(SCHEMA_VERSION);
      if (stored > current) {
        throw new Error(
          `guild.sqlite schema ${stored} is newer than this guildd (${current}); upgrade guildd`,
        );
      }
    } catch (error) {
      this.close();
      throw error;
    }
    try {
      this.sqlite.exec("ALTER TABLE messages ADD COLUMN steer_bot_id TEXT");
    } catch {
      /* column already exists on fresh schema */
    }
    try {
      this.sqlite.exec("ALTER TABLE messages ADD COLUMN mentions TEXT");
    } catch {
      /* column already exists on fresh schema */
    }
    try {
      this.sqlite.exec("ALTER TABLE rooms ADD COLUMN parent_id TEXT");
    } catch {
      /* column already exists on fresh schema */
    }
    try {
      this.sqlite.exec("ALTER TABLE rooms ADD COLUMN branch_from_id TEXT");
    } catch {
      /* column already exists on fresh schema */
    }
    migrateRoomsCronKind(this.sqlite);
    migrateLiveTurnsColumn(this.sqlite);
    try {
      this.sqlite.exec("ALTER TABLE rooms ADD COLUMN assign TEXT");
    } catch {
      /* column already exists on fresh schema */
    }
    try {
      this.sqlite.exec("ALTER TABLE compact ADD COLUMN usage_anchor TEXT");
    } catch {
      /* column already exists on fresh schema */
    }
    for (const column of [
      "ALTER TABLE cron_jobs ADD COLUMN scope TEXT NOT NULL DEFAULT 'channel'",
      "ALTER TABLE cron_jobs ADD COLUMN delivery TEXT NOT NULL DEFAULT 'hall'",
      "ALTER TABLE cron_jobs ADD COLUMN session_room_id TEXT",
    ]) {
      try {
        this.sqlite.exec(column);
      } catch {
        /* column already exists on fresh schema */
      }
    }
    try {
      this.sqlite.prepare(
        "INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(SCHEMA_VERSION);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  getMeta(key: string): string {
    const row = this.sqlite
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(key) as { value?: unknown } | undefined;
    return typeof row?.value === "string" ? row.value : "";
  }

  setMeta(key: string, value: string): void {
    this.sqlite
      .prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  deleteMeta(key: string): void {
    this.sqlite.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }

  close(): void {
    try {
      this.sqlite.close();
    } catch {
      /* already closed */
    }
  }

  importLegacyFiles(dataDir: string): void {
    const root = join(dataDir, "rooms");
    if (existsSync(root)) {
      const ids = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
      for (const id of ids) this.importRoomDir(join(root, id), id);
    }
    for (const room of this.listRooms()) this.spillColdTrajectory(room.id);
  }

  upsertRoom(room: Room): void {
    this.sqlite
      .prepare(
        `INSERT INTO rooms (id, kind, name, member_ids, created_at, parent_id, branch_from_id, assign)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           name = excluded.name,
           member_ids = excluded.member_ids,
           created_at = excluded.created_at,
           parent_id = excluded.parent_id,
           branch_from_id = excluded.branch_from_id,
           assign = excluded.assign`,
      )
      .run(
        room.id,
        room.kind,
        room.name,
        JSON.stringify(room.memberIds),
        room.createdAt,
        room.parentId ?? null,
        room.branchFromId ?? null,
        room.assign?.length ? JSON.stringify(room.assign) : null,
      );
  }

  getRoom(id: string): Room | null {
    const row = this.sqlite
      .prepare("SELECT * FROM rooms WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? roomFromRow(row) : null;
  }

  listRooms(): Room[] {
    const rows = this.sqlite
      .prepare("SELECT * FROM rooms ORDER BY created_at ASC, id ASC")
      .all() as Record<string, unknown>[];
    return rows.map(roomFromRow);
  }

  deleteRoom(id: string): void {
    this.sqlite.prepare("DELETE FROM rooms WHERE id = ?").run(id);
  }

  listMessages(roomId: string): ChatMessage[] {
    const rows = this.sqlite
      .prepare("SELECT * FROM messages WHERE room_id = ? ORDER BY seq ASC")
      .all(roomId) as Record<string, unknown>[];
    return rows.map(messageFromRow);
  }

  peekLastMessage(roomId: string): ChatMessage | undefined {
    const row = this.sqlite
      .prepare(
        "SELECT * FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(roomId) as Record<string, unknown> | undefined;
    return row ? messageFromRow(row) : undefined;
  }

  appendMessage(message: ChatMessage): void {
    const seq = this.nextMessageSeq(message.roomId);
    this.insertMessage(message, seq);
  }

  replaceMessages(roomId: string, messages: ChatMessage[]): void {
    this.sqlite.exec("BEGIN");
    try {
      this.sqlite.prepare("DELETE FROM messages WHERE room_id = ?").run(roomId);
      messages.forEach((message, index) => this.insertMessage(message, index));
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  updateMessageBody(
    roomId: string,
    messageId: string,
    body: string,
    mentions?: string[],
  ): ChatMessage | null {
    const result = this.sqlite
      .prepare(
        "UPDATE messages SET body = ?, mentions = ? WHERE room_id = ? AND id = ?",
      )
      .run(
        body,
        mentions ? JSON.stringify(mentions) : null,
        roomId,
        messageId,
      );
    if (!result.changes) return null;
    return this.getMessage(roomId, messageId);
  }

  replaceMessage(
    roomId: string,
    messageId: string,
    patch: {
      body: string;
      parts?: ChatPart[];
      usage?: ChatUsage;
      createdAt: string;
      finishedAt: string;
      mentions?: string[];
    },
  ): ChatMessage | null {
    const result = this.sqlite
      .prepare(
        `UPDATE messages
         SET body = ?, parts = ?, usage = ?, created_at = ?, finished_at = ?, mentions = ?
         WHERE room_id = ? AND id = ?`,
      )
      .run(
        patch.body,
        patch.parts?.length ? JSON.stringify(patch.parts) : null,
        patch.usage ? JSON.stringify(patch.usage) : null,
        patch.createdAt,
        patch.finishedAt,
        patch.mentions ? JSON.stringify(patch.mentions) : null,
        roomId,
        messageId,
      );
    if (!result.changes) return null;
    return this.getMessage(roomId, messageId);
  }

  deleteMessage(roomId: string, messageId: string): ChatMessage | null {
    const existing = this.getMessage(roomId, messageId);
    if (!existing) return null;
    this.sqlite
      .prepare("DELETE FROM messages WHERE room_id = ? AND id = ?")
      .run(roomId, messageId);
    /* Hot window only. Warehouse jsonl stays append-only. */
    this.sqlite
      .prepare("DELETE FROM trajectory WHERE room_id = ? AND turn_id = ?")
      .run(roomId, messageId);
    return existing;
  }

  truncateAfter(roomId: string, messageId: string): ChatMessage[] | null {
    const row = this.sqlite
      .prepare("SELECT seq FROM messages WHERE room_id = ? AND id = ?")
      .get(roomId, messageId) as { seq?: number } | undefined;
    if (!row || typeof row.seq !== "number") return null;
    this.sqlite
      .prepare(
        "DELETE FROM trajectory WHERE room_id = ? AND turn_id IN (SELECT id FROM messages WHERE room_id = ? AND seq > ?)",
      )
      .run(roomId, roomId, row.seq);
    this.sqlite
      .prepare("DELETE FROM messages WHERE room_id = ? AND seq > ?")
      .run(roomId, row.seq);
    return this.listMessages(roomId);
  }

  listTrajectory(roomId: string): TrajectoryEvent[] {
    const rows = this.sqlite
      .prepare("SELECT * FROM trajectory WHERE room_id = ? ORDER BY seq ASC")
      .all(roomId) as Record<string, unknown>[];
    return rows.map(trajectoryFromRow);
  }

  appendTrajectory(roomId: string, drafts: TrajectoryDraft[]): TrajectoryEvent[] {
    let seq = this.lastTrajectorySeq(roomId);
    const written: TrajectoryEvent[] = [];
    this.sqlite.exec("BEGIN");
    try {
      const insert = this.sqlite.prepare(
        `INSERT INTO trajectory (
           room_id, seq, ts, turn_id, bot_id, kind, summary, payload, result, duration_ms, is_error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const draft of drafts) {
        seq += 1;
        const event: TrajectoryEvent = { ...draft, seq };
        insert.run(...trajectoryValues(roomId, event));
        written.push(event);
      }
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
    return written;
  }

  readCompact(roomId: string): CompactRow | null {
    const row = this.sqlite
      .prepare("SELECT * FROM compact WHERE room_id = ?")
      .get(roomId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const throughId = asString(row.through_id);
    const summary = asString(row.summary);
    if (!throughId || !summary) return null;
    return {
      throughId,
      summary,
      updatedAt: asString(row.updated_at),
      messageCount: asNumber(row.message_count),
      usageAnchor: asString(row.usage_anchor) || null,
    };
  }

  clearRoomHistory(roomId: string): void {
    this.sqlite.exec("BEGIN");
    try {
      this.sqlite.prepare("DELETE FROM messages WHERE room_id = ?").run(roomId);
      this.sqlite.prepare("DELETE FROM trajectory WHERE room_id = ?").run(roomId);
      this.sqlite.prepare("DELETE FROM compact WHERE room_id = ?").run(roomId);
      this.sqlite.prepare("DELETE FROM live_turns WHERE room_id = ?").run(roomId);
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
    rmIfExists(this.warehousePath(roomId));
  }

  upsertLiveTurn(
    roomId: string,
    botId: string,
    payloadJson: string,
    updatedAt = new Date().toISOString(),
  ): void {
    this.sqlite
      .prepare(
        `INSERT INTO live_turns (room_id, bot_id, payload_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(room_id, bot_id) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`,
      )
      .run(roomId, botId, payloadJson, updatedAt);
  }

  deleteLiveTurn(roomId: string, botId: string): void {
    this.sqlite
      .prepare("DELETE FROM live_turns WHERE room_id = ? AND bot_id = ?")
      .run(roomId, botId);
  }

  clearLiveTurns(roomId: string): void {
    this.sqlite.prepare("DELETE FROM live_turns WHERE room_id = ?").run(roomId);
  }

  listLiveTurnRows(): Array<{
    roomId: string;
    botId: string;
    payloadJson: string;
    updatedAt: string;
  }> {
    const rows = this.sqlite
      .prepare(
        "SELECT room_id, bot_id, payload_json, updated_at FROM live_turns ORDER BY updated_at ASC",
      )
      .all() as Record<string, unknown>[];
    return rows.map((row) => ({
      roomId: asString(row.room_id),
      botId: asString(row.bot_id),
      payloadJson: asString(row.payload_json),
      updatedAt: asString(row.updated_at),
    }));
  }

  writeCompact(roomId: string, compact: CompactRow): void {
    this.sqlite
      .prepare(
        `INSERT INTO compact (room_id, through_id, summary, updated_at, message_count, usage_anchor)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET
           through_id = excluded.through_id,
           summary = excluded.summary,
           updated_at = excluded.updated_at,
           message_count = excluded.message_count,
           usage_anchor = excluded.usage_anchor`,
      )
      .run(
        roomId,
        compact.throughId,
        compact.summary,
        compact.updatedAt,
        compact.messageCount,
        compact.usageAnchor ?? null,
      );
  }

  private getMessage(roomId: string, messageId: string): ChatMessage | null {
    const row = this.sqlite
      .prepare("SELECT * FROM messages WHERE room_id = ? AND id = ?")
      .get(roomId, messageId) as Record<string, unknown> | undefined;
    return row ? messageFromRow(row) : null;
  }

  private nextMessageSeq(roomId: string): number {
    const row = this.sqlite
      .prepare("SELECT COALESCE(MAX(seq), -1) AS seq FROM messages WHERE room_id = ?")
      .get(roomId) as { seq?: number } | undefined;
    return asNumber(row?.seq, -1) + 1;
  }

  private lastTrajectorySeq(roomId: string): number {
    const row = this.sqlite
      .prepare("SELECT COALESCE(MAX(seq), -1) AS seq FROM trajectory WHERE room_id = ?")
      .get(roomId) as { seq?: number } | undefined;
    return Math.max(asNumber(row?.seq, -1), lastJsonlSeq(this.warehousePath(roomId)));
  }

  private warehousePath(roomId: string): string {
    return join(dirname(this.path), "rooms", roomId, "trajectory.jsonl");
  }

  spillColdTrajectory(roomId: string): void {
    const extra = this.trajectoryCount(roomId) - TRAJECTORY_HOT_CAP;
    if (extra <= 0) return;
    const rows = this.sqlite
      .prepare(
        "SELECT * FROM trajectory WHERE room_id = ? ORDER BY seq ASC LIMIT ?",
      )
      .all(roomId, extra) as Record<string, unknown>[];
    if (!rows.length) return;
    const events = rows.map(trajectoryFromRow);
    const path = this.warehousePath(roomId);
    const lastArchived = lastJsonlSeq(path);
    const fresh = events.filter((event) => event.seq > lastArchived);
    if (fresh.length) {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(
        path,
        fresh.map((event) => `${JSON.stringify(event)}\n`).join(""),
        "utf8",
      );
    }
    const lastSeq = events[events.length - 1]?.seq;
    if (typeof lastSeq !== "number") return;
    this.sqlite
      .prepare("DELETE FROM trajectory WHERE room_id = ? AND seq <= ?")
      .run(roomId, lastSeq);
  }

  private insertMessage(message: ChatMessage, seq: number): void {
    this.sqlite
      .prepare(
        `INSERT INTO messages (
           id, room_id, seq, author, body, parts, reply_to, attachments, usage,
           created_at, finished_at, steer, steer_bot_id, mentions
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.roomId,
        seq,
        message.author,
        message.body,
        message.parts?.length ? JSON.stringify(message.parts) : null,
        message.replyTo ?? null,
        message.attachments?.length ? JSON.stringify(message.attachments) : null,
        message.usage ? JSON.stringify(message.usage) : null,
        message.createdAt,
        message.finishedAt ?? null,
        message.steer ? 1 : 0,
        message.steerBotId ?? null,
        message.mentions ? JSON.stringify(message.mentions) : null,
      );
  }

  private importRoomDir(dir: string, id: string): void {
    const roomFile = join(dir, "room.json");
    if (existsSync(roomFile) && !this.getRoom(id)) {
      try {
        const parsed = JSON.parse(readFileSync(roomFile, "utf8")) as Room;
        if (parsed && parsed.id === id && (parsed.kind === "channel" || parsed.kind === "dm")) {
          this.upsertRoom({
            id,
            kind: parsed.kind,
            name: typeof parsed.name === "string" ? parsed.name : id,
            memberIds: Array.isArray(parsed.memberIds)
              ? parsed.memberIds.filter((item): item is string => typeof item === "string")
              : [],
            createdAt:
              typeof parsed.createdAt === "string"
                ? parsed.createdAt
                : "2026-01-01T00:00:00.000Z",
            ...(typeof parsed.parentId === "string" && parsed.parentId
              ? { parentId: parsed.parentId }
              : {}),
            ...(typeof parsed.branchFromId === "string" && parsed.branchFromId
              ? { branchFromId: parsed.branchFromId }
              : {}),
          });
        }
      } catch {
        /* skip bad room.json */
      }
    }
    if (!this.getRoom(id)) return;

    if (this.messageCount(id) === 0) {
      const jsonl = join(dir, "messages.jsonl");
      const json = join(dir, "messages.json");
      let messages: ChatMessage[] = [];
      if (existsSync(jsonl)) {
        messages = parseJsonlMessages(readFileSync(jsonl, "utf8"));
      } else if (existsSync(json)) {
        try {
          const parsed = JSON.parse(readFileSync(json, "utf8")) as unknown;
          messages = Array.isArray(parsed) ? parsed.filter(isChatMessage) : [];
        } catch {
          messages = [];
        }
      }
      if (messages.length) this.replaceMessages(id, messages);
    }

    if (this.trajectoryCount(id) === 0) {
      const path = join(dir, "trajectory.jsonl");
      if (existsSync(path)) {
        const events = parseJsonlTrajectory(readFileSync(path, "utf8"));
        if (events.length <= TRAJECTORY_HOT_CAP) {
          if (events.length) this.insertTrajectoryRows(id, events);
          rmIfExists(path);
        } else {
          const cut = events.length - TRAJECTORY_HOT_CAP;
          this.insertTrajectoryRows(id, events.slice(cut));
          writeFileSync(
            path,
            events
              .slice(0, cut)
              .map((event) => `${JSON.stringify(event)}\n`)
              .join(""),
            "utf8",
          );
        }
      }
    }

    if (!this.readCompact(id)) {
      const path = join(dir, "compact.json");
      if (existsSync(path)) {
        try {
          const parsed = JSON.parse(readFileSync(path, "utf8")) as {
            throughId?: string;
            summary?: string;
            updatedAt?: string;
            messageCount?: number;
          };
          if (parsed.throughId && parsed.summary) {
            this.writeCompact(id, {
              throughId: parsed.throughId,
              summary: parsed.summary,
              updatedAt: parsed.updatedAt || "",
              messageCount: Number(parsed.messageCount) || 0,
            });
          }
        } catch {
          /* skip */
        }
      }
    }

    if (this.getRoom(id)) rmIfExists(join(dir, "room.json"));
    if (this.messageCount(id) > 0) {
      rmIfExists(join(dir, "messages.json"));
      rmIfExists(join(dir, "messages.jsonl"));
    }
    if (this.readCompact(id)) rmIfExists(join(dir, "compact.json"));
  }

  private insertTrajectoryRows(roomId: string, events: TrajectoryEvent[]): void {
    if (!events.length) return;
    this.sqlite.exec("BEGIN");
    try {
      const insert = this.sqlite.prepare(
        `INSERT INTO trajectory (
           room_id, seq, ts, turn_id, bot_id, kind, summary, payload, result, duration_ms, is_error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const event of events) insert.run(...trajectoryValues(roomId, event));
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  listCronJobs(roomId?: string): CronJobRow[] {
    const rows = roomId
      ? (this.sqlite
          .prepare("SELECT * FROM cron_jobs WHERE room_id = ? ORDER BY created_at")
          .all(roomId) as Record<string, unknown>[])
      : (this.sqlite
          .prepare("SELECT * FROM cron_jobs ORDER BY next_run_at")
          .all() as Record<string, unknown>[]);
    return rows.map(cronJobFromRow);
  }

  getCronJob(id: string): CronJobRow | null {
    const row = this.sqlite
      .prepare("SELECT * FROM cron_jobs WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? cronJobFromRow(row) : null;
  }

  upsertCronJob(job: CronJobRow): void {
    this.sqlite
      .prepare(
        `INSERT INTO cron_jobs (
           id, name, room_id, bot_id, prompt, schedule, kind, every_ms, cron_expr, at_ms,
           next_run_at, paused, created_at, last_run_at, last_status, last_error,
           scope, delivery, session_room_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           room_id = excluded.room_id,
           bot_id = excluded.bot_id,
           prompt = excluded.prompt,
           schedule = excluded.schedule,
           kind = excluded.kind,
           every_ms = excluded.every_ms,
           cron_expr = excluded.cron_expr,
           at_ms = excluded.at_ms,
           next_run_at = excluded.next_run_at,
           paused = excluded.paused,
           last_run_at = excluded.last_run_at,
           last_status = excluded.last_status,
           last_error = excluded.last_error,
           scope = excluded.scope,
           delivery = excluded.delivery,
           session_room_id = excluded.session_room_id`,
      )
      .run(
        job.id,
        job.name,
        job.roomId,
        job.botId,
        job.prompt,
        job.schedule,
        job.kind,
        job.everyMs ?? null,
        job.cronExpr ?? null,
        job.atMs ?? null,
        job.nextRunAt,
        job.paused ? 1 : 0,
        job.createdAt,
        job.lastRunAt ?? null,
        job.lastStatus ?? null,
        job.lastError ?? null,
        job.scope,
        job.delivery,
        job.sessionRoomId ?? null,
      );
  }

  deleteCronJob(id: string): boolean {
    const result = this.sqlite.prepare("DELETE FROM cron_jobs WHERE id = ?").run(id);
    return result.changes > 0;
  }

  listCronRuns(jobId: string): CronRunRow[] {
    const rows = this.sqlite
      .prepare(
        "SELECT * FROM cron_runs WHERE job_id = ? ORDER BY started_at DESC, id DESC",
      )
      .all(jobId) as Record<string, unknown>[];
    return rows.map(cronRunFromRow);
  }

  insertCronRun(run: CronRunRow): void {
    this.sqlite
      .prepare(
        `INSERT INTO cron_runs (id, job_id, started_at, finished_at, status, error)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.jobId,
        run.startedAt,
        run.finishedAt ?? null,
        run.status,
        run.error ?? null,
      );
  }

  pruneCronRuns(jobId: string, keep: number): void {
    const cap = Math.max(1, Math.floor(keep));
    this.sqlite
      .prepare(
        `DELETE FROM cron_runs WHERE job_id = ? AND id NOT IN (
           SELECT id FROM cron_runs WHERE job_id = ? ORDER BY started_at DESC, id DESC LIMIT ?
         )`,
      )
      .run(jobId, jobId, cap);
  }

  private messageCount(roomId: string): number {
    const row = this.sqlite
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE room_id = ?")
      .get(roomId) as { n?: number } | undefined;
    return asNumber(row?.n);
  }

  private trajectoryCount(roomId: string): number {
    const row = this.sqlite
      .prepare("SELECT COUNT(*) AS n FROM trajectory WHERE room_id = ?")
      .get(roomId) as { n?: number } | undefined;
    return asNumber(row?.n);
  }
}

const OPEN = new Map<string, { db: GuildDb; refs: number }>();

export function openGuildDb(dataDir: string): GuildDb {
  const path = resolve(join(dataDir, GUILD_DB_FILE));
  const hit = OPEN.get(path);
  if (hit) {
    hit.refs += 1;
    return hit.db;
  }
  const db = new GuildDb(path);
  OPEN.set(path, { db, refs: 1 });
  return db;
}

export function closeGuildDb(db: GuildDb): void {
  const hit = OPEN.get(db.path);
  if (!hit || hit.db !== db) {
    try {
      db.sqlite.close();
    } catch {
      /* already closed */
    }
    return;
  }
  hit.refs -= 1;
  if (hit.refs > 0) return;
  OPEN.delete(db.path);
  db.sqlite.close();
}

function rmIfExists(path: string): void {
  if (existsSync(path)) rmSync(path, { force: true });
}
