/* global document, window */
// Reads what a running Orqestra window shows, through Chromium's debugging port (Windows install check).
// Usage: node windows-probe.mjs <probe dir with playwright-core> <port>
// Prints one JSON line: the window title, whether the Dev badge is shown, and what the app says it is.
import path from "node:path";
import { createRequire } from "node:module";

const [probeDir, port] = process.argv.slice(2);
const { chromium } = createRequire(path.resolve(probeDir, "package.json"))("playwright-core");

const deadline = Date.now() + 60_000;
let browser = null;
while (!browser) {
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  } catch (error) {
    if (Date.now() > deadline) throw error;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
let page = null;
while (!page) {
  page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith("file:")) ?? null;
  if (!page) {
    if (Date.now() > deadline) throw new Error("no app window");
    await new Promise((r) => setTimeout(r, 500));
  }
}
await page.waitForLoadState("load");
// The name is set once the app has answered which app it is.
await page.waitForFunction(() => document.title === "Orqestra" || document.title === "Orqestra Dev", null, { timeout: 30_000 }).catch(() => {});
await page.waitForTimeout(1500);
const result = await page.evaluate(async () => ({
  title: document.title,
  devBadge: document.querySelectorAll(".dev-badge").length > 0,
  info: await window.orqestra?.getAppInfo?.().catch((e) => ({ error: String(e) })),
}));
console.log(JSON.stringify(result));
// Only disconnect: the app keeps running for the next checks.
process.exit(0);
