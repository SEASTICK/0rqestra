// A tiny headless-browser driver: Chrome or Edge over the DevTools protocol, with Node's own WebSocket.
// No npm dependencies, so the grader needs nothing installed beyond a browser that is already on the machine.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CANDIDATES = [
  process.env.BENCH_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

export function findBrowser() {
  return CANDIDATES.find((p) => fs.existsSync(p)) ?? null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchBrowser() {
  const exe = findBrowser();
  if (!exe) throw new Error("No Chrome or Edge found (set BENCH_BROWSER).");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-browser-"));
  const child = spawn(exe, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  let wsPath = null;
  for (let i = 0; i < 100 && !wsPath; i++) {
    await sleep(100);
    if (fs.existsSync(portFile)) {
      const [port, p] = fs.readFileSync(portFile, "utf8").split("\n");
      if (port && p) wsPath = `ws://127.0.0.1:${port.trim()}${p.trim()}`;
    }
  }
  if (!wsPath) { child.kill(); throw new Error("The browser did not start."); }
  const ws = new WebSocket(wsPath);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("Could not connect to the browser.")); });
  let next = 1;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Runtime.enable", {}, sessionId);
  const page = {
    async goto(url) {
      await send("Page.navigate", { url }, sessionId);
      await page.waitFor("document.readyState === 'complete'", 15_000);
    },
    async eval(expression) {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expression, ms = 10_000) {
      const end = Date.now() + ms;
      for (;;) {
        try { if (await page.eval(`Boolean(${expression})`)) return; } catch { /* page still loading */ }
        if (Date.now() > end) throw new Error(`Timed out waiting for: ${expression}`);
        await sleep(150);
      }
    },
  };
  const close = async () => {
    try { ws.close(); } catch { /* already closed */ }
    child.kill();
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still hold a file */ }
  };
  return { page, close };
}
