import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RedisBus } from "../src/bus/redis.js";
import type { Running } from "../src/server.js";
import { Client, createRoom, joined, offer, start } from "./helpers.js";

// Two server instances that share nothing but Redis: peers on different instances must find each other.
const url = process.env.REDIS_URL;

describe.skipIf(!url)("multi-instance signalling over Redis", () => {
  let one: Running, two: Running;
  const buses: RedisBus[] = [];
  const clients: Client[] = [];

  beforeAll(async () => {
    buses.push(new RedisBus(url!), new RedisBus(url!));
    one = await start(buses[0]!, "one");
    two = await start(buses[1]!, "two");
  });
  afterAll(async () => {
    clients.forEach((c) => c.close());
    await Promise.all([one.close(), two.close()]);
    await Promise.all(buses.map((b) => b.close()));
  });

  it("connects a peer on instance one with a peer on instance two", async () => {
    const { token } = await createRoom(one.port);
    const a = await joined(one.port, token);
    const b = await joined(two.port, token);
    clients.push(a.client, b.client);
    expect(a.welcome.peerId.startsWith("one.")).toBe(true);
    expect(b.welcome).toMatchObject({ type: "welcome", peers: [a.welcome.peerId], polite: true });

    await a.client.next((m) => m.type === "peer-joined" && m.peerId === b.welcome.peerId);
    b.client.send({ type: "signal", data: offer });
    expect((await a.client.next((m) => m.type === "signal")).from).toBe(b.welcome.peerId);
  });

  it("enforces the two-seat limit across instances, even when joins race", async () => {
    const { token } = await createRoom(one.port);
    const results = await Promise.all([
      joined(one.port, token),
      joined(two.port, token),
      joined(one.port, token),
      joined(two.port, token),
    ]);
    clients.push(...results.map((r) => r.client));
    const admitted = results.filter((r) => r.welcome.type === "welcome");
    expect(admitted).toHaveLength(2);
    expect(results.filter((r) => r.welcome.code === "room-full")).toHaveLength(2);
  });

  it("moves a reconnecting caller's seat from one instance to the other", async () => {
    const { token } = await createRoom(one.port);
    const a = await joined(one.port, token);
    const b = await joined(one.port, token);
    clients.push(a.client, b.client);
    const again = await Client.connect(two.port);
    clients.push(again);
    again.send({ type: "join", token, resume: { peerId: b.welcome.peerId, key: b.welcome.resumeKey } });
    const welcome = await again.next((m) => m.type === "welcome");
    expect(welcome.peerId.startsWith("two.")).toBe(true);
    expect(await b.client.closed()).toBe(4006);
    await a.client.next((m) => m.type === "peer-joined" && m.peerId === welcome.peerId);
  });

  it("tells a peer on the other instance when someone leaves", async () => {
    const { token } = await createRoom(two.port);
    const a = await joined(one.port, token);
    const b = await joined(two.port, token);
    clients.push(a.client);
    b.client.close();
    await a.client.next((m) => m.type === "peer-left" && m.peerId === b.welcome.peerId);
  });
});

describe.skipIf(!url)("Redis room membership", () => {
  it("expires a member whose server stopped refreshing it, so the seat frees up", async () => {
    const bus = new RedisBus(url!, { memberTtlMs: 300 });
    const room = `ttl${Date.now()}`.padEnd(12, "x");
    try {
      expect(await bus.join(room, "crashed", 1)).toEqual({ ok: true, others: [] });
      expect(await bus.join(room, "late", 1)).toEqual({ ok: false });
      await new Promise((r) => setTimeout(r, 400));
      expect(await bus.join(room, "late", 1)).toEqual({ ok: true, others: [] });
    } finally {
      await bus.close();
    }
  });

  it("keeps a refreshed member", async () => {
    const bus = new RedisBus(url!, { memberTtlMs: 300 });
    const room = `ref${Date.now()}`.padEnd(12, "x");
    try {
      await bus.join(room, "alive", 1);
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 150));
        await bus.refresh(room, "alive");
      }
      expect(await bus.join(room, "other", 1)).toEqual({ ok: false });
    } finally {
      await bus.close();
    }
  });
});
