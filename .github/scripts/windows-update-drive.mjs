/* global document, window, getComputedStyle */
// Drives a running, installed Orqestra window through Chromium's debugging port, the way a person would
// (in-app update check, see .github/workflows/windows-update-check.yml).
// Usage: node windows-update-drive.mjs <probe dir with playwright-core> <port> <action> <screenshot dir>
// Actions:
//   seed      save a marker, a theme and Orqestra Dev's "continue without an account", and print what is stored
//   state     print what the window shows and what is stored
//   settings  open Settings -> Updates, read the switch, click Check for updates, wait for the answer, click Close,
//             and print what was shown at each step
//   install   wait for the app's own check at start to offer a new version, then click Restart now
// Prints one JSON line. Screenshots go to the screenshot dir.
import path from "node:path";
import { createRequire } from "node:module";

const [probeDir, port, action, shots] = process.argv.slice(2);
const { chromium } = createRequire(path.resolve(probeDir, "package.json"))("playwright-core");
const MARKER_KEY = "update-check-marker";
const MARKER = "Data that must survive the update";

async function connect() {
  const deadline = Date.now() + 90_000;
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
  await page.waitForFunction(() => document.title === "Orqestra" || document.title === "Orqestra Dev", null, { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(2000);
  return { browser, page };
}

const shot = (page, name) => page.screenshot({ path: path.join(shots, `${port}-${name}.png`) }).catch(() => {});

async function stored(page) {
  return page.evaluate(async ([key]) => {
    let projects;
    try {
      const raw = JSON.parse(localStorage.getItem("orqestra-ui-v1") || "null");
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.projects) ? raw.projects : [];
      projects = list.map((p) => `${p.id}:${p.name}`);
    } catch {
      projects = ["(unreadable)"];
    }
    const info = await window.orqestra?.getAppInfo?.().catch((e) => ({ error: String(e) }));
    return {
      title: document.title,
      version: info?.appVersion ?? null,
      flavor: info?.flavor ?? null,
      marker: localStorage.getItem(key),
      theme: localStorage.getItem("orqestra-theme"),
      projects,
      keys: Object.keys(localStorage).sort(),
    };
  }, [MARKER_KEY]);
}

// The update dialog's heading and text, or null when it is not open.
const dialog = (page) =>
  page.evaluate(() => {
    const d = document.querySelector(".update-dialog");
    if (!d) return null;
    return {
      title: d.querySelector("h2")?.textContent ?? "",
      text: d.querySelector(".dialog-description")?.textContent ?? "",
      detail: d.querySelector(".update-detail")?.textContent ?? "",
      buttons: [...d.querySelectorAll("button")].map((b) => b.textContent.trim() || b.getAttribute("aria-label")),
    };
  });

const settingsOpen = (page) => page.evaluate(() => !!document.querySelector(".settings-dialog"));

// The customer app requires an account, and this check has no test account to sign in with. Its welcome screen is
// hidden with a style (nothing else changes), so Settings can be reached. The update dialog lies above that screen
// anyway, so the app's own checks reach a person who has not signed in.
async function hideWelcome(page) {
  await page.addStyleTag({ content: ".account-screen{display:none!important}" });
}

async function openUpdates(page) {
  await hideWelcome(page);
  await page.locator(".nav-bottom button").first().click();
  await page.waitForTimeout(400);
  const item = page.getByRole("menuitem", { name: /Settings/ }).first();
  if (await item.isVisible().catch(() => false)) await item.click();
  else await page.getByText("Settings", { exact: true }).first().click();
  await page.waitForTimeout(400);
  const tab = page.getByRole("tab", { name: /Updates/ });
  if (await tab.isVisible().catch(() => false)) await tab.click();
  else await page.getByText("Updates", { exact: true }).first().click();
  await page.waitForTimeout(400);
}

async function waitDialog(page, done, ms) {
  const deadline = Date.now() + ms;
  let last = null;
  while (Date.now() < deadline) {
    last = await dialog(page);
    if (last && done(last)) return last;
    await page.waitForTimeout(500);
  }
  return last;
}

const { page } = await connect();
const result = { action };

if (action === "seed") {
  // Nothing is clicked or reloaded: closing an offered update (Later, Esc, or a reload) would put it off for a day.
  // The choice "Continue without an account" (Orqestra Dev) is the
  // same stored value its button writes; the theme is read at the next start.
  await page.evaluate(([key, value]) => {
    localStorage.setItem(key, value);
    localStorage.setItem("orqestra-theme", "dark");
    localStorage.setItem("orqestra-account-choice", "local");
  }, [MARKER_KEY, MARKER]);
  result.stored = await stored(page);
  result.dialog = await dialog(page);
  await shot(page, "seeded");
} else if (action === "state") {
  result.stored = await stored(page);
  result.dialog = await dialog(page);
  result.whatsNew = await page.evaluate(() => document.body.innerText.includes("What's new") || !!document.querySelector(".update-intro"));
  await shot(page, "state");
} else if (action === "settings") {
  // An automatic check at start may already show its dialog; close it first, as a person would.
  // An offer is never closed here: that would put the update off for a day. The check reports it instead.
  const early = await waitDialog(page, (d) => d.buttons.some((b) => /^(Close|Later|Hide)$/.test(b)), 20_000);
  result.dialogAtStart = early;
  if (early && early.buttons.includes("Later")) {
    console.log(JSON.stringify(result));
    process.exit(0);
  }
  if (early) {
    await page.locator(".update-dialog").getByRole("button", { name: /^(Close|Hide)$/ }).first().click().catch(() => {});
    await page.waitForTimeout(500);
  }
  await openUpdates(page);
  const sw = page.getByRole("switch", { name: "Automatic updates" });
  result.switchShown = await sw.isVisible().catch(() => false);
  result.switchOn = result.switchShown ? await sw.isChecked() : null;
  result.updatesTab = (await page.locator(".settings-dialog").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 500);
  await shot(page, "settings");
  const check = page.getByRole("button", { name: /Check for updates/ });
  result.checkEnabled = await check.isEnabled().catch(() => false);
  await check.click();
  const answer = await waitDialog(page, (d) => !/^Checking|^Downloading/.test(d.title), 120_000);
  result.dialog = answer;
  result.settingsBehindDialog = await settingsOpen(page);
  result.dialogAbove = await page.evaluate(() => {
    const z = (s) => Number(getComputedStyle(document.querySelector(s)?.closest(".modal-scrim") ?? document.body).zIndex) || 0;
    return z(".update-dialog") > z(".settings-dialog");
  });
  await shot(page, "dialog");
  const close = page.locator(".update-dialog").getByRole("button", { name: /^(Close|Hide)$/ }).first();
  await close.click().catch(() => {});
  await page.waitForTimeout(600);
  result.afterClose = { dialog: await dialog(page), settings: await settingsOpen(page), onUpdatesTab: (await page.locator(".settings-dialog").innerText().catch(() => "")).includes("Automatic updates") };
  await shot(page, "after-close");
} else if (action === "install") {
  // The app's own check at start (automatic updates are on by default) downloads and verifies the update first.
  const offer = await waitDialog(page, (d) => /A new version is available/.test(d.title) && d.buttons.includes("Restart now"), 300_000);
  result.offer = offer;
  await shot(page, "offer");
  if (offer && /A new version is available/.test(offer.title)) {
    await page.locator(".update-dialog").getByRole("button", { name: "Restart now" }).click();
    result.clicked = true;
    // The app saves the projects and closes for the installer, so the page may already be gone.
    result.installing = await page.waitForTimeout(1000).then(() => dialog(page)).catch(() => "closed");
  }
}

console.log(JSON.stringify(result));
// Only disconnect: the app keeps running (or is closing for the update).
process.exit(0);
