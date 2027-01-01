import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { RoomBus } from "./bus/types.js";
import type { Config } from "./config.js";
import { createHttpHandler } from "./http.js";
import { Hub, type HubOptions } from "./hub.js";
import { MAX_MESSAGE_BYTES } from "./protocol.js";

export interface Running {
  server: Server;
  hub: Hub;
  port: number;
  close(): Promise<void>;
}

/** Wires HTTP, the WebSocket endpoint at /ws and the hub together, and starts listening. */
export async function startServer(
  config: Config,
  bus: RoomBus,
  hubOverrides: Partial<HubOptions> = {},
): Promise<Running> {
  const hub = new Hub(bus, { tokenSecret: config.tokenSecret, instanceId: config.instanceId, ...hubOverrides });
  const server = createServer(createHttpHandler(config, () => ({ connections: hub.connectionCount })));
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => hub.handle(ws));
  });

  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    server,
    hub,
    port,
    async close() {
      await hub.close();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
