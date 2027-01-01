import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryBus } from "../src/bus/memory.js";
import type { Running } from "../src/server.js";
import { createToken } from "../src/tokens.js";
import { Client, createRoom, joined, offer, SECRET, start } from "./helpers.js";

let srv: Running;
const open: Client[] = [];
const track = <T extends { client: Client }>(x: T) => (open.push(x.client), x);

beforeEach(async () => {
  srv = await start(new MemoryBus(), "a", { joinTimeoutMs: 300 });
});
afterEach(async () => {
  open.splice(0).forEach((c) => c.close());
  await srv.close();
});

describe("signalling", () => {
  it("admits two peers, tells each about the other, and relays signals both ways", async () => {
    const { token } = await createRoom(srv.port);
    const a = track(await joined(srv.port, token));
    expect(a.welcome).toMatchObject({ type: "welcome", peers: [], polite: false });

    const b = track(await joined(srv.port, token));
    expect(b.welcome).toMatchObject({ peers: [a.welcome.peerId], polite: true });
    await a.client.next((m) => m.type === "peer-joined" && m.peerId === b.welcome.peerId);

    b.client.send({ type: "signal", data: offer });
    expect(await a.client.next((m) => m.type === "signal")).toEqual({ type: "signal", from: b.welcome.peerId, data: offer });

    const answer = { description: { type: "answer", sdp: "v=0\r\n" } };
    a.client.send({ type: "signal", data: answer });
    expect((await b.client.next((m) => m.type === "signal")).data).toEqual(answer);
    // Never echoed back to the sender.
    expect(b.client.messages.filter((m) => m.type === "signal")).toHaveLength(1);
  });

  it("turns away a third peer with room-full", async () => {
    const { token } = await createRoom(srv.port);
    track(await joined(srv.port, token));
    track(await joined(srv.port, token));
    const c = track(await joined(srv.port, token));
    expect(c.welcome).toMatchObject({ type: "error", code: "room-full" });
    expect(await c.client.closed()).toBe(4002);
  });

  it("frees the seat and tells the other peer when someone leaves", async () => {
    const { token } = await createRoom(srv.port);
    const a = track(await joined(srv.port, token));
    const b = track(await joined(srv.port, token));
    b.client.close();
    await a.client.next((m) => m.type === "peer-left" && m.peerId === b.welcome.peerId);
    const c = track(await joined(srv.port, token));
    expect(c.welcome).toMatchObject({ type: "welcome", peers: [a.welcome.peerId] });
  });

  it("lets a reconnecting caller take back their seat before the server noticed the drop", async () => {
    const { token } = await createRoom(srv.port);
    const a = track(await joined(srv.port, token));
    const b = track(await joined(srv.port, token));
    // b's network dropped but its old socket still looks alive to the server: a plain rejoin is refused...
    const plain = track(await joined(srv.port, token));
    expect(plain.welcome.code).toBe("room-full");
    // ...but with b's resume key the new socket replaces the old one.
    const client = await Client.connect(srv.port);
    open.push(client);
    client.send({ type: "join", token, resume: { peerId: b.welcome.peerId, key: b.welcome.resumeKey } });
    const welcome = await client.next((m) => m.type === "welcome");
    expect(welcome.peers).toEqual([a.welcome.peerId]);
    expect(await b.client.closed()).toBe(4006);
    await a.client.next((m) => m.type === "peer-left" && m.peerId === b.welcome.peerId);
    await a.client.next((m) => m.type === "peer-joined" && m.peerId === welcome.peerId);
  });

  it("ignores a resume key that doesn't match the peer", async () => {
    const { token } = await createRoom(srv.port);
    track(await joined(srv.port, token));
    const b = track(await joined(srv.port, token));
    const client = await Client.connect(srv.port);
    open.push(client);
    client.send({ type: "join", token, resume: { peerId: b.welcome.peerId, key: "forged" } });
    expect((await client.next((m) => m.type === "error")).code).toBe("room-full");
    expect(b.client.ws.readyState).toBe(1);
  });

  it("keeps rooms apart", async () => {
    const one = await createRoom(srv.port);
    const two = await createRoom(srv.port);
    const a = track(await joined(srv.port, one.token));
    const b = track(await joined(srv.port, two.token));
    expect(b.welcome.peers).toEqual([]);
    b.client.send({ type: "signal", data: offer });
    await new Promise((r) => setTimeout(r, 100));
    expect(a.client.messages.some((m) => m.type === "signal" || m.type === "peer-joined")).toBe(false);
  });

  it.each([
    ["a forged token", { type: "join", token: "abc.def" }, 4001],
    ["an expired token", { type: "join", token: createToken("aaaaaaaaaaaa", SECRET, 1, Date.now() - 5000) }, 4001],
    ["a signal before joining", { type: "signal", data: offer }, 4003],
    ["an unknown message type", { type: "hello" }, 4003],
    ["invalid JSON", "{not json", 4003],
  ])("closes the socket on %s", async (_name, msg, code) => {
    const client = await Client.connect(srv.port);
    open.push(client);
    client.send(msg);
    expect(await client.closed()).toBe(code);
  });

  it("closes a socket that never sends join", async () => {
    const client = await Client.connect(srv.port);
    open.push(client);
    expect(await client.closed()).toBe(4005);
  });

  it("closes a socket that floods messages", async () => {
    const { token } = await createRoom(srv.port);
    const a = track(await joined(srv.port, token));
    for (let i = 0; i < 300; i++) a.client.send({ type: "signal", data: { candidate: null } });
    expect(await a.client.closed()).toBe(4004);
  });

  it("rejects oversized messages", async () => {
    const { token } = await createRoom(srv.port);
    const a = track(await joined(srv.port, token));
    a.client.send({ type: "signal", data: { description: { type: "offer", sdp: "x".repeat(20_000) } } });
    expect(await a.client.closed()).toBe(1009);
  });
});
