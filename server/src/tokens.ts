import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** A room join token: `<base64url payload>.<base64url HMAC-SHA256>`. Holding it lets you join one room until it expires. */
export interface TokenPayload {
  roomId: string;
  /** Expiry, seconds since the epoch. */
  exp: number;
}

const ROOM_ID = /^[A-Za-z0-9_-]{10,32}$/;

export const isRoomId = (value: string): boolean => ROOM_ID.test(value);

export function newRoomId(): string {
  return randomBytes(9).toString("base64url"); // 12 characters
}

function sign(data: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(data).digest();
}

export function createToken(roomId: string, secret: string, ttlSeconds: number, now = Date.now()): string {
  const payload: TokenPayload = { roomId, exp: Math.floor(now / 1000) + ttlSeconds };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, secret).toString("base64url")}`;
}

/** Returns the payload when the token is well formed, correctly signed and not expired; otherwise null. */
export function verifyToken(token: string, secret: string, now = Date.now()): TokenPayload | null {
  if (typeof token !== "string" || token.length > 512) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  const expected = sign(body, secret);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenPayload;
    if (typeof payload.roomId !== "string" || !isRoomId(payload.roomId)) return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * A per-peer secret that proves "I am the caller who had this seat". Derived from the peer id, so
 * the server can check it without storing anything. Only ever sent to that peer.
 */
export function resumeKey(peerId: string, secret: string): string {
  return createHmac("sha256", secret).update(`resume:${peerId}`).digest("base64url");
}

export function checkResumeKey(peerId: string, key: string, secret: string): boolean {
  const expected = Buffer.from(resumeKey(peerId, secret));
  const given = Buffer.from(key);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
