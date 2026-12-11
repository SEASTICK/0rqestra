#!/usr/bin/env node
// Runs the benchmark: each arm N times in alternating order, each run in a fresh temp folder with only SPEC.md, then
// the hidden grader and the project's own checks, and finally the report.
//
//   node benchmarks/orqestra-vs-claude-code/run-all.mjs --spec padel --runs 3
//   options: --arms A,B,C  --time-cap-min 45  --token-cap 10000000 (uncached input + output)  --cost-cap-usd 40  --b-tools claude,codex
//            --out results/<name>  --skip-build
//   When a subscription's usage limit is reached, the run in progress is set aside (not counted) and the benchmark
//   stops. Continue after the reset with:  node .../run-all.mjs --resume results/<name>
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH_DIR, REPO_DIR, copyDir, countLoc, parseGraderOutput, redact, setupInfo, subscriptionEnv, subscriptionProblems } from "./lib/common.mjs";
import { runClaudeCode } from "./run-claude-code.mjs";
import { runOrqestra } from "./run-orqestra.mjs";
import { writeCombined, writeReport } from "./report.mjs";
import { findBrowser } from "./grader/cdp.mjs";

export const SPECS = { padel: path.join(BENCH_DIR, "task", "SPEC.md"), hello: path.join(BENCH_DIR, "task-hello", "SPEC.md"), library: path.join(BENCH_DIR, "task-library", "SPEC.md") };

// Round r runs the arms rotated by r, so no arm always goes first (warm caches, rate-limit windows).
export function armOrder(arms, round) {
  const k = round % arms.length;
  return [...arms.slice(k), ...arms.slice(0, k)];
}

export function parseArgs(argv) {
  const get = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  // One spec, or several in a row ("padel,library", or "both" for those two), each into its own folder.
  const specs = get("spec", "padel").replace(/^both$/, "padel,library").split(",").map((s) => s.trim()).filter(Boolean);
  for (const s of specs) if (!SPECS[s]) throw new Error(`Unknown spec ${s} (${Object.keys(SPECS).join(", ")}, or both).`);
  const spec = specs[0];
  const date = new Date().toISOString().slice(0, 10);
  return {
    spec,
    specs,
    runs: Math.max(1, Number(get("runs", 3))),
    arms: get("arms", "A,B,C").split(",").map((a) => a.trim().toUpperCase()).filter((a) => ["A", "B", "C"].includes(a)),
    timeCapMs: Number(get("time-cap-min", 45)) * 60_000,
    tokenCap: Number(get("token-cap", 10_000_000)) || null,
    costCapUsd: Number(get("cost-cap-usd", 40)) || null,
    bTools: get("b-tools", "claude,codex").split(",").map((t) => t.trim()),
    model: get("model", "claude-opus-5-5"),
    out: path.resolve(BENCH_DIR, get("resume", get("out", path.join("results", spec === "padel" ? date : `${date}-${spec}`)))),
    resume: argv.includes("--resume"),
    skipBuild: argv.includes("--skip-build"),
    // 0rqestra's agents may run the project's install (scripts off), type check and tests on this computer when Docker
    // is not available: the app's per-project "local checks" switch, turned on explicitly here (--no-local-checks: off).
    localChecks: !argv.includes("--no-local-checks"),
  };
}

function run(cmd, args, opts) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 2 ** 20, ...opts });
  return { ok: r.status === 0, code: r.status, ms: Date.now() - t0, stdout: r.stdout ?? "", stderr: r.stderr ?? "", tail: redact(String((r.stdout ?? "") + (r.stderr ?? "")).slice(-1500)) };
}

