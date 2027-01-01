import { randomBytes } from "node:crypto";

export interface Config {
  port: number;
  /** Secret used to sign room join tokens. Must be the same on every instance. */
  tokenSecret: string;
  tokenTtlSeconds: number;
  /** Redis URL for multi-instance mode; in-memory bus when empty. */
  redisUrl: string;
  stunUrls: string[];
  turnUrls: string[];
  /** coturn `static-auth-secret`; TURN is offered only when this and turnUrls are set. */
  turnSecret: string;
  turnTtlSeconds: number;
  /** Folder with the built web app; static serving is off when empty. */
  webDir: string;
  instanceId: string;
}

const list = (value: string | undefined): string[] =>
  (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const tokenSecret = env.TOKEN_SECRET ?? "";
  if (env.NODE_ENV === "production" && tokenSecret.length < 32) {
    throw new Error("TOKEN_SECRET must be set (32+ characters) in production");
  }
  return {
    port: Number(env.PORT ?? 8080),
    tokenSecret: tokenSecret || randomBytes(32).toString("hex"),
    tokenTtlSeconds: Number(env.TOKEN_TTL_SECONDS ?? 24 * 3600),
    redisUrl: env.REDIS_URL ?? "",
    stunUrls: env.STUN_URLS ? list(env.STUN_URLS) : ["stun:stun.l.google.com:19302"],
    turnUrls: list(env.TURN_URLS),
    turnSecret: env.TURN_SECRET ?? "",
    turnTtlSeconds: Number(env.TURN_TTL_SECONDS ?? 3600),
    webDir: env.WEB_DIR ?? "",
    instanceId: env.INSTANCE_ID ?? randomBytes(3).toString("hex"),
  };
}
