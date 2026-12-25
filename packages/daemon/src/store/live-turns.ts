import { abortComputerGrant } from "../computer-grant.ts";
import { publishRoomEvent } from "../events.ts";

export type LiveStep = {
  name: string;
  detail: string;
  running?: boolean;
};

export type LiveTrace = {
  name: string;
  args?: Record<string, unknown>;
  text?: string;
  isError?: boolean;
  running?: boolean;
};

export type LiveTurn = {
  botId: string;
  thinking: string;
  steps: LiveStep[];
  startedAt?: string;
  /** Full-ish tool history for Trajectory. Stripped from GET /live. */
  traces?: LiveTrace[];
  /** Seat assignment text, kept so Continue can resume after Pause. */
  asked?: string;
  paused?: boolean;
  /** User message that started this turn. Shown on the live Deep diving row. */
  messageId?: string;
  /** 1:1 交辦 room when this live turn is a bot→bot hop. */
  peerId?: string;
  /** Mid-turn recap shown as a bubble while tools still run. */
  draft?: string;
  /** Waiting for the human to allow computer use. */
  grant?: "computer";
  /** Recovered from SQLite after a daemon restart. */
  interrupted?: boolean;
};

export type LiveTurnRow = {
  roomId: string;
  botId: string;
  payloadJson: string;
  updatedAt: string;
};

export type LiveTurnPersistence = {
  upsert(
    roomId: string,
    botId: string,
    payloadJson: string,
    updatedAt: string,
  ): void;
  delete(roomId: string, botId: string): void;
  clearRoom(roomId: string): void;
  listAll(): LiveTurnRow[];
};

export type InterruptedLiveTurn = {
  roomId: string;
  turn: LiveTurn;
  steers: string[];
  updatedAt: string;
};

type PersistedPayload = {
  turn: LiveTurn;
  steers: string[];
};

export class LiveTurnRegistry {
  private readonly liveTurns = new Map<string, Map<string, LiveTurn>>();
  private readonly pendingSteers = new Map<string, Map<string, string[]>>();
  private readonly interrupted = new Map<string, Map<string, InterruptedLiveTurn>>();
  private readonly botAborts = new Map<string, Map<string, AbortController>>();
  private readonly turnGroups = new Map<
    AbortSignal,
    { roomId: string; botIds: Set<string>; controller: AbortController }
  >();

  constructor(
    private readonly onRoomIdle: (roomId: string) => void,
    private readonly persistence?: LiveTurnPersistence,
  ) {
    if (this.persistence) this.loadInterrupted();
  }

