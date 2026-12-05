// Card F-07 (shef check, no dependency). Opens every Float402 route in headless Chrome or Edge (DevTools protocol over
// Node's built-in WebSocket) at the two video recording sizes and checks what the video needs:
//   --mock (against `npm run dev`): the labeled mock badge [data-mock="true"] is shown, no horizontal overflow, and every
//          [data-beat-key] element is fully inside the first viewport. Screenshots go to .next/viewport/ (git-ignored).
//   live   (default, against `npm run start`, a production build): `?mock=1` is appended on purpose and must be IGNORED
//          (no [data-mock="true"] anywhere), each route renders its [data-screen], no horizontal overflow.
// Usage: node scripts/viewport-check.mjs http://localhost:3000 [--mock]      (CHROME_PATH=<exe> to pick a browser)
/* global process, console, setTimeout, fetch, WebSocket, Buffer */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROUTES = [
  ["/", "landing"],
  ["/panel", "treasury"],
  ["/panel/payments", "payments"],
  ["/panel/vendor", "vendor"],
  ["/panel/cost", "cost"],
  ["/panel/passkey", "passkey"],
];
const SIZES = [[1280, 720], [1920, 1080]];
const base = (process.argv[2] ?? "").replace(/\/$/, "");
const mock = process.argv.includes("--mock");
if (!/^https?:\/\//.test(base)) {
  console.error("usage: node scripts/viewport-check.mjs http://localhost:3000 [--mock]");
  process.exit(2);
}

const candidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const exe = candidates.find((p) => existsSync(p));
if (!exe) {
  console.error("No Chrome or Edge found. Set CHROME_PATH to a Chromium-based browser.");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "f402-viewport-"));
const browser = spawn(exe, [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
  "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });

let ws;
let failures = 0;
try {
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const port = readFileSync(portFile, "utf8").split("\n")[0].trim();
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

  const shots = join(process.cwd(), ".next", "viewport");
  mkdirSync(shots, { recursive: true });
  const probe = `(() => {
    const d = document.documentElement, iw = innerWidth, ih = innerHeight;
    const keys = [...document.querySelectorAll("[data-beat-key]")].map((el) => {
      const r = el.getBoundingClientRect();
      return { name: el.getAttribute("data-beat-key"), inside: r.top >= -1 && r.left >= -1 && r.bottom <= ih + 1 && r.right <= iw + 1 };
    });
    const screen = document.querySelector("[data-screen]");
    return { iw, ih, sw: d.scrollWidth, screen: screen && screen.getAttribute("data-screen"),
      mock: !!document.querySelector('[data-mock="true"]'), keys };
  })()`;

  for (const [w, h] of SIZES) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    for (const [route, expected] of ROUTES) {
      const url = `${base}${route}?mock=1`;
      await send("Page.navigate", { url });
      let m;
      for (let i = 0; i < 120; i++) { // dev mode compiles a route on first visit: wait up to 60 s for the screen marker
        await sleep(500);
        m = await evaluate(probe).catch(() => undefined);
        if (m && m.screen === expected && (!mock || m.mock)) break;
      }
      await sleep(1500); // let entrance motion settle
      m = await evaluate(probe);
      const problems = [];
      if (m.screen !== expected) problems.push(`data-screen is ${JSON.stringify(m.screen)}, expected "${expected}"`);
      if (m.sw > m.iw + 1) problems.push(`horizontal overflow: scrollWidth ${m.sw} > ${m.iw}`);
      if (mock) {
        if (!m.mock) problems.push('mock badge [data-mock="true"] missing');
        if (m.keys.length === 0) problems.push("no [data-beat-key] element");
        for (const k of m.keys) if (!k.inside) problems.push(`[data-beat-key="${k.name}"] is not fully inside ${w}x${h}`);
      } else if (m.mock) {
        problems.push("mock data shown although this is a production build (?mock=1 must be ignored)");
      }
      const shot = await send("Page.captureScreenshot", { format: "png" });
      const file = join(shots, `${expected}-${w}x${h}${mock ? "-mock" : ""}.png`);
      writeFileSync(file, Buffer.from(shot.data, "base64"));
      if (problems.length) failures++;
      console.log(`${problems.length ? "FAIL" : "ok  "} ${w}x${h} ${route} ${problems.join("; ")}`);
    }
  }
  console.log(`${failures === 0 ? "viewport check passed" : `${failures} check(s) failed`} · screenshots in ${shots}`);
} catch (error) {
  console.error(`viewport check could not run: ${error.message}`);
  failures = failures || 1;
} finally {
  try { ws?.close(); } catch { /* already closed */ }
  browser.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still hold a file */ }
}
process.exit(failures ? 1 : 0);
