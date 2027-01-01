import WebSocket from "ws";
import type { RoomBus } from "../src/bus/types.js";
import { loadConfig } from "../src/config.js";
import type { HubOptions } from "../src/hub.js";
import { startServer, type Running } from "../src/server.js";

export const SECRET = "test-secret-that-is-long-enough-000000";

export async function start(bus: RoomBus, instanceId = "a", hub: Partial<HubOptions> = {}): Promise<Running> {
  const config = loadConfig({ PORT: "0", TOKEN_SECRET: SECRET, INSTANCE_ID: instanceId, STUN_URLS: "stun:stun.example.org:3478" });
  return startServer(config, bus, hub);
}

/** A test WebSocket client that records every server message and can wait for one. */
export class Client {
  readonly messages: any[] = [];
  closeCode?: number;
  private waiters: { match: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      this.messages.push(msg);
      this.waiters = this.waiters.filter((w) => (w.match(msg) ? (w.resolve(msg), false) : true));
    });
    ws.on("close", (code) => (this.closeCode = code));
  }

  static async connect(port: number): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return new Client(ws);
  }

  send(msg: unknown): void {
    this.ws.send(typeof msg === "string" ? msg : JSON.stringify(msg));
  }

  next(match: (m: any) => boolean, timeoutMs = 3000): Promise<any> {
    const found = this.messages.find(match);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(this.messages)}`)), timeoutMs);
      this.waiters.push({ match, resolve: (m) => (clearTimeout(timer), resolve(m)) });
    });
  }

  closed(timeoutMs = 3000): Promise<number> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve(this.closeCode ?? 0);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("socket did not close")), timeoutMs);
      this.ws.once("close", (code) => (clearTimeout(timer), resolve(code)));
    });
  }

  close(): void {
    this.ws.close();
  }
}

export async function createRoom(port: number): Promise<{ roomId: string; token: string }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: "POST" });
  if (res.status !== 201) throw new Error(`create room failed: ${res.status}`);
  return res.json() as Promise<{ roomId: string; token: string }>;
}

export async function joined(port: number, token: string): Promise<{ client: Client; welcome: any }> {
  const client = await Client.connect(port);
  client.send({ type: "join", token });
  const welcome = await client.next((m) => m.type === "welcome" || m.type === "error");
  return { client, welcome };
}

export const offer = { description: { type: "offer", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" } };
