import { createHmac } from "node:crypto";
import type { Config } from "./config.js";

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/**
 * Time-limited TURN credentials in the "TURN REST API" format that coturn accepts with
 * `use-auth-secret`: username = "<expiry>:<label>", credential = base64(HMAC-SHA1(secret, username)).
 * The long-term secret never leaves the server.
 */
export function turnCredentials(secret: string, label: string, ttlSeconds: number, now = Date.now()) {
  const username = `${Math.floor(now / 1000) + ttlSeconds}:${label}`;
  const credential = createHmac("sha1", secret).update(username).digest("base64");
  return { username, credential };
}

export function iceServers(config: Config, label: string, now = Date.now()): IceServer[] {
  const servers: IceServer[] = [];
  if (config.stunUrls.length) servers.push({ urls: config.stunUrls });
  if (config.turnUrls.length && config.turnSecret) {
    servers.push({ urls: config.turnUrls, ...turnCredentials(config.turnSecret, label, config.turnTtlSeconds, now) });
  }
  return servers;
}
