import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryBus } from "../src/bus/memory.js";
import type { Running } from "../src/server.js";
import { createRoom, start } from "./helpers.js";

let srv: Running;
let base: string;
beforeAll(async () => {
  srv = await start(new MemoryBus());
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(() => srv.close());

describe("HTTP API", () => {
  it("creates a room with a token", async () => {
    const room = await createRoom(srv.port);
    expect(room.roomId).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(room.token.split(".")).toHaveLength(2);
  });

  it("only allows POST on /api/rooms", async () => {
    expect((await fetch(`${base}/api/rooms`)).status).toBe(405);
  });

  it("returns ICE servers for a valid room token only", async () => {
    const { token } = await createRoom(srv.port);
    const ok = await fetch(`${base}/api/ice`, { headers: { Authorization: `Bearer ${token}` } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ iceServers: [{ urls: ["stun:stun.example.org:3478"] }] });
    expect((await fetch(`${base}/api/ice`, { headers: { Authorization: "Bearer nope" } })).status).toBe(401);
  });

  it("reports health", async () => {
    expect(await (await fetch(`${base}/healthz`)).json()).toMatchObject({ ok: true, instance: "a" });
  });

  it("rate-limits room creation per client", async () => {
    let status = 0;
    for (let i = 0; i < 25 && status !== 429; i++) status = (await fetch(`${base}/api/rooms`, { method: "POST" })).status;
    expect(status).toBe(429);
  });
});
