#!/usr/bin/env node
// Runs the benchmark: each arm N times in alternating order, each run in a fresh temp folder with only SPEC.md, then
// the hidden grader and the project's own checks, and finally the report.
//
//   node benchmarks/orqestra-vs-claude-code/run-all.mjs --spec padel --runs 3
//   options: --arms A,B,C  --time-cap-min 45  --token-cap 10000000 (uncached input + output)  --cost-cap-usd 40  --b-tools claude,codex
//            --out results/<name>  --skip-build
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH_DIR, REPO_DIR, copyDir, countLoc, parseGraderOutput, redact, setupInfo, subscriptionEnv, subscriptionProblems } from "./lib/common.mjs";
import { runClaudeCode } from "./run-claude-code.mjs";
import { runOrqestra } from "./run-orqestra.mjs";
import { writeReport } from "./report.mjs";
import { findBrowser } from "./grader/cdp.mjs";

export const SPECS = { padel: path.join(BENCH_DIR, "task", "SPEC.md"), hello: path.join(BENCH_DIR, "task-hello", "SPEC.md") };

// Round r runs the arms rotated by r, so no arm always goes first (warm caches, rate-limit windows).
export function armOrder(arms, round) {
  const k = round % arms.length;
  return [...arms.slice(k), ...arms.slice(0, k)];
}

export function parseArgs(argv) {
  const get = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const spec = get("spec", "padel");
  if (!SPECS[spec]) throw new Error(`Unknown spec ${spec} (padel or hello).`);
  const date = new Date().toISOString().slice(0, 10);
  return {
    spec,
    runs: Math.max(1, Number(get("runs", 3))),
    arms: get("arms", "A,B,C").split(",").map((a) => a.trim().toUpperCase()).filter((a) => ["A", "B", "C"].includes(a)),
    timeCapMs: Number(get("time-cap-min", 45)) * 60_000,
    tokenCap: Number(get("token-cap", 10_000_000)) || null,
    costCapUsd: Number(get("cost-cap-usd", 40)) || null,
    bTools: get("b-tools", "claude,codex").split(",").map((t) => t.trim()),
    model: get("model", "claude-opus-5-5"),
    out: path.resolve(BENCH_DIR, get("out", path.join("results", spec === "padel" ? date : `${date}-${spec}`))),
    skipBuild: argv.includes("--skip-build"),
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

async function oneRun(cfg, arm, n, specText) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-run-"));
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
      : await runOrqestra({ ...common, arm, tools: arm === "B" ? cfg.bTools : ["claude"], claudeModel: cfg.model });
  } catch (e) {
    armResult = { arm, status: "crashed", why: String(e?.message ?? e) };
  }
  console.log(`  ${arm}-${n}: ${armResult.status} in ${Math.round((armResult.wallMs ?? 0) / 1000)} s; grading`);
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
  // Subscriptions only: refuse to start when a tool would run on an API key (a bill) instead of its subscription.
  const tools = [...new Set(cfg.arms.flatMap((a) => (a === "B" ? cfg.bTools : ["claude"])))];
  const env = subscriptionEnv();
  const problems = subscriptionProblems({ tools, claudeStatus: run("claude", ["auth", "status"], { env, timeout: 30_000 }).stdout, codexStatus: (({ stdout, stderr }) => stdout + stderr)(run("codex", ["login", "status"], { env, timeout: 30_000 })) });
  if (problems.length) throw new Error(`Not starting: ${problems.join(" ")}`);
  fs.mkdirSync(cfg.out, { recursive: true });
  if (!findBrowser()) console.log("Warning: no Chrome or Edge found; the browser tests will fail.");
  if (!cfg.skipBuild && cfg.arms.some((a) => a !== "A")) {
    console.log("Building the desktop app (setup, not timed)...");
    const b = run("npm", ["run", "build", "-w", "@0rqestra/desktop"], { cwd: REPO_DIR, timeout: 10 * 60_000 });
    if (!b.ok) throw new Error(`Build failed:\n${b.tail}`);
  }
  const specText = fs.readFileSync(SPECS[cfg.spec], "utf8");
  const setup = { ...setupInfo(), spec: cfg.spec, runs: cfg.runs, arms: cfg.arms, caps: { timeMin: cfg.timeCapMs / 60_000, tokens: cfg.tokenCap, costUsd: cfg.costCapUsd }, model: cfg.model, bTools: cfg.bTools };
  fs.writeFileSync(path.join(cfg.out, "setup.json"), JSON.stringify(setup, null, 2));
  const results = [];
  for (let round = 0; round < cfg.runs; round++) {
    for (const arm of armOrder(cfg.arms, round)) results.push(await oneRun(cfg, arm, round + 1, specText));
  }
  return writeReport(cfg.out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cfg = parseArgs(process.argv);
  const { reportFile } = await runAll(cfg);
  console.log(`Report: ${reportFile}`);
}
