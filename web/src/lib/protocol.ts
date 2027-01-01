// Mirrors server/src/protocol.ts (the wire format). Keep the two in step.
export type SignalData =
  | { description: { type: RTCSdpType; sdp?: string } }
  | { candidate: RTCIceCandidateInit | null };

export type ServerMessage =
  | { type: "welcome"; peerId: string; peers: string[]; polite: boolean; resumeKey: string }
  | { type: "peer-joined"; peerId: string }
  | { type: "peer-left"; peerId: string }
  | { type: "signal"; from: string; data: SignalData }
  | { type: "error"; code: string; message: string };

/** Close codes after which reconnecting cannot help. */
export const FATAL_CLOSE: Record<number, string> = {
  4001: "This call link is invalid or has expired.",
  4002: "This call already has two people in it.",
};
