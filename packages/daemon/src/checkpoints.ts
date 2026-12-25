import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Undo checkpoints for the `write` tool ONLY.
 *
 * IMPORTANT: Checkpoints snapshot prior file contents (or mark `existed: false`)
 * immediately before the `write` tool writes a file. They do NOT track or roll
 * back arbitrary side effects made by the `run` shell tool, MCP servers, or
 * external processes.
 */

export const MAX_CHECKPOINTS_PER_ROOM = 50;
export const MAX_CHECKPOINT_BYTES = 2 * 1024 * 1024;
const CHECKPOINT_DIR_NAME = "checkpoints";
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export type CheckpointMeta = {
  id: string;
  roomId: string;
  path: string;
  existed: boolean;
  size: number;
  createdAt: number;
  sha256?: string;
  dataFile?: string;
};

export type SnapshotResult =
  | { saved: true; checkpoint: CheckpointMeta }
  | { saved: false; skipped: true; warning: string };

export type RestoreResult =
  | {
      ok: true;
      action: "restored" | "deleted";
      path: string;
      bytes?: number;
      checkpoint: CheckpointMeta;
    }
  | { ok: false; error: string };

function safeRoomSegment(roomId?: string): string {
  const cleaned = String(roomId ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || "misc";
}

function isInsideDir(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return Boolean(
    rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel),
  );
}

function roomCheckpointDir(dataDir: string, roomId?: string): string {
  const root = resolve(dataDir, CHECKPOINT_DIR_NAME);
  const dir = resolve(root, safeRoomSegment(roomId));
  if (!isInsideDir(root, dir)) {
    throw new Error("invalid checkpoint room directory");
  }
  return dir;
}

function safeChmod(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    /* ignore on platforms without POSIX modes */
  }
}

function readCheckpointFile(filePath: string): CheckpointMeta | null {
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    if (
      typeof raw.id !== "string" ||
      !SAFE_ID_RE.test(raw.id) ||
      typeof raw.roomId !== "string" ||
      typeof raw.path !== "string" ||
      !isAbsolute(raw.path) ||
      raw.path.includes("\0") ||
      typeof raw.existed !== "boolean" ||
      typeof raw.size !== "number" ||
      typeof raw.createdAt !== "number"
    ) {
      return null;
    }
    if (
      raw.dataFile !== undefined &&
      (typeof raw.dataFile !== "string" ||
        basename(raw.dataFile) !== raw.dataFile ||
        raw.dataFile.includes(".."))
    ) {
      return null;
    }
    return {
      id: raw.id,
      roomId: raw.roomId,
      path: raw.path,
      existed: raw.existed,
      size: raw.size,
      createdAt: raw.createdAt,
      ...(typeof raw.sha256 === "string" ? { sha256: raw.sha256 } : {}),
      ...(typeof raw.dataFile === "string" ? { dataFile: raw.dataFile } : {}),
    };
  } catch {
    return null;
  }
}

function pruneOldCheckpoints(dir: string, maxKeep: number): void {
  const limit = Math.max(0, Math.floor(maxKeep));
  const items: Array<{ meta: CheckpointMeta; metaPath: string }> = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const metaPath = resolve(dir, name);
    if (!isInsideDir(dir, metaPath)) continue;
    const meta = readCheckpointFile(metaPath);
    if (meta) items.push({ meta, metaPath });
  }
  if (items.length <= limit) return;
  items.sort(
    (a, b) => a.meta.createdAt - b.meta.createdAt || a.meta.id.localeCompare(b.meta.id),
  );
  const toRemove = items.slice(0, items.length - limit);
  for (const item of toRemove) {
    try {
      unlinkSync(item.metaPath);
    } catch {
      /* ignore races */
    }
    if (item.meta.dataFile) {
      const bakPath = resolve(dir, item.meta.dataFile);
      if (isInsideDir(dir, bakPath)) {
        try {
          unlinkSync(bakPath);
        } catch {
          /* ignore missing */
        }
      }
    }
  }
}

/**
 * Snapshot a file's prior bytes (or record `existed: false`) before the `write`
 * tool modifies it. Does NOT cover `run` shell side effects.
 */
