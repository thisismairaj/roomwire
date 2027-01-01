import { z } from "zod";

/** Largest WebSocket message the server accepts (an SDP offer is usually 2-6 KB). */
export const MAX_MESSAGE_BYTES = 16 * 1024;

const description = z.object({
  type: z.enum(["offer", "answer", "pranswer", "rollback"]),
  sdp: z.string().max(MAX_MESSAGE_BYTES).optional(),
});

const candidate = z.object({
  candidate: z.string().max(2048),
  sdpMid: z.string().max(64).nullable().optional(),
  sdpMLineIndex: z.number().int().min(0).max(255).nullable().optional(),
  usernameFragment: z.string().max(256).nullable().optional(),
});

/** What a browser may send. Anything else closes the socket. */
export const clientMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("join"),
    token: z.string().max(512),
    /** Sent on reconnect: takes back the caller's old seat if the server hasn't noticed it dropped yet. */
    resume: z.object({ peerId: z.string().max(64), key: z.string().max(128) }).optional(),
  }),
  z.object({
    type: z.literal("signal"),
    data: z.union([
      z.object({ description }),
      z.object({ candidate: candidate.nullable() }),
    ]),
  }),
]);

export type ClientMessage = z.infer<typeof clientMessage>;
export type SignalData = Extract<ClientMessage, { type: "signal" }>["data"];

/** What the server sends. */
export type ServerMessage =
  | { type: "welcome"; peerId: string; peers: string[]; polite: boolean; resumeKey: string }
  | { type: "peer-joined"; peerId: string }
  | { type: "peer-left"; peerId: string }
  | { type: "signal"; from: string; data: SignalData }
  | { type: "error"; code: ErrorCode; message: string };

export type ErrorCode = "bad-token" | "room-full" | "bad-message" | "rate-limited" | "join-timeout" | "replaced";

/** WebSocket close codes in the private range 4000-4999. */
export const CloseCode: Record<ErrorCode, number> = {
  "bad-token": 4001,
  "room-full": 4002,
  "bad-message": 4003,
  "rate-limited": 4004,
  "join-timeout": 4005,
  replaced: 4006,
};
