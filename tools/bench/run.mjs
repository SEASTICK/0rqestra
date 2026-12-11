// The benchmark: the same tasks, tools and budgets for Orqestra (all models, agents and reviewers, as in the app) and
// for one strong model alone with the same tools (solo). Each run is scored here, independently of what the agents
// said, with hidden acceptance tests they never see. See docs/matbank.md.
//
// This makes real, paid AI calls through Orqestra AI. It never runs in CI. Run it by hand, after
// `npm run build -w @0rqestra/desktop`:
//
//   ORQESTRA_BENCH_CREDS=/path/to/test-user.json \     (JSON: url, publishableKey, email, password; never in the repo)
//   ORQESTRA_BENCH_ROUND=2026-12-baseline \            (results/<round>/: its own ledger and results)
//   ORQESTRA_BENCH_APPROVED_USD=15 \                   (only when the round starts: the total Philip approved)
//   ORQESTRA_BENCH_CONFIRM=yes \
//   node tools/bench/run.mjs [--tasks shop,todo] [--configs orqestra,solo] [--cap-usd 1.5] [--dry]
//
// The round's ledger (results/<round>/spend.json) is written before every run at the run's cap and after it at its
// real charge. A run is refused when its cap does not fit in what is left of the approved total, so the round can
// never cost more than approved, even when a run is killed. The test user's monthly cap on the server is also set to
// what it has spent plus what is left, so the gateway itself refuses anything beyond that.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  MICROS, canStart, committedMicros, copyHidden, emptyLedger, endRun, faultyFetch, loadTasks, readLedger, recordingRunner,
  recoveries, score, startRun, summarize, tapCounts, writeLedger,
} from "./lib.mjs";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");
const dist = path.join(repo, "apps", "desktop", "dist", "main");

// The one strong model that works alone (--solo-model): the strongest the gateway answers for, with tools.
const SOLO_MODEL = process.argv.includes("--solo-model") ? process.argv[process.argv.indexOf("--solo-model") + 1] : "claude-opus-5-5";
// The n-th model request of every run is refused as "provider busy" (lib.mjs faultyFetch).
const FAULT_AT = [4];
const MAX_MS = 30 * 60_000;

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const dry = argv.includes("--dry");
const die = (message) => {
  console.error(message);
  process.exit(2);
};

const round = process.env.ORQESTRA_BENCH_ROUND;
if (!round || !/^[\w.-]+$/.test(round)) die("Set ORQESTRA_BENCH_ROUND to a name for this round (letters, digits, . _ -).");
const tasks = loadTasks(path.join(here, "tasks")).filter((t) => !arg("tasks") || arg("tasks").split(",").includes(t.id));
const configs = (arg("configs") ?? "orqestra,solo").split(",");
if (!tasks.length) die("No such tasks.");
if (configs.some((c) => !["orqestra", "solo"].includes(c))) die("Configs are orqestra and solo.");
const capUsd = Number(arg("cap-usd", "1.5"));
if (!(capUsd > 0 && capUsd <= 3)) die("--cap-usd must be above 0 and at most 3.");
const capMicros = Math.round(capUsd * MICROS);

// The round's ledger. Its approved total is fixed when the round starts and can never be changed from here.
const dir = path.join(here, "results", round);
const ledgerFile = path.join(dir, "spend.json");
let ledger;
if (fs.existsSync(ledgerFile)) {
  ledger = readLedger(ledgerFile);
  const asked = process.env.ORQESTRA_BENCH_APPROVED_USD;
  if (asked && Number(asked) !== ledger.approvedUsd) die(`The round ${round} was approved for $${ledger.approvedUsd}; it cannot be changed here.`);
} else {
  const approved = Number(process.env.ORQESTRA_BENCH_APPROVED_USD);
  if (!(approved > 0 && approved <= 50)) die("A new round needs ORQESTRA_BENCH_APPROVED_USD: the total that was approved for it.");
  ledger = emptyLedger(approved);
}

const plan = [];
for (const task of tasks) for (const config of configs) plan.push({ task, config });
const left = Math.round(ledger.approvedUsd * MICROS) - committedMicros(ledger);
console.log(`Round ${round}: approved $${ledger.approvedUsd.toFixed(2)}, committed $${(committedMicros(ledger) / MICROS).toFixed(2)}, left $${(left / MICROS).toFixed(2)}.`);
console.log(`Plan: ${plan.map((p) => `${p.task.id}/${p.config}`).join(", ")} at a cap of $${capUsd.toFixed(2)} each (at most $${((plan.length * capMicros) / MICROS).toFixed(2)}).`);
if (dry) process.exit(0);
if (process.env.ORQESTRA_BENCH_CONFIRM !== "yes") die("This makes real, paid AI calls. Set ORQESTRA_BENCH_CONFIRM=yes to run it.");
if (!fs.existsSync(path.join(dist, "tool-engine", "engine.js"))) die("Build the app first: npm run build -w @0rqestra/desktop");

