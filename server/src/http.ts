import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Config } from "./config.js";
import { WindowCounter } from "./rate-limit.js";
import { createToken, newRoomId, verifyToken } from "./tokens.js";
import { iceServers } from "./turn.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(self), microphone=(self), display-capture=(self)",
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Client IP for rate limiting. Trusts the first X-Forwarded-For hop only when TRUST_PROXY is set. */
function clientIp(req: IncomingMessage): string {
  const forwarded = process.env.TRUST_PROXY ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim() : "";
  return forwarded || req.socket.remoteAddress || "unknown";
}

export function createHttpHandler(config: Config, stats: () => Record<string, unknown>) {
  const roomLimiter = new WindowCounter(20, 60_000);
  const iceLimiter = new WindowCounter(60, 60_000);
  const webRoot = config.webDir ? resolve(config.webDir) : "";

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname === "/healthz") return json(res, 200, { ok: true, instance: config.instanceId, ...stats() });

      if (url.pathname === "/api/rooms") {
        if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
        if (!roomLimiter.hit(clientIp(req))) return json(res, 429, { error: "too many rooms, try again in a minute" });
        const roomId = newRoomId();
        const token = createToken(roomId, config.tokenSecret, config.tokenTtlSeconds);
        return json(res, 201, { roomId, token, expiresIn: config.tokenTtlSeconds });
      }

      if (url.pathname === "/api/ice") {
        if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
        if (!iceLimiter.hit(clientIp(req))) return json(res, 429, { error: "too many requests" });
        const payload = verifyToken(req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "", config.tokenSecret);
        if (!payload) return json(res, 401, { error: "invalid or expired room link" });
        return json(res, 200, { iceServers: iceServers(config, payload.roomId) });
      }

      if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
      if (!webRoot || (req.method !== "GET" && req.method !== "HEAD")) return json(res, 404, { error: "not found" });
      return serveStatic(webRoot, url.pathname, req.method === "HEAD", res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) json(res, 500, { error: "server error" });
      else res.end();
    }
  };
}

/** Serves files from the built web app; unknown paths get index.html so client routes like /r/<id> work. */
async function serveStatic(root: string, pathname: string, headOnly: boolean, res: ServerResponse): Promise<void> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return json(res, 400, { error: "bad path" });
  }
  const candidate = resolve(join(root, normalize(decoded)));
  const inside = candidate === root || candidate.startsWith(root + sep);
  let file = inside ? candidate : "";
  if (file) {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) file = "";
  }
  const isAsset = file.includes(`${sep}assets${sep}`);
  if (!file) file = join(root, "index.html");
  const exists = await stat(file).then((i) => i.isFile()).catch(() => false);
  if (!exists) return json(res, 404, { error: "web app not built" });
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    // Vite puts a content hash in asset names, so those can be cached forever.
    "Cache-Control": isAsset ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (headOnly) return void res.end();
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
}
