// End-to-end smoke test: two real Chrome tabs with fake camera/mic make a call through the built app.
// With REDIS_URL set, the two tabs connect to two different server instances that share only Redis.
// With E2E_PORTS=8081,8082 it tests servers that are already running (e.g. docker compose) instead.
//   npm run build && npm run e2e            (CHROME_PATH overrides the browser path)
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import puppeteer from "puppeteer-core";

const CHROME =
  process.env.CHROME_PATH ??
  [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find(existsSync);
if (!CHROME) throw new Error("Chrome not found; set CHROME_PATH");

const redis = process.env.REDIS_URL ?? "";
const external = process.env.E2E_PORTS?.split(",").map(Number);
const ports = external ?? (redis ? [8191, 8192] : [8191]);
const servers = (external ? [] : ports).map((port, i) =>
  spawn(process.execPath, ["server/dist/index.js"], {
    env: { ...process.env, PORT: String(port), WEB_DIR: "web/dist", TOKEN_SECRET: "e2e-secret-".padEnd(40, "x"), REDIS_URL: redis, INSTANCE_ID: `s${i + 1}` },
    stdio: ["ignore", "pipe", "inherit"],
  }),
);

async function waitHealthy(port) {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error(`server on ${port} did not start`);
}

async function remoteVideoSize(page) {
  return page.$eval("video.remote", (v) => ({ w: v.videoWidth, h: v.videoHeight, t: v.currentTime }));
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [...(process.env.CI ? ["--no-sandbox"] : []), "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--no-first-run", "--auto-select-desktop-capture-source=Entire screen", "--auto-accept-this-tab-capture"],
});
let failed = false;
try {
  await Promise.all(ports.map(waitHealthy));
  const a = await (await browser.createBrowserContext()).newPage();
  const b = await (await browser.createBrowserContext()).newPage();
  // E2E_DEBUG=1 prints the tabs' console output.
  for (const [n, pg] of [["A", a], ["B", b]]) pg.on("console", (m) => process.env.E2E_DEBUG && console.log(n, m.type(), m.text()));

  await a.goto(`http://localhost:${ports[0]}/`);
  await a.click("button.primary");
  await a.waitForSelector('[data-phase="waiting"]', { timeout: 15000 });
  const link = a.url();
  const linkForB = link.replace(`:${ports[0]}/`, `:${ports.at(-1)}/`);
  console.log("room link:", link.replace(/#t=.*/, "#t=..."), ports.length > 1 ? "(second tab on the other instance)" : "");

  await b.goto(linkForB);
  for (const [name, page] of [["A", a], ["B", b]]) {
    await page.waitForSelector('[data-phase="connected"]', { timeout: 20000 });
    await page.waitForFunction(() => {
      const v = document.querySelector("video.remote");
      return v && v.videoWidth > 0 && v.currentTime > 0.5;
    }, { timeout: 20000 });
    console.log(`tab ${name}: connected, receiving video`, await remoteVideoSize(page));
  }

  // Leaving frees the seat and the other tab goes back to waiting.
  await b.click("button.danger");
  await a.waitForSelector('[data-phase="waiting"]', { timeout: 15000 });
  console.log("tab A: back to waiting after B left");

  // A third person can take the free seat and connect.
  const c = await (await browser.createBrowserContext()).newPage();
  // Keep a handle on C's WebSockets so the test can cut its signalling connection.
  await c.evaluateOnNewDocument(() => {
    const Native = window.WebSocket;
    window.__sockets = [];
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        window.__sockets.push(this);
      }
    };
  });
  await c.goto(linkForB);
  await c.waitForSelector('[data-phase="connected"]', { timeout: 20000 });
  await a.waitForSelector('[data-phase="connected"]', { timeout: 20000 });
  console.log("tab C: rejoined the free seat and connected");

  // Screen share swaps C's outgoing video track; A must keep receiving video throughout.
  await c.click("nav.controls button:nth-child(3)");
  const shared = await c
    .waitForSelector('nav.controls button[aria-pressed="true"]', { timeout: 5000 })
    .then(() => true, () => false);
  if (shared) {
    const before = await remoteVideoSize(a);
    await sleep(1500);
    const after = await remoteVideoSize(a);
    if (!(after.t > before.t && after.w > 0)) throw new Error("A stopped receiving video after C started sharing");
    console.log("tab C: sharing screen; tab A still receiving", after);
  } else {
    console.log("screen share: skipped (this headless browser has no screen to capture)");
  }

  // Signalling drop on C: the WebSocket closes, the client reconnects with backoff, and the call is rebuilt.
  // The stream id stays the same (it comes from C's camera stream), so remember the object itself.
  await a.$eval("video.remote", (v) => (window.__oldRemote = v.srcObject));
  await c.evaluate(() => window.__sockets.at(-1).close(4999, "test drop"));
  await c.waitForFunction(() => window.__sockets.length >= 2, { timeout: 15000 });
  await c.waitForSelector('[data-phase="connected"]', { timeout: 30000 });
  await a.waitForSelector('[data-phase="connected"]', { timeout: 30000 });
  // A must be playing a new stream from the rebuilt connection, not the old one.
  await a.waitForFunction(() => {
    const v = document.querySelector("video.remote");
    return v && v.srcObject && v.srcObject !== window.__oldRemote && v.videoWidth > 0 && v.currentTime > 0.5;
  }, { timeout: 30000 });
  console.log("tab C: signalling socket dropped, reconnected, call recovered");

  mkdirSync("e2e/shots", { recursive: true });
  await a.setViewport({ width: 1280, height: 800 });
  await a.screenshot({ path: "e2e/shots/call.png" });
  console.log("PASS");
} catch (err) {
  failed = true;
  console.error("FAIL:", err.message);
} finally {
  await browser.close();
  servers.forEach((s) => s.kill());
}
process.exit(failed ? 1 : 0);
