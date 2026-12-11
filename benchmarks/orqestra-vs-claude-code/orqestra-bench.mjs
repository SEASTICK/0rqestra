#!/usr/bin/env node
// The headless 0rqestra entry for arms B and C. Builds the real provider adapters (as the app's createAdapters does,
// without Electron) and runs apps/desktop/src/main/team/bench.ts: the Planner, the team the window builds, the team run
// with the connected tools as the pool, cross-review, the project's test check, and automatic re-planning.
// Needs the desktop app built first: npm run build -w @0rqestra/desktop (run-all does this before any timed run).
//
// node orqestra-bench.mjs --app <folder with SPEC.md> --logs <folder> --tools claude,codex [--claude-model claude-opus-5-5]
//                         [--time-cap-min 45] [--token-cap N]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { REPO_DIR, redact, taskPrompt, usageLimitIn } from "./lib/common.mjs";

const require = createRequire(import.meta.url);
const dist = (p) => path.join(REPO_DIR, "apps", "desktop", "dist", "main", p);
const get = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };

const appDir = path.resolve(get("app", "."));
const logDir = path.resolve(get("logs", path.join(appDir, "..", "logs")));
const tools = get("tools", "claude,codex").split(",").map((t) => t.trim()).filter(Boolean);
const claudeModel = get("claude-model", "claude-opus-5-5");
const timeCapMs = Number(get("time-cap-min", 45)) * 60_000;
const tokenCap = Number(get("token-cap", 0)) || null;
// The project's own checks for the agents (install with scripts off, typecheck, tests): Docker when it is there, else on
// this computer only with --local-checks (the app's per-project switch, turned on explicitly for the benchmark).
const localChecks = process.argv.includes("--local-checks");
fs.mkdirSync(logDir, { recursive: true });

if (!fs.existsSync(dist("team/bench.js"))) {
  console.error("Build the desktop app first: npm run build -w @0rqestra/desktop");
  process.exit(2);
}
const { runBench } = require(dist("team/bench.js"));
const { ClaudeCodeAdapter } = require(dist("providers/claude-code.js"));
const { CodexAdapter } = require(dist("providers/codex.js"));
const { createDockerCli } = require(dist("sandbox/docker-cli.js"));
const { chooseCheckRunner } = require(dist("team/project-checks.js"));
const ui = await import(pathToFileURL(path.join(REPO_DIR, "apps", "desktop", "src", "ui", "live-chat.mjs")).href);

// The adapters the app makes (chat-ipc.ts createAdapters), with their settings in a folder of this run.
const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-settings-"));
const all = { claude: new ClaudeCodeAdapter({ settingsDir }), codex: new CodexAdapter() };
const adapters = Object.fromEntries(Object.entries(all).filter(([id]) => tools.includes(id)));
// Only the tools this arm allows count as connected (the window's statuses).
const statuses = [];
for (const id of tools) {
  if (!adapters[id]) { console.error(`Unknown tool ${id}.`); process.exit(2); }
  const s = await adapters[id].status();
  statuses.push(s);
}
const statusInfo = statuses.map((s) => ({ provider: s.provider, version: s.version, installed: s.installed, signedIn: s.signedIn, subscription: s.subscription, plan: s.plan, problem: s.problem }));
const notReady = statuses.filter((s) => !(s.installed && s.subscription));
if (notReady.length) {
  fs.writeFileSync(path.join(logDir, "result.json"), JSON.stringify({ status: "error", why: `Not ready: ${notReady.map((s) => `${s.provider} (${s.problem})`).join(", ")}`, statuses: statusInfo }, null, 2));
  console.error("A tool is not ready:", notReady.map((s) => s.provider).join(", "));
  process.exit(3);
}

const events = fs.createWriteStream(path.join(logDir, "events.jsonl"));
const t0 = Date.now();
// The token cap counts uncached input and output (the ledger folds cache reads into input, so they are taken out).
let tokens = 0;
// A subscription's usage limit stops the run at once: it is not counted, and run-all does it again after the reset.
let limit = null;
const result = await runBench({
  brief: taskPrompt(fs.readFileSync(path.join(appDir, "SPEC.md"), "utf8")),
  workspace: appDir,
  cwd: fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-cwd-")),
  adapters, statuses, ui,
  models: { claude: claudeModel },
  // As the app does (team-ipc.ts): Docker for the project's tests when it is installed; without it tests are not run.
  tests: { docker: createDockerCli() },
  checks: chooseCheckRunner({ docker: createDockerCli(), localEnabled: () => localChecks }),
  onEvent: (e) => {
    events.write(`${redact(JSON.stringify(e))}\n`);
    if (e.kind === "plan" && e.usage) tokens += (e.usage.inputTokens ?? 0) - (e.usage.cachedInputTokens ?? 0) + (e.usage.outputTokens ?? 0);
    if (e.kind === "team" && e.event.type === "usage") { const u = e.event.entry; tokens += (u.inputTokens ?? 0) - (u.cachedInputTokens ?? 0) + (u.outputTokens ?? 0); }
    const hit = usageLimitIn(e);
    if (hit) { limit ??= hit; return "usage_limit"; }
    if (Date.now() - t0 > timeCapMs) return "time";
    if (tokenCap && tokens > tokenCap) return "tokens";
    return null;
  },
});
await new Promise((r) => events.end(r));
const out = { ...result, tools, claudeModel, statuses: statusInfo, tokensTotal: tokens, limit };
fs.writeFileSync(path.join(logDir, "result.json"), JSON.stringify(out, null, 2));
console.log(`BENCH_RESULT ${JSON.stringify({ status: out.status, why: out.why.slice(0, 200), wallMs: out.wallMs })}`);
try { fs.rmSync(settingsDir, { recursive: true, force: true }); } catch { /* left for the OS */ }
process.exit(0);
