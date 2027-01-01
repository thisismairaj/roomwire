import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { iceServers, turnCredentials } from "../src/turn.js";

describe("TURN credentials", () => {
  it("uses the coturn REST format: expiry:label and base64 HMAC-SHA1", () => {
    const now = 1_700_000_000_000;
    const { username, credential } = turnCredentials("turn-secret", "room1", 3600, now);
    expect(username).toBe(`${1_700_000_000 + 3600}:room1`);
    expect(credential).toBe(createHmac("sha1", "turn-secret").update(username).digest("base64"));
  });

  it("offers TURN only when urls and a secret are configured", () => {
    const stunOnly = iceServers(loadConfig({}), "r");
    expect(stunOnly).toHaveLength(1);
    const withTurn = iceServers(loadConfig({ TURN_URLS: "turn:t.example.org:3478", TURN_SECRET: "x" }), "r");
    expect(withTurn[1]).toMatchObject({ urls: ["turn:t.example.org:3478"], username: expect.stringMatching(/:r$/) });
  });
});

describe("config", () => {
  it("refuses to start in production without a real token secret", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/TOKEN_SECRET/);
  });
});