export function snapshotBeforeWrite(opts: {
  dataDir: string;
  roomId?: string;
  targetPath: string;
  maxCheckpoints?: number;
  maxBytes?: number;
}): SnapshotResult {
  const dataDir = opts.dataDir.trim();
  const target = resolve(opts.targetPath);
  const maxBytes = opts.maxBytes ?? MAX_CHECKPOINT_BYTES;
  const maxCheckpoints = opts.maxCheckpoints ?? MAX_CHECKPOINTS_PER_ROOM;
  const room = safeRoomSegment(opts.roomId);

  let existed = false;
  let priorBytes: Buffer | undefined;
  try {
    const stat = statSync(target);
    if (stat.isDirectory()) {
      return {
        saved: false,
        skipped: true,
        warning: `checkpoint skipped: ${target} is a directory`,
      };
    }
    if (stat.size > maxBytes) {
      return {
        saved: false,
        skipped: true,
        warning: `checkpoint skipped: existing file exceeds ${maxBytes} bytes (${stat.size} bytes)`,
      };
    }
    priorBytes = readFileSync(target);
    if (priorBytes.length > maxBytes) {
      return {
        saved: false,
        skipped: true,
        warning: `checkpoint skipped: existing file exceeds ${maxBytes} bytes (${priorBytes.length} bytes)`,
      };
    }
    existed = true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return {
        saved: false,
        skipped: true,
        warning: `checkpoint skipped: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const dir = roomCheckpointDir(dataDir, room);
  const root = resolve(dataDir, CHECKPOINT_DIR_NAME);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  safeChmod(root, 0o700);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  safeChmod(dir, 0o700);

  const createdAt = Date.now();
  const id = `${createdAt}-${randomUUID().slice(0, 8)}`;
  const metaPath = resolve(dir, `${id}.json`);
  if (!isInsideDir(dir, metaPath)) {
    throw new Error("checkpoint metadata path escaped room directory");
  }

  const meta: CheckpointMeta = {
    id,
    roomId: room,
    path: target,
    existed,
    size: priorBytes ? priorBytes.length : 0,
    createdAt,
  };

  if (existed && priorBytes) {
    const dataFile = `${id}.bak`;
    const bakPath = resolve(dir, dataFile);
    if (!isInsideDir(dir, bakPath)) {
      throw new Error("checkpoint backup path escaped room directory");
    }
    writeFileSync(bakPath, priorBytes, { mode: 0o600 });
    safeChmod(bakPath, 0o600);
    meta.dataFile = dataFile;
    meta.sha256 = createHash("sha256").update(priorBytes).digest("hex");
  }

  writeFileSync(metaPath, JSON.stringify(meta), { encoding: "utf8", mode: 0o600 });
  safeChmod(metaPath, 0o600);

  pruneOldCheckpoints(dir, maxCheckpoints);
  return { saved: true, checkpoint: meta };
}

/**
 * List saved `write`-tool checkpoints for a room, newest first.
 */
export function listCheckpoints(dataDir: string, roomId?: string): CheckpointMeta[] {
  const base = dataDir?.trim();
  if (!base) return [];
  const dir = roomCheckpointDir(base, roomId);
  if (!existsSync(dir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const items: CheckpointMeta[] = [];
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const metaPath = resolve(dir, name);
    if (!isInsideDir(dir, metaPath)) continue;
    const meta = readCheckpointFile(metaPath);
    if (meta) items.push(meta);
  }
  items.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  return items;
}

/**
 * Restore a file to its state prior to a `write`-tool call recorded in `checkpointId`.
 * Deletes the file if `existed: false`, or restores prior bytes if `existed: true`.
 * Does NOT cover `run` shell side effects.
 */
export function restoreCheckpoint(
  dataDir: string,
  roomId: string | undefined,
  checkpointId: string,
): RestoreResult {
  const base = dataDir?.trim();
  if (!base) return { ok: false, error: "dataDir is required" };
  const id = String(checkpointId ?? "").trim();
  if (!id || !SAFE_ID_RE.test(id)) {
    return { ok: false, error: `invalid checkpoint id: ${checkpointId}` };
  }

  const dir = roomCheckpointDir(base, roomId);
  const metaPath = resolve(dir, `${id}.json`);
  if (!isInsideDir(dir, metaPath) || !existsSync(metaPath)) {
    return { ok: false, error: `checkpoint not found: ${id}` };
  }
  const meta = readCheckpointFile(metaPath);
  if (!meta || meta.id !== id) {
    return { ok: false, error: `corrupt checkpoint metadata: ${id}` };
  }

  if (!meta.existed) {
    if (existsSync(meta.path)) {
      unlinkSync(meta.path);
    }
    return { ok: true, action: "deleted", path: meta.path, checkpoint: meta };
  }

  if (!meta.dataFile) {
    return { ok: false, error: `checkpoint backup missing metadata: ${id}` };
  }
  const bakPath = resolve(dir, meta.dataFile);
  if (!isInsideDir(dir, bakPath) || !existsSync(bakPath)) {
    return { ok: false, error: `checkpoint backup file missing: ${id}` };
  }

  const bytes = readFileSync(bakPath);
  mkdirSync(dirname(meta.path), { recursive: true });
  writeFileSync(meta.path, bytes);
  return {
    ok: true,
    action: "restored",
    path: meta.path,
    bytes: bytes.length,
    checkpoint: meta,
  };
}