// The test user, from a file outside the repository. Nothing from it is printed.
const credsFile = process.env.ORQESTRA_BENCH_CREDS;
if (!credsFile || !fs.existsSync(credsFile)) die("Set ORQESTRA_BENCH_CREDS to the test user's JSON file.");
const creds = JSON.parse(fs.readFileSync(credsFile, "utf8"));
const url = String(creds.url ?? "").replace(/\/+$/, "");
const publishableKey = creds.publishableKey;
if (!url || !publishableKey || !creds.email || !creds.password) die("The test user's file needs url, publishableKey, email and password.");

const { ToolEngine } = require(path.join(dist, "tool-engine", "engine.js"));
const { openAIClient } = require(path.join(dist, "tool-engine", "clients.js"));
const { setCommandSandbox, commandSandbox } = require(path.join(dist, "tool-engine", "command-sandbox.js"));
const { sandboxedRunner } = require(path.join(dist, "tool-engine", "permissions.js"));
const { OrqestraAI, gatewayUrl } = require(path.join(dist, "orqestra-ai", "orqestra-ai.js"));
const { IntelligentRouter } = require(path.join(dist, "intelligent-routing.js"));

// Commands run as in the customer app: in a sandbox, or the benchmark does not run (without commands the agents could
// not test their work, and the comparison would measure the computer instead of Orqestra).
setCommandSandbox({ policy: "required" });
const sandbox = commandSandbox().sandbox;
if (!sandbox) die("No sandbox for commands on this computer (bubblewrap on Linux, sandbox-exec on macOS or Docker).");

// Sign in (Supabase's password sign-in). The token is renewed when it is about to run out.
let token = null;
let tokenUntil = 0;
async function signIn() {
  const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: publishableKey, "content-type": "application/json" },
    body: JSON.stringify({ email: creds.email, password: creds.password }),
  });
  if (!res.ok) throw new Error(`Sign-in failed (${res.status}).`);
  const json = await res.json();
  token = json.access_token;
  tokenUntil = Date.now() + Math.max(60, (json.expires_in ?? 3600) - 300) * 1000;
}
const currentToken = async () => {
  if (!token || Date.now() > tokenUntil) await signIn();
  return token;
};
await signIn();
const backend = { url, publishableKey };
const ai = new OrqestraAI({ backend: () => backend, token: currentToken });
await ai.refresh(true);
const tooled = ai.offered().filter((m) => m.abilities.tools);
if (!tooled.length) die(`Orqestra AI offers no models with tools (${ai.currentState()}).`);
if (configs.includes("solo") && !tooled.some((m) => m.id === SOLO_MODEL)) die(`${SOLO_MODEL} is not offered to the test user.`);

const spent = async () => {
  const b = await ai.billing();
  if (!b.ok) throw new Error(`Could not read the test user's AI use (${b.state}).`);
  return b.billing.spentMicros;
};

// The server's own limit: the month's spend so far plus what is left of the round.
async function capServer() {
  const now = await spent();
  const room = Math.max(0, Math.round(ledger.approvedUsd * MICROS) - committedMicros(ledger));
  const r = await ai.setBudget(now + room);
  if (r.ok === false) throw new Error(`Could not set the test user's monthly cap: ${r.message}`);
  return now;
}

const gitSha = (() => { try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(); } catch { return null; } })();
const version = JSON.parse(fs.readFileSync(path.join(repo, "apps", "desktop", "package.json"), "utf8")).version;
const goalOf = (task) => task.prompt.join("\n");

