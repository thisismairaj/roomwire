import type { SignalData } from "../protocol.js";

/** An event shared by every server instance that has a peer in the room. */
export type BusEvent =
  | { kind: "joined"; peerId: string }
  | { kind: "left"; peerId: string }
  /** The caller reconnected: whichever instance still holds this peer's old socket closes it. */
  | { kind: "evict"; peerId: string }
  | { kind: "signal"; from: string; data: SignalData };

export type JoinResult = { ok: true; others: string[] } | { ok: false };

/**
 * Room membership and message fan-out. The in-memory bus serves a single instance; the Redis bus
 * lets any number of instances share rooms, so two callers can land on different servers.
 */
export interface RoomBus {
  /** Adds the peer if the room has space. `others` are the peers already in the room. */
  join(roomId: string, peerId: string, capacity: number): Promise<JoinResult>;
  leave(roomId: string, peerId: string): Promise<void>;
  /** Keeps a member alive; members not refreshed for a minute expire (their server crashed). */
  refresh(roomId: string, peerId: string): Promise<void>;
  publish(roomId: string, event: BusEvent): Promise<void>;
  /** Returns an unsubscribe function. */
  subscribe(roomId: string, handler: (event: BusEvent) => void): Promise<() => Promise<void>>;
  close(): Promise<void>;
}
