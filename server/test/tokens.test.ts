import { describe, expect, it } from "vitest";
import { createToken, isRoomId, newRoomId, verifyToken } from "../src/tokens.js";

const secret = "s".repeat(40);

describe("room tokens", () => {
  it("round-trips a room id", () => {
    const roomId = newRoomId();
    expect(isRoomId(roomId)).toBe(true);
    expect(verifyToken(createToken(roomId, secret, 60), secret)?.roomId).toBe(roomId);
  });

  it("rejects an expired token", () => {
    const token = createToken(newRoomId(), secret, 60, Date.now() - 61_000);
    expect(verifyToken(token, secret)).toBeNull();
  });

  it("rejects a token signed with another secret", () => {
    expect(verifyToken(createToken(newRoomId(), "other".repeat(10), 60), secret)).toBeNull();
  });

  it("rejects a token whose payload was edited", () => {
    const [, signature] = createToken(newRoomId(), secret, 60).split(".");
    const forged = Buffer.from(JSON.stringify({ roomId: "aaaaaaaaaaaa", exp: 9e9 })).toString("base64url");
    expect(verifyToken(`${forged}.${signature}`, secret)).toBeNull();
  });

  it.each(["", "abc", "a.b.c", "x".repeat(600), "bm9wZQ.bm9wZQ"])("rejects malformed input %#", (token) => {
    expect(verifyToken(token, secret)).toBeNull();
  });
});