  private loadInterrupted(): void {
    if (!this.persistence) return;
    for (const row of this.persistence.listAll()) {
      if (!row.roomId) continue;
      let parsed: PersistedPayload | LiveTurn | null = null;
      try {
        parsed = JSON.parse(row.payloadJson) as PersistedPayload | LiveTurn;
      } catch {
        this.persistence.delete(row.roomId, row.botId);
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;
      const turn: LiveTurn =
        "turn" in parsed && parsed.turn && typeof parsed.turn === "object"
          ? { ...parsed.turn, botId: parsed.turn.botId || row.botId, interrupted: true }
          : { ...(parsed as LiveTurn), botId: (parsed as LiveTurn).botId || row.botId, interrupted: true };
      const steers =
        "steers" in parsed && Array.isArray(parsed.steers)
          ? parsed.steers.filter((item): item is string => typeof item === "string")
          : [];
      let room = this.interrupted.get(row.roomId);
      if (!room) {
        room = new Map();
        this.interrupted.set(row.roomId, room);
      }
      room.set(row.botId, {
        roomId: row.roomId,
        turn,
        steers,
        updatedAt: row.updatedAt,
      });
    }
  }

  private persistSnapshot(roomId: string, botId: string): void {
    if (!this.persistence) return;
    const turn = this.liveTurns.get(roomId)?.get(botId);
    if (!turn) return;
    const payload: PersistedPayload = {
      turn,
      steers: this.peekSteers(roomId, botId),
    };
    this.persistence.upsert(
      roomId,
      botId,
      JSON.stringify(payload),
      new Date().toISOString(),
    );
  }

  private deleteSnapshot(roomId: string, botId: string): void {
    if (!this.persistence) return;
    this.persistence.delete(roomId, botId);
  }

  listInterruptedLiveTurns(roomId?: string): InterruptedLiveTurn[] {
    const out: InterruptedLiveTurn[] = [];
    if (roomId !== undefined) {
      const room = this.interrupted.get(roomId);
      if (!room) return out;
      return [...room.values()];
    }
    for (const room of this.interrupted.values()) {
      for (const entry of room.values()) out.push(entry);
    }
    return out;
  }

  dismissInterruptedLiveTurn(roomId: string, botId: string): boolean {
    const room = this.interrupted.get(roomId);
    const removed = Boolean(room?.delete(botId));
    if (room && room.size === 0) this.interrupted.delete(roomId);
    if (removed) this.deleteSnapshot(roomId, botId);
    return removed;
  }

  takeInterruptedLiveTurn(
    roomId: string,
    botId: string,
  ): InterruptedLiveTurn | null {
    const room = this.interrupted.get(roomId);
    const entry = room?.get(botId);
    if (!entry) return null;
    room?.delete(botId);
    if (room && room.size === 0) this.interrupted.delete(roomId);
    this.deleteSnapshot(roomId, botId);
    return entry;
  }

  setLiveTurn(roomId: string, turn: LiveTurn): void {
    let room = this.liveTurns.get(roomId);
    if (!room) {
      room = new Map();
      this.liveTurns.set(roomId, room);
    }
    const botId = turn.botId || "";
    room.set(botId, turn);
    this.persistSnapshot(roomId, botId);
    publishRoomEvent(roomId, "live", {
      action: turn.paused ? "pause" : "update",
      botId,
      paused: Boolean(turn.paused),
      grant: turn.grant,
    });
  }

  clearLiveTurn(roomId: string): void {
    this.liveTurns.delete(roomId);
    this.pendingSteers.delete(roomId);
    this.persistence?.clearRoom(roomId);
    publishRoomEvent(roomId, "live", { action: "clear" });
  }

  dropLiveBotTurn(roomId: string, botId: string): void {
    const live = this.liveTurns.get(roomId);
    if (!live) return;
    live.delete(botId);
    if (live.size === 0) this.liveTurns.delete(roomId);
    const steers = this.pendingSteers.get(roomId);
    steers?.delete(botId);
    if (steers && steers.size === 0) this.pendingSteers.delete(roomId);
    this.deleteSnapshot(roomId, botId);
    publishRoomEvent(roomId, "live", { action: "drop", botId });
  }

  getLiveTurn(roomId: string): LiveTurn | null {
    const room = this.liveTurns.get(roomId);
    if (!room || room.size === 0) return null;
    return [...room.values()][room.size - 1] ?? null;
  }

  getLiveBotTurn(roomId: string, botId: string): LiveTurn | null {
    return this.liveTurns.get(roomId)?.get(botId) ?? null;
  }

  listLiveRoomTurns(roomId: string): LiveTurn[] {
    return [...(this.liveTurns.get(roomId)?.values() ?? [])];
  }

  listLiveTurns(): { roomId: string; turn: LiveTurn }[] {
    const out: { roomId: string; turn: LiveTurn }[] = [];
    for (const [roomId, room] of this.liveTurns) {
      for (const turn of room.values()) out.push({ roomId, turn });
    }
    return out;
  }

  activeBotRoomIds(botId: string): string[] {
    const rooms = new Set<string>([...this.liveTurns.keys(), ...this.botAborts.keys()]);
    return [...rooms].filter(
      (roomId) =>
        this.liveTurns.get(roomId)?.has(botId) ||
        this.botAborts.get(roomId)?.has(botId),
    );
  }

  private bindBotAbort(
    roomId: string,
    botId: string,
    controller: AbortController,
  ): void {
    let room = this.botAborts.get(roomId);
    if (!room) {
      room = new Map();
      this.botAborts.set(roomId, room);
    }
    const prev = room.get(botId);
    if (prev && prev !== controller && !prev.signal.aborted) prev.abort();
    room.set(botId, controller);
  }

  beginTurn(roomId: string, botIds: string[] = [""]): AbortSignal {
    const controller = new AbortController();
    const ids = botIds.length ? botIds : [""];
    this.turnGroups.set(controller.signal, {
      roomId,
      botIds: new Set(ids),
      controller,
    });
    return controller.signal;
  }

  /**
   * Per-seat AbortController, child of the turn group. Pause/Stop one bot
   * without taking the rest of the wave down.
   */
  armBotTurn(roomId: string, botId: string, parent: AbortSignal): AbortSignal {
    const controller = new AbortController();
    const onParent = () => {
      if (!controller.signal.aborted) controller.abort();
    };
    if (parent.aborted) onParent();
    else parent.addEventListener("abort", onParent, { once: true });
    this.bindBotAbort(roomId, botId, controller);
    const group = this.turnGroups.get(parent);
    if (group && group.roomId === roomId) group.botIds.add(botId);
    return controller.signal;
  }

  adoptTurn(roomId: string, botId: string, signal: AbortSignal): void {
    const group = this.turnGroups.get(signal);
    if (!group || group.roomId !== roomId) return;
    group.botIds.add(botId);
  }

  private dropBotLive(roomId: string, botId: string): boolean {
    const live = this.liveTurns.get(roomId);
    const steers = this.pendingSteers.get(roomId);
    const room = this.botAborts.get(roomId);
    const hadLive = Boolean(live?.delete(botId));
    steers?.delete(botId);
    room?.delete(botId);
    if (live && live.size === 0) this.liveTurns.delete(roomId);
    if (steers && steers.size === 0) this.pendingSteers.delete(roomId);
    if (room && room.size === 0) this.botAborts.delete(roomId);
    for (const [sig, group] of this.turnGroups) {
      if (group.roomId !== roomId || !group.botIds.has(botId)) continue;
      group.botIds.delete(botId);
      if (group.botIds.size === 0) this.turnGroups.delete(sig);
    }
    return hadLive;
  }

  abortTurn(roomId: string, botId?: string): boolean {
    abortComputerGrant(roomId, botId);
    if (botId) {
      const controller = this.botAborts.get(roomId)?.get(botId);
      const hadLive = this.dropBotLive(roomId, botId);
      if (controller && !controller.signal.aborted) controller.abort();
      this.deleteSnapshot(roomId, botId);
      publishRoomEvent(roomId, "live", { action: "abort", botId });
      this.notifyIfIdle(roomId);
      return hadLive || Boolean(controller);
    }
    const room = this.botAborts.get(roomId);
    this.botAborts.delete(roomId);
    this.liveTurns.delete(roomId);
    this.pendingSteers.delete(roomId);
    this.persistence?.clearRoom(roomId);
    publishRoomEvent(roomId, "live", { action: "abort" });
    let aborted = false;
    const seen = new Set<AbortController>();
    for (const [sig, group] of [...this.turnGroups]) {
      if (group.roomId !== roomId) continue;
      this.turnGroups.delete(sig);
      if (!group.controller.signal.aborted) {
        group.controller.abort();
        aborted = true;
      }
      seen.add(group.controller);
    }
    for (const controller of room?.values() ?? []) {
      if (seen.has(controller)) continue;
      seen.add(controller);
      if (!controller.signal.aborted) {
        controller.abort();
        aborted = true;
      }
    }
    this.notifyIfIdle(roomId);
    return aborted || Boolean(room);
  }

  pauseTurn(roomId: string, botId?: string): boolean {
    const ids = botId
      ? [botId]
      : [...(this.liveTurns.get(roomId)?.keys() ?? [])];
    let any = false;
    for (const id of ids) {
      if (!id) continue;
      const live = this.getLiveBotTurn(roomId, id);
      if (!live) continue;
      const traces = (live.traces || []).map((tr) =>
        tr.running ? { ...tr, running: false, text: tr.text || "paused" } : tr,
      );
      const steps = (live.steps || []).map((step) =>
        step.running ? { ...step, running: false } : step,
      );
      this.setLiveTurn(roomId, {
        ...live,
        traces,
        steps,
        paused: true,
      });
      const controller = this.botAborts.get(roomId)?.get(id);
      this.botAborts.get(roomId)?.delete(id);
      const room = this.botAborts.get(roomId);
      if (room && room.size === 0) this.botAborts.delete(roomId);
      if (controller && !controller.signal.aborted) controller.abort();
      any = true;
    }
    return any;
  }

  endTurn(roomId: string, signal?: AbortSignal): void {
    const group = signal ? this.turnGroups.get(signal) : undefined;
    if (group && signal) {
      this.turnGroups.delete(signal);
      const room = this.botAborts.get(roomId);
      const live = this.liveTurns.get(roomId);
      const steers = this.pendingSteers.get(roomId);
      for (const botId of group.botIds) {
        if (live?.get(botId)?.paused) {
          room?.delete(botId);
          continue;
        }
        room?.delete(botId);
        live?.delete(botId);
        steers?.delete(botId);
        this.deleteSnapshot(roomId, botId);
      }
      if (room && room.size === 0) this.botAborts.delete(roomId);
      if (live && live.size === 0) this.liveTurns.delete(roomId);
      if (steers && steers.size === 0) this.pendingSteers.delete(roomId);
      if (!group.controller.signal.aborted) group.controller.abort();
      publishRoomEvent(roomId, "live", { action: "end" });
    } else {
      const live = this.liveTurns.get(roomId);
      const kept = new Map<string, LiveTurn>();
      for (const [id, turn] of live ?? []) {
        if (turn.paused) kept.set(id, turn);
        else this.deleteSnapshot(roomId, id);
      }
      this.botAborts.delete(roomId);
      if (kept.size) {
        this.liveTurns.set(roomId, kept);
        publishRoomEvent(roomId, "live", { action: "end" });
      } else {
        this.clearLiveTurn(roomId);
      }
    }
    this.notifyIfIdle(roomId);
  }

  private notifyIfIdle(roomId: string): void {
    if (this.botAborts.get(roomId)?.size) return;
    if (this.liveTurns.get(roomId)?.size) return;
    this.onRoomIdle(roomId);
  }

  pushSteer(roomId: string, text: string, botId?: string): void {
    const body = text.trim();
    if (!body) return;
    let room = this.pendingSteers.get(roomId);
    if (!room) {
      room = new Map();
      this.pendingSteers.set(roomId, room);
    }
    const ids = botId
      ? [botId]
      : this.listLiveRoomTurns(roomId).map((turn) => turn.botId).filter(Boolean);
    const targets = ids.length ? ids : [""];
    for (const id of targets) {
      const list = room.get(id) ?? [];
      list.push(body);
      room.set(id, list);
      this.persistSnapshot(roomId, id);
    }
    publishRoomEvent(roomId, "live", { action: "steer", botId: botId || undefined });
  }

  drainSteers(roomId: string, botId?: string): string[] {
    const room = this.pendingSteers.get(roomId);
    if (!room) return [];
    if (botId !== undefined) {
      const list = room.get(botId) ?? (botId ? room.get("") ?? [] : []);
      room.delete(botId);
      if (botId) room.delete("");
      if (room.size === 0) this.pendingSteers.delete(roomId);
      this.persistSnapshot(roomId, botId);
      return list;
    }
    const drainedIds = [...room.keys()];
    const all = [...room.values()].flat();
    this.pendingSteers.delete(roomId);
    for (const id of drainedIds) this.persistSnapshot(roomId, id);
    return all;
  }

  peekSteers(roomId: string, botId?: string): string[] {
    const room = this.pendingSteers.get(roomId);
    if (!room) return [];
    if (botId !== undefined) return room.get(botId) ?? [];
    return [...room.values()].flat();
  }
}
