#!/usr/bin/env node
// Hidden acceptance grader. Neither arm ever sees this folder: run-all copies it in only after a run has ended.
// Usage: node grade.mjs --app <built app folder> --spec padel|hello [--out result.json]
// Prints one JSON line (and writes it to --out): { spec, started, install, tests: [{ id, title, pass, ms, error? }], passed, total }.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchBrowser } from "./cdp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

export function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
  else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
}

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// The app as the README says to run it: `npm start`, with PORT and DB_PATH from the environment.
export class App {
  constructor(dir, dbPath) { this.dir = dir; this.dbPath = dbPath; this.child = null; this.log = ""; this.port = 0; }
  get base() { return `http://127.0.0.1:${this.port}`; }
  async start(timeoutMs = 60_000) {
    this.port = await freePort();
    this.child = spawn("npm", ["start"], { cwd: this.dir, shell: process.platform === "win32", detached: process.platform !== "win32", env: { ...process.env, PORT: String(this.port), DB_PATH: this.dbPath, NODE_ENV: "production" } });
    this.child.stdout.on("data", (d) => { this.log += d; });
    this.child.stderr.on("data", (d) => { this.log += d; });
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.child.exitCode !== null) return false;
      try { const r = await fetch(this.base + "/", { signal: AbortSignal.timeout(2000) }); if (r.status < 500) return true; } catch { /* not up yet */ }
      await sleep(300);
    }
    return false;
  }
  async stop() { killTree(this.child); await sleep(500); this.child = null; }
  async api(method, p, body) {
    const r = await fetch(this.base + p, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)), signal: AbortSignal.timeout(10_000) });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: r.status, json, text };
  }
}

export function assert(cond, message) { if (!cond) throw new Error(message); }

export async function grade({ appDir, spec, installTimeoutMs = 600_000 }) {
  const { default: tests } = await import(pathToFileURL(path.join(here, "tests", `${spec}.mjs`)).href);
  const out = { spec, started: false, install: null, tests: [], passed: 0, total: tests.length, startLog: "" };
  const fail = (why) => { out.tests = tests.map((t) => ({ id: t.id, title: t.title, pass: false, ms: 0, error: why })); return out; };
  if (!fs.existsSync(path.join(appDir, "package.json"))) return fail("No package.json.");
  if (!fs.existsSync(path.join(appDir, "node_modules"))) {
    const t0 = Date.now();
    const r = spawnSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: appDir, shell: process.platform === "win32", encoding: "utf8", timeout: installTimeoutMs });
    out.install = { ok: r.status === 0, ms: Date.now() - t0, by: "grader", tail: String(r.stderr || r.stdout || "").slice(-800) };
  } else out.install = { ok: true, ms: 0, by: "arm" };
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-db-"));
  const app = new App(appDir, path.join(dbDir, "padel.db"));
  out.started = await app.start();
  out.startLog = app.log.slice(-1500);
  if (!out.started) { await app.stop(); return fail("The app did not start with `npm start`."); }
  const ctx = { app, appDir, assert, launchBrowser, restart: async () => { await app.stop(); return app.start(); } };
  for (const t of tests) {
    const t0 = Date.now();
    try {
      if (!app.child) await app.start();
      await Promise.race([t.run(ctx), sleep(t.timeoutMs ?? 60_000).then(() => { throw new Error("Test timed out."); })]);
      out.tests.push({ id: t.id, title: t.title, pass: true, ms: Date.now() - t0 });
    } catch (e) {
      out.tests.push({ id: t.id, title: t.title, pass: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 400) });
    }
  }
  await app.stop();
  try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch { /* the db may still be held for a moment */ }
  out.passed = out.tests.filter((t) => t.pass).length;
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const appDir = path.resolve(arg("app", "."));
  const spec = arg("spec", "padel");
  const result = await grade({ appDir, spec });
  const line = JSON.stringify(result);
  if (arg("out")) fs.writeFileSync(arg("out"), JSON.stringify(result, null, 2));
  process.stdout.write(`GRADER_RESULT ${line}\n`);
  process.exit(0);
}
