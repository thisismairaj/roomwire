import { MemoryBus } from "./bus/memory.js";
import { RedisBus } from "./bus/redis.js";
import { loadConfig } from "./config.js";
import { startServer } from "./server.js";

const config = loadConfig();
const bus = config.redisUrl ? new RedisBus(config.redisUrl) : new MemoryBus();
const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), instance: config.instanceId, msg, ...extra }));

const running = await startServer(config, bus, { log });
log("listening", {
  port: running.port,
  bus: config.redisUrl ? "redis" : "memory",
  turn: Boolean(config.turnUrls.length && config.turnSecret),
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log("shutting down", { signal });
  await running.close();
  await bus.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
