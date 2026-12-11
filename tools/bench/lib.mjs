// The benchmark's plain logic, without AI and without the network, so it can be tested in CI (lib.test.mjs):
// the spend ledger that keeps every run under Philip's approved total, the scoring of one run, the fault that is
// injected the same way into every configuration, and the record of the test commands an agent ran.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const MICROS = 1_000_000;

// ---- The spend ledger ---------------------------------------------------------------------------------------------
// Every run is written down before it starts, at its cap (the most it can cost: the gateway refuses a request that
// would take the run over its cap). When it ends, its real charge replaces the cap. A run that never reported back
// (the script was killed) keeps counting at its cap, so the total can only be overstated, never understated.

export function emptyLedger(approvedUsd) {
  return { approvedUsd, runs: [] };
}

export function readLedger(file, approvedUsd) {
  if (!fs.existsSync(file)) return emptyLedger(approvedUsd);
  const ledger = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof ledger.approvedUsd !== "number" || !Array.isArray(ledger.runs)) throw new Error(`${file} is not a spend ledger.`);
  return ledger;
}

export function writeLedger(file, ledger) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

// What the runs have cost or may still cost, in micros: the charge of a finished run, the cap of any other.
export function committedMicros(ledger) {
  return ledger.runs.reduce((sum, r) => sum + (r.status === "ended" ? r.chargedMicros : r.capMicros), 0);
}

export function canStart(ledger, capMicros) {
  if (!(capMicros > 0)) return { ok: false, reason: "A run needs a cap above zero." };
  const left = Math.round(ledger.approvedUsd * MICROS) - committedMicros(ledger);
  if (capMicros > left) return { ok: false, reason: `Not enough of the approved $${ledger.approvedUsd.toFixed(2)} is left for a run capped at $${(capMicros / MICROS).toFixed(2)}: $${(Math.max(0, left) / MICROS).toFixed(2)} left.` };
  return { ok: true, leftMicros: left };
}

export function startRun(ledger, run) {
  const check = canStart(ledger, run.capMicros);
  if (!check.ok) throw new Error(check.reason);
  ledger.runs.push({ ...run, status: "started", chargedMicros: null, startedAt: new Date().toISOString() });
  return ledger;
}

export function endRun(ledger, id, chargedMicros) {
  const run = ledger.runs.find((r) => r.id === id);
  if (!run) throw new Error(`No run ${id} in the ledger.`);
  // A charge above the cap is recorded as it is; it would show a fault in the cap, not be hidden.
  run.status = "ended";
  run.chargedMicros = Math.max(0, Math.round(chargedMicros ?? run.capMicros));
  run.endedAt = new Date().toISOString();
  return ledger;
}

// ---- Faults injected the same way into every configuration ----------------------------------------------------------
// The n-th model request (1-based) is answered with the gateway's "provider busy" refusal, without reaching the
// gateway, so it costs nothing. What the run does next is the recovery that is measured.

export const BUSY_BODY = JSON.stringify({ error: { code: "provider_busy", type: "orqestra_error", message: "The AI company is overloaded or rate-limited right now (injected by the benchmark). Nothing was charged." } });

export function faultyFetch(inner, { failAt = [] } = {}) {
  let n = 0;
  const injected = [];
  const wrapped = async (url, init) => {
    if (String(url).endsWith("/chat/completions")) {
      n += 1;
      if (failAt.includes(n)) {
        injected.push(n);
        return new Response(BUSY_BODY, { status: 503, headers: { "content-type": "application/json" } });
      }
    }
    return inner(url, init);
  };
  return { fetch: wrapped, requests: () => n, injected: () => [...injected] };
}

// ---- Test commands the agents ran ------------------------------------------------------------------------------------
// Wraps the command runner: every command that runs tests is recorded with whether it passed. A failing test run
// followed later by a passing one counts as a recovery.

const TESTS = /\b(npm (run )?test|node --test|pytest|vitest|jest|cargo test|go test)\b/;

