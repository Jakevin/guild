import { EventEmitter } from "node:events";

export type RoomEventType = "message" | "live" | "approval" | "ready";

export type RoomEvent<T = unknown> = {
  type: RoomEventType;
  roomId: string;
  ts: string;
  payload: T;
};

const bus = new EventEmitter();
bus.setMaxListeners(0);

function channel(roomId: string): string {
  return `room:${roomId}`;
}

export function publishRoomEvent<T = unknown>(
  roomId: string,
  type: RoomEventType,
  payload: T,
): void {
  const id = roomId.trim();
  if (!id) return;
  const event: RoomEvent<T> = {
    type,
    roomId: id,
    ts: new Date().toISOString(),
    payload,
  };
  bus.emit(channel(id), event);
}

export function subscribeRoomEvents(
  roomId: string,
  cb: (event: RoomEvent) => void,
): () => void {
  const key = channel(roomId.trim());
  bus.on(key, cb);
  return () => {
    bus.off(key, cb);
  };
}
