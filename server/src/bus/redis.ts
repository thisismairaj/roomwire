import { Redis } from "ioredis";
import type { BusEvent, JoinResult, RoomBus } from "./types.js";

/** A member not refreshed for this long is treated as gone (its server crashed without cleaning up). */
const DEFAULT_MEMBER_TTL_MS = 60_000;
const membersKey = (roomId: string) => `roomwire:room:${roomId}:peers`;
const channel = (roomId: string) => `roomwire:room:${roomId}`;

/**
 * Members live in a sorted set scored by their last refresh (Redis server time, so instance clocks
 * don't matter). The script drops stale members, then adds the new one only if there is space,
 * atomically, so two callers racing on two instances can never both take the last seat.
 * Returns the members already present, or nil when the room is full.
 */
const JOIN_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - tonumber(ARGV[3]))
local existing = redis.call('ZRANGE', KEYS[1], 0, -1)
if #existing >= tonumber(ARGV[2]) then return false end
redis.call('ZADD', KEYS[1], now, ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 2)
return existing
`;

const REFRESH_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  redis.call('ZADD', KEYS[1], now, ARGV[1])
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]) * 2)
end
return 1
`;

export class RedisBus implements RoomBus {
  private readonly pub: Redis;
  private readonly sub: Redis;
  private handlers = new Map<string, Set<(event: BusEvent) => void>>();

  private readonly memberTtlMs: number;

  constructor(url: string, options: { memberTtlMs?: number } = {}) {
    this.memberTtlMs = options.memberTtlMs ?? DEFAULT_MEMBER_TTL_MS;
    this.pub = new Redis(url, { maxRetriesPerRequest: 3 });
    // A connection in subscriber mode cannot run other commands, so it gets its own.
    this.sub = new Redis(url, { maxRetriesPerRequest: 3 });
    this.sub.on("message", (ch: string, raw: string) => {
      const roomId = ch.slice(channel("").length);
      let event: BusEvent;
      try {
        event = JSON.parse(raw) as BusEvent;
      } catch {
        return;
      }
      for (const handler of this.handlers.get(roomId) ?? []) handler(event);
    });
  }

  async join(roomId: string, peerId: string, capacity: number): Promise<JoinResult> {
    const result = (await this.pub.eval(JOIN_SCRIPT, 1, membersKey(roomId), peerId, capacity, this.memberTtlMs)) as
      | string[]
      | null;
    return result === null ? { ok: false } : { ok: true, others: result };
  }

  async leave(roomId: string, peerId: string): Promise<void> {
    await this.pub.zrem(membersKey(roomId), peerId);
  }

  async refresh(roomId: string, peerId: string): Promise<void> {
    await this.pub.eval(REFRESH_SCRIPT, 1, membersKey(roomId), peerId, this.memberTtlMs);
  }

  async publish(roomId: string, event: BusEvent): Promise<void> {
    await this.pub.publish(channel(roomId), JSON.stringify(event));
  }

  async subscribe(roomId: string, handler: (event: BusEvent) => void) {
    let set = this.handlers.get(roomId);
    if (!set) {
      set = new Set();
      this.handlers.set(roomId, set);
      await this.sub.subscribe(channel(roomId));
    }
    set.add(handler);
    return async () => {
      const current = this.handlers.get(roomId);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(roomId);
        await this.sub.unsubscribe(channel(roomId));
      }
    };
  }

  async close(): Promise<void> {
    this.handlers.clear();
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}
