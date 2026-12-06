// Shared helpers for the two-user end-to-end test (see tools/e2e/README.md).
const fs = require("fs");
const path = require("path");

const DIR = process.env.E2E_DIR || "/opt/orq-e2e-run";
exports.DIR = DIR;

const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
const readJson = (file) => { const t = readText(file); return t ? JSON.parse(t) : null; };

// The run id makes this run's project, files and checklist item unique.
exports.RUN = (readText(path.join(DIR, "run-id")) || "x").trim();
exports.n = (name) => name.replace(/(\.[a-z]+)$/, `-${exports.RUN}$1`);

// Account details a step may use: never the email address or the password.
// state/<inst>.json is written by steps/seed.cjs: { userId, username, friends: [{ username, state }] }.
exports.state = (inst) => readJson(path.join(DIR, "state", `${inst}.json`));
exports.saveState = (name, value) => { fs.writeFileSync(path.join(DIR, "state", name), JSON.stringify(value, null, 2)); };
exports.project = () => readJson(path.join(DIR, "state", "project.json"));

// Email addresses never reach a log.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
exports.redact = (s) => String(s).replace(EMAIL, "<email>");

// Hand-offs between the two instances: files in <E2E_DIR>/sync.
exports.signal = (n) => fs.writeFileSync(path.join(DIR, "sync", n), String(Date.now()));
exports.waitFor = async (n, ms = 120000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fs.existsSync(path.join(DIR, "sync", n))) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${n}`);
};
exports.until = async (fn, ms = 60000, step = 1000) => {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return v;
};

// The local copy of the shared project's Cloud workspace, from the app's own link file.
exports.workspace = (inst) => {
  const links = readJson(path.join(DIR, "ud", inst, "teams", "links.json"))?.links ?? [];
  const id = exports.project()?.sharedProjectId;
  const link = links.find((l) => l.sharedProjectId === id && l.path);
  return link ? link.path : null;
};
exports.conflicts = (inst) => {
  const ws = exports.workspace(inst);
  if (!ws) return [];
  try { return fs.readdirSync(path.join(path.dirname(ws), "conflicts")); } catch { return []; }
};
exports.write = (dir, name, body) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), body); };
exports.read = (dir, name) => (dir ? readText(path.join(dir, name)) : null);
exports.list = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };

// UI helpers.
exports.openProject = async (win, name) => {
  await win.getByText(name, { exact: true }).first().click();
  await win.waitForTimeout(2500);
};
exports.openGroupChat = async (win, name) => {
  await exports.openProject(win, name);
  await win.getByRole("button", { name: /^Group chat/ }).first().click();
  await win.waitForTimeout(1500);
};
exports.teamSay = async (win, msg) => {
  const box = win.getByPlaceholder("Message the team…").or(win.getByPlaceholder("Message the team...")).first();
  await box.fill(msg);
  await win.locator('button:has-text("Send")').last().click();
};
// The connection line of the Live Sync panel in a shared project: "Connected · Live", "Reconnecting…", ...
exports.liveStatus = async (text) => {
  const m = (await text()).match(/Live Sync \(test\)\s*\|\s*([^|]+)/);
  return m ? m[1].trim() : null;
};
// The Access dialog's text (people, roles, Online/Offline), closed again afterwards.
exports.accessText = async (win) => {
  await win.getByRole("button", { name: /^Access/ }).first().click();
  await win.waitForTimeout(800);
  const t = (await win.locator("[role=dialog]").last().innerText()).replace(/\n+/g, " | ");
  await win.keyboard.press("Escape");
  return t;
};