export function recordingRunner(inner) {
  const runs = [];
  const runner = async (command, opts) => {
    const r = await inner(command, opts);
    const line = [command, ...(opts?.args ?? [])].join(" ");
    if (TESTS.test(line)) runs.push({ command: line.slice(0, 200), passed: r.code === 0 && !r.timedOut });
    return r;
  };
  return { runner, testRuns: () => [...runs] };
}

export function recoveries(testRuns) {
  let failing = false;
  let n = 0;
  for (const t of testRuns) {
    if (!t.passed) failing = true;
    else if (failing) { n += 1; failing = false; }
  }
  return n;
}

// ---- Scoring one run ---------------------------------------------------------------------------------------------------
// Correct: every hidden acceptance test passed, the agents' own tests (when the task has them) passed, and every extra
// check held. Quality: the share of hidden tests that passed, lowered by a tenth for each failed own-test or extra
// check, so a run that got most of it right still scores most of it.

export function tapCounts(output) {
  // TAP ("# pass 3", Node 22 without a terminal) or the spec reporter ("ℹ pass 3", the default from Node 23).
  const pass = /^(?:#|ℹ) pass (\d+)/m.exec(output ?? "");
  const fail = /^(?:#|ℹ) fail (\d+)/m.exec(output ?? "");
  return pass && fail ? { pass: Number(pass[1]), fail: Number(fail[1]) } : null;
}

export function score({ hidden, ownTestsPassed, extraChecks = [] }) {
  const total = hidden ? hidden.pass + hidden.fail : 0;
  const share = total ? hidden.pass / total : 0;
  const misses = (ownTestsPassed === false ? 1 : 0) + extraChecks.filter((c) => !c.ok).length;
  return {
    correct: Boolean(total && hidden.fail === 0 && ownTestsPassed !== false && extraChecks.every((c) => c.ok)),
    quality: Math.max(0, Math.round((share - 0.1 * misses) * 1000) / 1000),
  };
}

// ---- Summaries ---------------------------------------------------------------------------------------------------------

export function summarize(results) {
  const by = new Map();
  for (const r of results) {
    const s = by.get(r.config) ?? { config: r.config, runs: 0, correct: 0, quality: 0, chargedMicros: 0, tokens: 0, ms: 0, approvals: 0, humanNeeded: 0, faults: 0, faultsSurvived: 0, testRecoveries: 0 };
    s.runs += 1;
    s.correct += r.correct ? 1 : 0;
    s.quality += r.quality;
    s.chargedMicros += r.chargedMicros;
    s.tokens += r.inputTokens + r.outputTokens;
    s.ms += r.ms;
    s.approvals += r.approvals;
    s.humanNeeded += r.humanNeeded ? 1 : 0;
    s.faults += r.faultsInjected;
    s.faultsSurvived += r.faultsInjected && r.status !== "failed" ? 1 : 0;
    s.testRecoveries += r.testRecoveries;
    by.set(r.config, s);
  }
  return [...by.values()].map((s) => ({ ...s, quality: Math.round((s.quality / s.runs) * 1000) / 1000 }));
}

// ---- Checking a task's own hidden tests (no AI) -------------------------------------------------------------------------
// The hidden tests must fail on the starting folder and pass on the reference solution; otherwise they measure nothing.

export function runHidden(taskDir, withReference) {
  const task = JSON.parse(fs.readFileSync(path.join(taskDir, "task.json"), "utf8"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-bench-verify-"));
  try {
    fs.cpSync(path.join(taskDir, "start"), dir, { recursive: true });
    if (withReference) fs.cpSync(path.join(taskDir, "reference"), dir, { recursive: true });
    copyHidden(taskDir, task, dir);
    const [cmd, ...args] = task.hiddenCommand.split(" ");
    const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 120_000 });
    return tapCounts(`${r.stdout}${r.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function copyHidden(taskDir, task, dir) {
  const into = path.join(dir, ".orqestra-acceptance");
  fs.mkdirSync(into, { recursive: true });
  for (const h of task.hidden) fs.copyFileSync(path.join(taskDir, h), path.join(into, path.basename(h)));
}

export function loadTasks(root) {
  return fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "task.json")))
    .map((d) => ({ dir: path.join(root, d), ...JSON.parse(fs.readFileSync(path.join(root, d, "task.json"), "utf8")) }));
}
