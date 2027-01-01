import { FATAL_CLOSE, type ServerMessage, type SignalData } from "./protocol";

export type SignallingStatus =
  | { kind: "connecting" }
  | { kind: "joined"; peerId: string }
  | { kind: "reconnecting"; inMs: number }
  | { kind: "failed"; reason: string };

/**
 * WebSocket to the signalling server. Sends the room token as the first message (never in the URL,
 * so it stays out of server logs), and reconnects with exponential backoff after network drops.
 */
export class Signalling {
  private ws?: WebSocket;
  private attempt = 0;
  private timer?: number;
  private stopped = false;
  private joined = false;
  /** Our last seat, offered back on reconnect so the server can replace a socket it thinks is alive. */
  private resume?: { peerId: string; key: string };

  constructor(
    private readonly token: string,
    private readonly onMessage: (msg: ServerMessage) => void,
    private readonly onStatus: (status: SignallingStatus) => void,
  ) {}

  start(): void {
    this.stopped = false;
    this.open();
  }

  send(data: SignalData): void {
    if (this.joined && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "signal", data }));
  }

  stop(): void {
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.ws?.close(1000, "bye");
  }

  private open(): void {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    this.onStatus({ kind: "connecting" });
    const ws = new WebSocket(url);
    this.ws = ws;
    this.joined = false;
    ws.onopen = () => ws.send(JSON.stringify({ type: "join", token: this.token, resume: this.resume }));
    ws.onmessage = (event) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(event.data as string) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === "welcome") {
        this.joined = true;
        this.resume = { peerId: msg.peerId, key: msg.resumeKey };
        this.attempt = 0;
        this.onStatus({ kind: "joined", peerId: msg.peerId });
      }
      this.onMessage(msg);
    };
    ws.onclose = (event) => {
      if (this.ws !== ws || this.stopped) return;
      const fatal = FATAL_CLOSE[event.code];
      if (fatal) return this.onStatus({ kind: "failed", reason: fatal });
      const inMs = Math.min(10_000, 500 * 2 ** this.attempt) + Math.random() * 300;
      this.attempt += 1;
      this.onStatus({ kind: "reconnecting", inMs });
      this.timer = window.setTimeout(() => this.open(), inMs);
    };
  }
}