// The project's own checks, after the grader (which ran npm install when the arm did not).
export function projectChecks(appDir) {
  let scripts = {};
  try { scripts = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8")).scripts ?? {}; } catch { /* none */ }
  const script = (name, timeout) => (scripts[name] ? (({ ok, ms, tail }) => ({ defined: true, ok, ms, tail }))(run("npm", ["run", name], { cwd: appDir, timeout })) : { defined: false, ok: null });
  return { typecheck: script("typecheck", 180_000), lint: script("lint", 180_000), ownTests: script("test", 300_000), loc: countLoc(appDir) };
}

// The runs still to do, in the benchmark's fixed order (rounds, arms rotated per round): every one without a counted
// result in the results folder. A run set aside at a usage limit has no result there, so it is done again.
export function pendingRuns(cfg, outDir) {
  const out = [];
  for (let round = 0; round < cfg.runs; round++) {
    for (const arm of armOrder(cfg.arms, round)) {
      const n = round + 1;
      if (!fs.existsSync(path.join(outDir, `${arm}-${n}`, "run.json"))) out.push({ arm, n });
    }
  }
  return out;
}

async function oneRun(cfg, arm, n, specText) {
  // The folder's real, long path: with a short (8.3) TEMP path Claude Code sees its own folder under another name and
  // refuses every write as outside it.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-run-")));
  const appDir = path.join(root, "app");
  const logDir = path.join(root, "logs");
  fs.mkdirSync(appDir);
  fs.writeFileSync(path.join(appDir, "SPEC.md"), specText);
  const startedAt = new Date().toISOString();
  console.log(`[${startedAt}] ${arm}-${n}: starting in ${root}`);
  const common = { appDir, logDir, timeCapMs: cfg.timeCapMs, tokenCap: cfg.tokenCap };
  let armResult;
  try {
    armResult = arm === "A" ? await runClaudeCode({ ...common, specText, model: cfg.model, costCapUsd: cfg.costCapUsd })
      : await runOrqestra({ ...common, arm, tools: arm === "B" ? cfg.bTools : ["claude"], claudeModel: cfg.model, localChecks: cfg.localChecks });
  } catch (e) {
    armResult = { arm, status: "crashed", why: String(e?.message ?? e) };
  }
  console.log(`  ${arm}-${n}: ${armResult.status} in ${Math.round((armResult.wallMs ?? 0) / 1000)} s${armResult.status === "limit" ? "" : "; grading"}`);
  if (armResult.status === "limit") {
    // Not counted: kept apart, for anyone checking, and done again from the start after the reset.
    const aside = path.join(cfg.out, "_limited", `${arm}-${n}-${startedAt.replace(/[:.]/g, "-")}`);
    copyDir(appDir, path.join(aside, "app"), new Set(["node_modules", ".git"]));
    if (fs.existsSync(logDir)) copyDir(logDir, path.join(aside, "logs"));
    fs.writeFileSync(path.join(aside, "run.json"), JSON.stringify({ arm, n, spec: cfg.spec, startedAt, ...armResult }, null, 2));
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* removed by the OS later */ }
    return { arm, n, ...armResult };
  }
  // The grader comes in only now, next to the app (never inside it).
  const graderDir = path.join(root, ".grader");
  copyDir(path.join(BENCH_DIR, "grader"), graderDir);
  const g = run(process.execPath, [path.join(graderDir, "grade.mjs"), "--app", appDir, "--spec", cfg.spec], { cwd: root, timeout: 20 * 60_000, shell: false });
  const grader = parseGraderOutput(g.stdout);
  const checks = projectChecks(appDir);
  const result = { arm, n, spec: cfg.spec, startedAt, ...armResult, grader, checks };
  const dest = path.join(cfg.out, `${arm}-${n}`);
  fs.rmSync(dest, { recursive: true, force: true });
  copyDir(appDir, path.join(dest, "app"), new Set(["node_modules", ".git"]));
  if (fs.existsSync(logDir)) copyDir(logDir, path.join(dest, "logs"));
  fs.writeFileSync(path.join(dest, "grader-stdout.log"), redact(g.stdout + g.stderr));
  fs.writeFileSync(path.join(dest, "run.json"), JSON.stringify(result, null, 2));
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { console.log(`  (could not remove ${root} yet)`); }
  console.log(`  ${arm}-${n}: hidden tests ${grader.passed}/${grader.total}`);
  return result;
}

