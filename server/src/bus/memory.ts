import type { BusEvent, JoinResult, RoomBus } from "./types.js";

/** Single-process bus. Also the reference behaviour the Redis bus must match. */
export class MemoryBus implements RoomBus {
  private members = new Map<string, Set<string>>();
  private handlers = new Map<string, Set<(event: BusEvent) => void>>();

  async join(roomId: string, peerId: string, capacity: number): Promise<JoinResult> {
    const set = this.members.get(roomId) ?? new Set<string>();
    if (set.size >= capacity) return { ok: false };
    const others = [...set];
    set.add(peerId);
    this.members.set(roomId, set);
    return { ok: true, others };
  }

  async leave(roomId: string, peerId: string): Promise<void> {
    const set = this.members.get(roomId);
    if (!set) return;
    set.delete(peerId);
    if (set.size === 0) this.members.delete(roomId);
  }

  async refresh(): Promise<void> {}

  async publish(roomId: string, event: BusEvent): Promise<void> {
    // Deliver asynchronously, like Redis, so callers never rely on same-tick delivery.
    for (const handler of this.handlers.get(roomId) ?? []) queueMicrotask(() => handler(event));
  }

  async subscribe(roomId: string, handler: (event: BusEvent) => void) {
    const set = this.handlers.get(roomId) ?? new Set();
    set.add(handler);
    this.handlers.set(roomId, set);
    return async () => {
      set.delete(handler);
      if (set.size === 0) this.handlers.delete(roomId);
    };
  }

  async close(): Promise<void> {
    this.members.clear();
    this.handlers.clear();
  }
}
