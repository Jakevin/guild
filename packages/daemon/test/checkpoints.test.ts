import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  listCheckpoints,
  MAX_CHECKPOINT_BYTES,
  restoreCheckpoint,
  snapshotBeforeWrite,
} from "../src/checkpoints.ts";
import { executeTool } from "../src/tools/executors.ts";

test("snapshot before create marks existed=false and restore deletes new file", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-cp-data-"));
  const ws = mkdtempSync(join(tmpdir(), "guild-cp-ws-"));
  const target = join(ws, "created.txt");

  const wrote = await executeTool(
    "write",
    { path: target, content: "brand new" },
    { dataDir, roomId: "room-a", sandbox: "full_access" },
  );
  assert.equal(wrote.isError, false);
  assert.equal(readFileSync(target, "utf8"), "brand new");

  const cps = listCheckpoints(dataDir, "room-a");
  assert.equal(cps.length, 1);
  assert.equal(cps[0]?.existed, false);
  assert.equal(cps[0]?.path, target);

  if (process.platform !== "win32") {
    const roomDir = join(dataDir, "checkpoints", "room-a");
    assert.equal(statSync(roomDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(roomDir, `${cps[0]!.id}.json`)).mode & 0o777, 0o600);
  }

  const restored = restoreCheckpoint(dataDir, "room-a", cps[0]!.id);
  assert.equal(restored.ok, true);
  if (restored.ok) assert.equal(restored.action, "deleted");
  assert.equal(existsSync(target), false);
});

test("snapshot before modify restores prior bytes faithfully", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-cp-mod-"));
  const ws = mkdtempSync(join(tmpdir(), "guild-cp-modws-"));
  const target = join(ws, "note.bin");
  const original = Buffer.from([0x00, 0x01, 0x68, 0x69, 0xff]);
  writeFileSync(target, original);

  const wrote = await executeTool(
    "write",
    { path: target, content: "overwritten" },
    { dataDir, roomId: "room-b", sandbox: "full_access" },
  );
  assert.equal(wrote.isError, false);
  assert.equal(readFileSync(target, "utf8"), "overwritten");

  const cps = listCheckpoints(dataDir, "room-b");
  assert.equal(cps.length, 1);
  assert.equal(cps[0]?.existed, true);
  assert.equal(cps[0]?.size, original.length);

  if (process.platform !== "win32") {
    const roomDir = join(dataDir, "checkpoints", "room-b");
    assert.equal(statSync(join(roomDir, cps[0]!.dataFile!)).mode & 0o777, 0o600);
  }

  const restored = restoreCheckpoint(dataDir, "room-b", cps[0]!.id);
  assert.equal(restored.ok, true);
  if (restored.ok) assert.equal(restored.action, "restored");
  assert.deepEqual(readFileSync(target), original);
});

test("cap pruning removes oldest snapshots and their backup files", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-cp-prune-"));
  const ws = mkdtempSync(join(tmpdir(), "guild-cp-prunews-"));
  const target = join(ws, "f.txt");
  writeFileSync(target, "v0");

  for (let i = 1; i <= 5; i++) {
    const snap = snapshotBeforeWrite({
      dataDir,
      roomId: "prune-room",
      targetPath: target,
      maxCheckpoints: 3,
    });
    assert.equal(snap.saved, true);
    writeFileSync(target, `v${i}`);
  }

  const cps = listCheckpoints(dataDir, "prune-room");
  assert.equal(cps.length, 3);
  const roomDir = join(dataDir, "checkpoints", "prune-room");
  const files = readdirSync(roomDir);
  assert.equal(files.filter((f) => f.endsWith(".json")).length, 3);
  assert.equal(files.filter((f) => f.endsWith(".bak")).length, 3);
});

test("files larger than 2MB are skipped with an explicit warning", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-cp-big-"));
  const ws = mkdtempSync(join(tmpdir(), "guild-cp-bigws-"));
  const target = join(ws, "big.bin");
  writeFileSync(target, Buffer.alloc(MAX_CHECKPOINT_BYTES + 1, 0x41));

  const out = await executeTool(
    "write",
    { path: target, content: "small now" },
    { dataDir, roomId: "big-room", sandbox: "full_access" },
  );
  assert.equal(out.isError, false);
  assert.match(out.text, /wrote /);
  assert.match(out.text, /checkpoint skipped/);
  assert.equal(readFileSync(target, "utf8"), "small now");
  assert.equal(listCheckpoints(dataDir, "big-room").length, 0);
});

test("restoreCheckpoint rejects path traversal ids and sanitizes roomId", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guild-cp-safe-"));
  assert.equal(restoreCheckpoint(dataDir, "r1", "../other/1").ok, false);
  assert.equal(restoreCheckpoint(dataDir, "r1", "a/b").ok, false);
  assert.equal(restoreCheckpoint(dataDir, "r1", "..").ok, false);
  assert.equal(restoreCheckpoint(dataDir, "r1", "").ok, false);
  assert.equal(restoreCheckpoint(dataDir, "r1", "nonexistent-id").ok, false);

  const ws = mkdtempSync(join(tmpdir(), "guild-cp-safews-"));
  const target = join(ws, "safe.txt");
  const snap = snapshotBeforeWrite({
    dataDir,
    roomId: "../../escape-room",
    targetPath: target,
  });
  assert.equal(snap.saved, true);
  if (snap.saved) {
    assert.ok(!snap.checkpoint.roomId.includes(".."));
    assert.ok(!snap.checkpoint.roomId.includes("/"));
  }
  assert.equal(existsSync(join(dataDir, "escape-room")), false);
});

test("write without dataDir skips checkpointing cleanly", async () => {
  const ws = mkdtempSync(join(tmpdir(), "guild-cp-nodata-"));
  const target = join(ws, "plain.txt");
  const out = await executeTool(
    "write",
    { path: target, content: "ok" },
    { sandbox: "full_access" },
  );
  assert.equal(out.isError, false);
  assert.equal(out.text, `wrote ${target} (2 bytes)`);
});