export async function runAll(cfg) {
  const earlier = path.join(cfg.out, "setup.json");
  if (cfg.resume) {
    if (!fs.existsSync(earlier)) throw new Error(`Nothing to resume in ${cfg.out}.`);
    const s0 = JSON.parse(fs.readFileSync(earlier, "utf8"));
    Object.assign(cfg, { arms: s0.arms, bTools: s0.bTools });
  }
  // Subscriptions only: refuse to start when a tool would run on an API key (a bill) instead of its subscription.
  const tools = [...new Set(cfg.arms.flatMap((a) => (a === "B" ? cfg.bTools : ["claude"])))];
  const env = subscriptionEnv();
  const problems = subscriptionProblems({ tools, claudeStatus: run("claude", ["auth", "status"], { env, timeout: 30_000 }).stdout, codexStatus: (({ stdout, stderr }) => stdout + stderr)(run("codex", ["login", "status"], { env, timeout: 30_000 })) });
  if (problems.length) throw new Error(`Not starting: ${problems.join(" ")}`);
  // A fresh start never mixes with runs already in the folder (they would be skipped as done, or overwritten).
  if (!cfg.resume && fs.existsSync(cfg.out) && fs.readdirSync(cfg.out).some((d) => fs.existsSync(path.join(cfg.out, d, "run.json")))) {
    throw new Error(`${cfg.out} already holds runs. Continue them with --resume, or choose another --out.`);
  }
  fs.mkdirSync(cfg.out, { recursive: true });
  if (!findBrowser()) console.log("Warning: no Chrome or Edge found; the browser tests will fail.");
  if (!cfg.skipBuild && cfg.arms.some((a) => a !== "A")) {
    console.log("Building the desktop app (setup, not timed)...");
    const b = run("npm", ["run", "build", "-w", "@0rqestra/desktop"], { cwd: REPO_DIR, timeout: 10 * 60_000 });
    if (!b.ok) throw new Error(`Build failed:\n${b.tail}`);
  }
  const setupFile = path.join(cfg.out, "setup.json");
  const session = { ...setupInfo(), startedAt: new Date().toISOString() };
  let setup;
  if (cfg.resume && fs.existsSync(setupFile)) {
    // A resumed benchmark keeps its first settings, so every run is under the same rules; each session is recorded.
    setup = JSON.parse(fs.readFileSync(setupFile, "utf8"));
    Object.assign(cfg, { spec: setup.spec, runs: setup.runs, arms: setup.arms, timeCapMs: setup.caps.timeMin * 60_000, tokenCap: setup.caps.tokens, costCapUsd: setup.caps.costUsd, model: setup.model, bTools: setup.bTools, localChecks: setup.localChecks === true });
    if (session.orqestraCommit !== setup.orqestraCommit) console.log(`Note: the 0rqestra commit changed since the first session (${setup.orqestraCommit?.slice(0, 12)} -> ${session.orqestraCommit?.slice(0, 12)}); the report says so.`);
    setup.sessions = [...(setup.sessions ?? []), session];
  } else {
    setup = { ...session, spec: cfg.spec, runs: cfg.runs, arms: cfg.arms, caps: { timeMin: cfg.timeCapMs / 60_000, tokens: cfg.tokenCap, costUsd: cfg.costCapUsd }, model: cfg.model, bTools: cfg.bTools, localChecks: cfg.localChecks, sessions: [session] };
  }
  fs.writeFileSync(setupFile, JSON.stringify(setup, null, 2));
  const specText = fs.readFileSync(SPECS[cfg.spec], "utf8");
  const plan = pendingRuns(cfg, cfg.out);
  console.log(`${plan.length} run(s) to do: ${plan.map(({ arm, n }) => `${arm}-${n}`).join(", ") || "none"}`);
  for (const { arm, n } of plan) {
    const r = await oneRun(cfg, arm, n, specText);
    if (r.status === "limit") {
      const when = r.limit?.resetsAt ? new Date(r.limit.resetsAt * 1000).toLocaleString() : "when the provider's window resets";
      const progress = { stoppedAt: new Date().toISOString(), limit: r.limit, run: `${arm}-${n}`, left: pendingRuns(cfg, cfg.out).map(({ arm: a, n: k }) => `${a}-${k}`) };
      fs.writeFileSync(path.join(cfg.out, "progress.json"), JSON.stringify(progress, null, 2));
      writeReport(cfg.out);
      console.log(`STOPPED: the ${r.limit?.tool ?? "subscription"} usage limit was reached during ${arm}-${n} (not counted). It resets ${when}.`);
      console.log(`Continue then with: node benchmarks/orqestra-vs-claude-code/run-all.mjs --resume ${path.relative(BENCH_DIR, cfg.out).replaceAll("\\", "/")}`);
      return { stopped: progress, reportFile: path.join(cfg.out, "REPORT.md") };
    }
  }
  fs.rmSync(path.join(cfg.out, "progress.json"), { force: true });
  return writeReport(cfg.out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cfg = parseArgs(process.argv);
  let reportFile, stopped;
  if (cfg.specs.length > 1) {
    // Each spec into its own folder, one after the other; the top folder gets the side-by-side report.
    for (const spec of cfg.specs) {
      const out = path.join(cfg.out, spec);
      const sub = { ...cfg, spec, specs: [spec], out, resume: cfg.resume && fs.existsSync(path.join(out, "setup.json")) };
      fs.mkdirSync(out, { recursive: true });
      ({ stopped } = await runAll(sub));
      if (stopped) break;
      if (cfg.skipBuild === false) cfg.skipBuild = true;
    }
    reportFile = writeCombined(cfg.out, cfg.specs);
  } else ({ reportFile, stopped } = await runAll(cfg));
  console.log(`Report${stopped ? " (so far)" : ""}: ${reportFile}`);
  process.exit(stopped ? 3 : 0);
}
