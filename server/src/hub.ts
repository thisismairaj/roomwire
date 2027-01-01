import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import type { BusEvent, RoomBus } from "./bus/types.js";
import { CloseCode, clientMessage, type ErrorCode, type ServerMessage } from "./protocol.js";
import { TokenBucket } from "./rate-limit.js";
import { checkResumeKey, resumeKey, verifyToken } from "./tokens.js";

export interface HubOptions {
  tokenSecret: string;
  instanceId: string;
  capacity?: number;
  joinTimeoutMs?: number;
  heartbeatMs?: number;
  messagesPerSecond?: number;
  messageBurst?: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

type Peer = {
  ws: WebSocket;
  state: "pending" | "joining" | "joined" | "closed";
  id?: string;
  roomId?: string;
  alive: boolean;
  /** Replaced by a reconnect of the same caller: its seat is already released. */
  evicted?: boolean;
  bucket: TokenBucket;
  joinTimer?: NodeJS.Timeout;
};

type LocalRoom = {
  peers: Map<string, Peer>;
  /** Peers between "subscribed" and "joined"; keeps the subscription open while they join. */
  joining: number;
  unsubscribe: Promise<() => Promise<void>>;
};

/** Accepts browser WebSockets, admits them to rooms through the bus, and relays signalling messages. */
export class Hub {
  private readonly rooms = new Map<string, LocalRoom>();
  private readonly peers = new Set<Peer>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly o: Required<HubOptions>;

  constructor(private readonly bus: RoomBus, options: HubOptions) {
    this.o = {
      capacity: 2,
      joinTimeoutMs: 5000,
      heartbeatMs: 15000,
      messagesPerSecond: 30,
      messageBurst: 120,
      log: () => {},
      ...options,
    };
    this.heartbeat = setInterval(() => this.beat(), this.o.heartbeatMs);
    this.heartbeat.unref();
  }

  get connectionCount(): number {
    return this.peers.size;
  }

  handle(ws: WebSocket): void {
    const peer: Peer = {
      ws,
      state: "pending",
      alive: true,
      bucket: new TokenBucket(this.o.messagesPerSecond, this.o.messageBurst),
    };
    this.peers.add(peer);
    peer.joinTimer = setTimeout(() => peer.state === "pending" && this.fail(peer, "join-timeout"), this.o.joinTimeoutMs);
    ws.on("pong", () => (peer.alive = true));
    ws.on("message", (raw, isBinary) => this.onMessage(peer, raw.toString(), isBinary));
    ws.on("close", () => void this.onClose(peer));
    ws.on("error", (err) => this.o.log("socket error", { error: err.message }));
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeat);
    for (const peer of this.peers) peer.ws.terminate();
    await Promise.allSettled([...this.peers].map((p) => this.onClose(p)));
  }

  private onMessage(peer: Peer, raw: string, isBinary: boolean): void {
    if (peer.state === "closed") return;
    if (!peer.bucket.take()) return this.fail(peer, "rate-limited");
    let parsed;
    try {
      parsed = isBinary ? null : clientMessage.safeParse(JSON.parse(raw));
    } catch {
      parsed = null;
    }
    if (!parsed?.success) return this.fail(peer, "bad-message");
    const msg = parsed.data;

    if (msg.type === "join") {
      if (peer.state !== "pending") return this.fail(peer, "bad-message");
      const payload = verifyToken(msg.token, this.o.tokenSecret);
      if (!payload) return this.fail(peer, "bad-token");
      clearTimeout(peer.joinTimer);
      peer.state = "joining";
      this.join(peer, payload.roomId, msg.resume).catch((err: Error) => this.crash(peer, err));
      return;
    }
    // A signal is only valid after the server said welcome.
    if (peer.state !== "joined" || !peer.roomId || !peer.id) return this.fail(peer, "bad-message");
    this.bus
      .publish(peer.roomId, { kind: "signal", from: peer.id, data: msg.data })
      .catch((err: Error) => this.crash(peer, err));
  }