// Checks of the result, each on a separate copy, in the sandbox and without network (the agents' code is untrusted).
const checkRunner = sandboxedRunner(sandbox);
async function inCopy(folder, setup, command) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-bench-check-"));
  try {
    fs.cpSync(folder, copy, { recursive: true, filter: (src) => !src.split(path.sep).includes(".git") && !src.split(path.sep).includes(".orqestra-acceptance") });
    setup(copy);
    return await checkRunner(command, { cwd: fs.realpathSync.native(copy), timeoutMs: 180_000, signal: new AbortController().signal, network: false });
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

async function judge(task, folder) {
  const hiddenRun = await inCopy(folder, (copy) => copyHidden(task.dir, task, copy), task.hiddenCommand);
  const hidden = tapCounts(hiddenRun.output) ?? { pass: 0, fail: task.hidden.length };
  let ownTestsPassed = null;
  if (task.ownTests) {
    const own = fs.existsSync(path.join(folder, "package.json")) ? await inCopy(folder, () => {}, task.ownTests) : null;
    ownTestsPassed = own?.code === 0 && !own?.timedOut;
  }
  const extraChecks = (task.extraChecks ?? []).map((c) => {
    const file = path.join(folder, c.file);
    return { name: c.name, ok: fs.existsSync(file) && new RegExp(c.pattern).test(fs.readFileSync(file, "utf8")) };
  });
  return { hidden, ownTestsPassed, extraChecks, hiddenOutput: hiddenRun.code === 0 ? "" : String(hiddenRun.output).slice(-1500) };
}

let current = null;
process.on("SIGINT", () => {
  console.error("\nStopping the run. Its cap stays in the ledger until its real charge is known.");
  current?.stop();
});

async function runOne({ task, config }) {
  const id = `${task.id}-${config}-${Date.now()}`;
  const check = canStart(ledger, capMicros);
  if (!check.ok) return { skipped: true, reason: check.reason };
  startRun(ledger, { id, task: task.id, config, capMicros });
  writeLedger(ledgerFile, ledger);
  const before = await capServer();

  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `orqestra-bench-${task.id}-`)));
  fs.cpSync(path.join(task.dir, "start"), folder, { recursive: true });
  for (const keep of fs.readdirSync(folder).filter((f) => f === ".keep")) fs.rmSync(path.join(folder, keep));

  // ORQESTRA_BENCH_DEBUG=1: every refused model request is written down with its shape (roles, block types, tool
  // names, sizes; no headers), next to the run's folder, to find what an AI company refused.
  const debugFile = process.env.ORQESTRA_BENCH_DEBUG === "1" ? `${folder}.requests.jsonl` : null;
  const logged = debugFile ? async (u, init) => {
    const res = await globalThis.fetch(u, init);
    if (!res.ok && String(u).endsWith("/chat/completions")) {
      let shape = null;
      try {
        const b = JSON.parse(init.body);
        shape = { model: b.model, effort: b.reasoning_effort ?? null, tools: (b.tools ?? []).map((t) => t.function?.name), messages: b.messages.map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content.length : Array.isArray(m.content) ? m.content.map((c) => c.type) : m.content, toolCalls: m.tool_calls?.map((c) => c.function?.name), toolCallId: m.tool_call_id ? true : undefined, keys: Object.keys(m) })) };
      } catch { /* not JSON */ }
      fs.appendFileSync(debugFile, `${JSON.stringify({ status: res.status, body: (await res.clone().text()).slice(0, 2000), shape })}\n`);
    }
    return res;
  } : globalThis.fetch;
  const faults = faultyFetch(logged, { failAt: FAULT_AT });
  const recorder = recordingRunner(sandboxedRunner(sandbox));
  const approvals = [];
  const client = openAIClient({
    name: "Orqestra AI", url: `${gatewayUrl(backend)}/chat/completions`, fetch: faults.fetch, metadata: true,
    headers: async () => ({ authorization: `Bearer ${await currentToken()}`, apikey: publishableKey }),
  });
  const solo = config === "solo";
  const goal = goalOf(task);
  const engine = new ToolEngine({
    folder, goal, client, commands: true, browse: false, sandbox, sandboxPolicy: "required",
    models: solo ? tooled.filter((m) => m.id === SOLO_MODEL) : tooled,
    leadModel: solo ? SOLO_MODEL : null, solo,
    ...(solo ? {} : { currentRequest: goal, qualityFirst: true }),
    router: new IntelligentRouter(),
    limits: { maxMicros: capMicros, maxMs: MAX_MS },
    run: recorder.runner,
    approve: async (r) => {
      const yes = r.kind === "install";
      approvals.push({ kind: r.kind, approved: yes, detail: String(r.detail ?? "").slice(0, 200) });
      return yes;
    },
    onEvent: (e) => {
      if (e.type === "agent") console.log(`  ${e.name} (${e.model}): ${e.status}`);
    },
  });
  current = engine;
  console.log(`\n${id}: ${task.title}`);
  const started = Date.now();
  let r;
  try {
    r = await engine.run();
  } finally {
    current = null;
  }
  const ms = Date.now() - started;
  const after = await spent().catch(() => null);
  const billed = after === null ? null : after - before;
  const charged = Math.max(r.totals.chargedMicros ?? 0, billed ?? 0);
  endRun(ledger, id, charged);
  writeLedger(ledgerFile, ledger);

  const verdict = await judge(task, folder);
  const s = score(verdict);
  const agents = r.usage.map((l) => ({ name: l.agentName, model: l.model, turns: l.turns, chargedMicros: l.chargedMicros }));
  const result = {
    round, id, task: task.id, config, soloModel: solo ? SOLO_MODEL : null, gitSha, version, at: new Date().toISOString(),
    status: r.status, failure: r.failure?.kind ?? null, correct: s.correct, quality: s.quality,
    hidden: verdict.hidden, ownTestsPassed: verdict.ownTestsPassed, extraChecks: verdict.extraChecks,
    chargedMicros: charged, engineChargedMicros: r.totals.chargedMicros ?? 0, billedMicros: billed, capMicros,
    inputTokens: r.totals.inputTokens, outputTokens: r.totals.outputTokens, cachedInputTokens: r.totals.cachedInputTokens,
    ms, turns: agents.reduce((n, a) => n + a.turns, 0), agents,
    approvals: approvals.length, approvalsDenied: approvals.filter((a) => !a.approved).length, approvalKinds: approvals.map((a) => `${a.approved ? "yes" : "no"} ${a.kind}`),
    humanNeeded: r.status !== "done",
    faultsInjected: faults.injected().length, modelRequests: faults.requests(),
    testRuns: recorder.testRuns().length, testRecoveries: recoveries(recorder.testRuns()),
    summary: String(r.summary ?? "").slice(0, 1500),
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify(result)}\n`);
  fs.appendFileSync(path.join(here, "results", "history.jsonl"), `${JSON.stringify({ ...result, summary: undefined, agents: undefined })}\n`);
  console.log(`  ${s.correct ? "CORRECT" : "not correct"} · quality ${s.quality} · hidden ${verdict.hidden.pass}/${verdict.hidden.pass + verdict.hidden.fail} · $${(charged / MICROS).toFixed(4)} · ${(ms / 60000).toFixed(1)} min · ${r.status}`);
  if (verdict.hiddenOutput) console.log(verdict.hiddenOutput.split("\n").filter((l) => /^not ok|# (pass|fail)/.test(l)).slice(0, 12).map((l) => `    ${l}`).join("\n"));
  // The folder is kept for inspection (in the system's temporary folder, never in the repository).
  console.log(`  Folder: ${folder}`);
  return { ...result, folder };
}

const results = [];
for (const p of plan) {
  const r = await runOne(p);
  if (r.skipped) {
    console.log(`\nStopped before ${p.task.id}/${p.config}: ${r.reason}`);
    break;
  }
  results.push(r);
}

// The round's summary, from every run of the round so far.
const all = fs.existsSync(path.join(dir, "runs.jsonl")) ? fs.readFileSync(path.join(dir, "runs.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const usd = (m) => `$${(m / MICROS).toFixed(2)}`;
const rows = summarize(all).map((s) => `| ${s.config} | ${s.runs} | ${s.correct}/${s.runs} | ${s.quality} | ${usd(s.chargedMicros)} | ${s.tokens.toLocaleString("en")} | ${(s.ms / 60000).toFixed(1)} | ${s.humanNeeded} | ${s.approvals} | ${s.faultsSurvived}/${s.faults} | ${s.testRecoveries} |`);
const perRun = all.map((r) => `| ${r.task} | ${r.config} | ${r.correct ? "yes" : "no"} | ${r.quality} | ${r.hidden.pass}/${r.hidden.pass + r.hidden.fail} | ${usd(r.chargedMicros)} | ${(r.inputTokens + r.outputTokens).toLocaleString("en")} | ${(r.ms / 60000).toFixed(1)} | ${r.status} | ${r.agents.length} |`);
fs.writeFileSync(path.join(dir, "summary.md"), [
  `# Mätbänk: ${round}`, "",
  `Version ${all[0]?.version ?? version}, commit ${(all[0]?.gitSha ?? gitSha ?? "okänd").slice(0, 10)}. Godkänt tak ${usd(ledger.approvedUsd * MICROS)}, förbrukat ${usd(committedMicros(ledger))}.`, "",
  "| Konfiguration | Körningar | Korrekta | Kvalitet | Kostnad | Tokens | Minuter | Mänsklig hjälp | Godkännanden | Fel överlevda | Teståterhämtningar |",
  "|---|---|---|---|---|---|---|---|---|---|---|", ...rows, "",
  "| Uppgift | Konfiguration | Korrekt | Kvalitet | Dolda tester | Kostnad | Tokens | Minuter | Status | Agenter |",
  "|---|---|---|---|---|---|---|---|---|---|", ...perRun, "",
].join("\n"));
console.log(`\nResults: ${path.relative(repo, dir)}/summary.md. Spent this round: ${usd(committedMicros(ledger))} of ${usd(ledger.approvedUsd * MICROS)}.`);
