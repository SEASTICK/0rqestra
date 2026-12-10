#!/usr/bin/env node
// Grades every saved app in a results folder again with the current grader (no AI calls), each in a fresh temp copy.
// The grade from the run itself stays in run.json as graderAtRun, and the report shows both.
//   node benchmarks/orqestra-vs-claude-code/regrade.mjs results/<date> "why the grader changed"
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BENCH_DIR, copyDir, parseGraderOutput } from "./lib/common.mjs";
import { loadRuns, writeReport } from "./report.mjs";

const outDir = path.resolve(BENCH_DIR, process.argv[2] ?? ".");
const why = process.argv[3] ?? "grader fix";
for (const r of loadRuns(outDir)) {
  const dir = path.join(outDir, `${r.arm}-${r.n}`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-regrade-"));
  copyDir(path.join(dir, "app"), path.join(root, "app"));
  copyDir(path.join(BENCH_DIR, "grader"), path.join(root, ".grader"));
  const g = spawnSync(process.execPath, [path.join(root, ".grader", "grade.mjs"), "--app", path.join(root, "app"), "--spec", r.spec], { cwd: root, encoding: "utf8", timeout: 20 * 60_000 });
  const grader = parseGraderOutput(g.stdout);
  const run = JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8"));
  run.graderAtRun ??= run.grader;
  run.grader = { ...grader, regraded: { at: new Date().toISOString(), why } };
  fs.writeFileSync(path.join(dir, "run.json"), JSON.stringify(run, null, 2));
  console.log(`${r.arm}-${r.n}: at run ${run.graderAtRun.passed}/${run.graderAtRun.total}, now ${grader.passed}/${grader.total}`);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* removed by the OS later */ }
}
console.log(writeReport(outDir).reportFile);