  private async join(peer: Peer, roomId: string, resume?: { peerId: string; key: string }): Promise<void> {
    const id = `${this.o.instanceId}.${randomBytes(6).toString("base64url")}`;
    // Subscribe before joining, so no event sent right after we join can be missed.
    const room = await this.openRoom(roomId);
    try {
      // A reconnecting caller often arrives before the server notices its old socket died (pings
      // run every 15s). With a valid resume key, release the old seat first so the caller isn't
      // turned away from their own call as "room full".
      if (resume && checkResumeKey(resume.peerId, resume.key, this.o.tokenSecret)) {
        await this.bus.leave(roomId, resume.peerId);
        await this.bus.publish(roomId, { kind: "evict", peerId: resume.peerId });
        await this.bus.publish(roomId, { kind: "left", peerId: resume.peerId });
      }
      const result = await this.bus.join(roomId, id, this.o.capacity);
      if (!result.ok) return this.fail(peer, "room-full");
      if (peer.state !== "joining") {
        // The socket closed while we were waiting on the bus.
        await this.bus.leave(roomId, id);
        return;
      }
      peer.id = id;
      peer.roomId = roomId;
      peer.state = "joined";
      room.peers.set(id, peer);
      this.send(peer, {
        type: "welcome",
        peerId: id,
        peers: result.others,
        polite: result.others.length > 0,
        resumeKey: resumeKey(id, this.o.tokenSecret),
      });
      await this.bus.publish(roomId, { kind: "joined", peerId: id });
      this.o.log("joined", { roomId, peerId: id, others: result.others.length });
    } finally {
      room.joining -= 1;
      await this.closeRoomIfIdle(roomId);
    }
  }

  /**
   * Returns this instance's subscription to the room, creating it if needed, and counts the caller
   * as joining. The count is taken synchronously, before any await, so the room can't be closed
   * underneath a caller who is still on the way in. The caller must decrement `joining`.
   */
  private async openRoom(roomId: string): Promise<LocalRoom> {
    let room = this.rooms.get(roomId);
    if (!room) {
      const created: LocalRoom = {
        peers: new Map(),
        joining: 0,
        unsubscribe: this.bus.subscribe(roomId, (event) => this.deliver(created, event)),
      };
      room = created;
      this.rooms.set(roomId, room);
    }
    room.joining += 1;
    try {
      await room.unsubscribe;
    } catch (err) {
      room.joining -= 1;
      if (this.rooms.get(roomId) === room) this.rooms.delete(roomId);
      throw err;
    }
    return room;
  }

  private async closeRoomIfIdle(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room || room.peers.size > 0 || room.joining > 0) return;
    this.rooms.delete(roomId);
    await (await room.unsubscribe)();
  }

  /** Fans one bus event out to this instance's sockets in the room, never back to its sender. */
  private deliver(room: LocalRoom, event: BusEvent): void {
    if (event.kind === "evict") {
      const old = room.peers.get(event.peerId);
      if (old) {
        old.evicted = true;
        this.fail(old, "replaced");
      }
      return;
    }
    for (const [id, peer] of room.peers) {
      if (event.kind === "signal") {
        if (event.from !== id) this.send(peer, { type: "signal", from: event.from, data: event.data });
      } else if (event.peerId !== id) {
        this.send(peer, { type: event.kind === "joined" ? "peer-joined" : "peer-left", peerId: event.peerId });
      }
    }
  }

  private async onClose(peer: Peer): Promise<void> {
    if (peer.state === "closed") return;
    const wasJoined = peer.state === "joined";
    peer.state = "closed";
    clearTimeout(peer.joinTimer);
    this.peers.delete(peer);
    const { roomId, id } = peer;
    if (!wasJoined || !roomId || !id) return;
    this.rooms.get(roomId)?.peers.delete(id);
    if (peer.evicted) {
      await this.closeRoomIfIdle(roomId).catch(() => {});
      return; // the reconnect already released the seat and told the room
    }
    try {
      await this.bus.leave(roomId, id);
      await this.bus.publish(roomId, { kind: "left", peerId: id });
    } catch (err) {
      this.o.log("leave failed", { roomId, error: (err as Error).message });
    }
    await this.closeRoomIfIdle(roomId).catch(() => {});
    this.o.log("left", { roomId, peerId: id });
  }

  private beat(): void {
    for (const peer of this.peers) {
      if (!peer.alive) {
        peer.ws.terminate();
        continue;
      }
      peer.alive = false;
      peer.ws.ping();
      if (peer.state === "joined" && peer.roomId && peer.id) {
        this.bus.refresh(peer.roomId, peer.id).catch((err: Error) => this.o.log("refresh failed", { error: err.message }));
      }
    }
  }

  private send(peer: Peer, msg: ServerMessage): void {
    if (peer.ws.readyState === peer.ws.OPEN) peer.ws.send(JSON.stringify(msg));
  }

  private fail(peer: Peer, code: ErrorCode): void {
    this.send(peer, { type: "error", code, message: code });
    peer.ws.close(CloseCode[code], code);
  }

  private crash(peer: Peer, err: Error): void {
    this.o.log("bus error", { error: err.message });
    peer.ws.close(1011, "server error");
  }
}
