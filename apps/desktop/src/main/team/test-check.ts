import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The project's own tests, run by the app in a locked container after the team's work passes its other checks
// (Philip, 7 December 2026: "writing pytest tests is not the same as running them"). Nothing here comes from a model
// as a command: the app finds the test suites by their file names and builds fixed `docker run` arguments.
//
// Two steps per suite, on a copy of the suite's folder (never the project folder itself):
// 1. install: the packages the suite names (requirements.txt / package.json) and the test runner. This step needs the
//    package registry, so it has a network; it runs nothing of the project.
// 2. test: the tests, with no network at all, as a user without root, with limits on memory, CPU, processes and time.
// The containers get no environment variables from this computer, so no key can reach the project's code.

export type TestState = "passed" | "failed" | "not_run";

export interface TestSuite {
  kind: "python" | "node";
  // The folder the suite runs in, relative to the workspace ("" for the workspace itself).
  root: string;
  // The test files found in it, relative to the workspace.
  files: string[];
}

export interface SuiteResult extends TestSuite {
  state: TestState;
  passed: number;
  failed: number;
  // The end of the output, for the agents and the run's log.
  output: string;
  note: string;
}

export interface TestResult {
  state: TestState;
  suites: SuiteResult[];
  note: string;
}

export interface TestDocker {
  available(): boolean;
  run(args: string[], options?: { timeoutMs?: number }): Promise<{ code: number; out: string }>;
}

export const PYTHON_IMAGE = "python:3.12-slim";
export const NODE_IMAGE = "node:22-alpine";
export const INSTALL_TIMEOUT_MS = 10 * 60_000;
export const TEST_TIMEOUT_MS = 5 * 60_000;
const MAX_SUITES = 3;
const OUTPUT_CHARS = 4000;

const PY_TEST = /(^|\/)(test_[^/]+|[^/]+_test)\.py$/i;
const SKIP = /(^|\/)(node_modules|\.deps|\.git|__pycache__|\.venv|venv)(\/|$)/;

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

// The suites in a project's files: Python tests (test_*.py or *_test.py) run from the nearest folder above them with
// requirements.txt or pyproject.toml (else the folder above a tests/ folder); Node.js tests where a package.json has a
// real "test" script.
export function findSuites(files: string[], readFile: (p: string) => string | null): TestSuite[] {
  const all = files.map((f) => f.replace(/\\/g, "/")).filter((f) => !SKIP.test(f));
  const have = new Set(all.map((f) => f.toLowerCase()));
  const suites = new Map<string, TestSuite>();
  for (const f of all.filter((x) => PY_TEST.test(x))) {
    let root: string | null = null;
    for (let d = dirOf(f); ; d = dirOf(d)) {
      if (have.has(join(d, "requirements.txt").toLowerCase()) || have.has(join(d, "pyproject.toml").toLowerCase())) { root = d; break; }
      if (!d) break;
    }
    if (root === null) { const d = dirOf(f); root = /(^|\/)tests?$/i.test(d) ? dirOf(d) : d; }
    const key = `python:${root}`;
    suites.set(key, { kind: "python", root, files: [...(suites.get(key)?.files ?? []), f] });
  }
  for (const f of all.filter((x) => /(^|\/)package\.json$/i.test(x))) {
    try {
      const pkg = JSON.parse(readFile(f) ?? "") as { scripts?: Record<string, unknown> };
      const script = pkg.scripts?.test;
      if (typeof script !== "string" || !script.trim() || /no test specified/i.test(script)) continue;
      const root = dirOf(f);
      suites.set(`node:${root}`, { kind: "node", root, files: [f] });
    } catch {
      continue;
    }
  }
  return [...suites.values()].slice(0, MAX_SUITES);
}

const LOCKED = ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000", "--label", "dev.orqestra.tests=1"];

export function installArgs(suite: TestSuite, dir: string, name: string, extra: string[] = []): string[] {
  const base = ["run", "--rm", "--name", `${name}-install`, ...LOCKED, "--memory", "2g", "--cpus", "2", "--pids-limit", "512", "-e", "HOME=/tmp", ...extra, "-v", `${dir}:/work`, "-w", "/work/app", "--tmpfs", "/tmp:exec"];
  if (suite.kind === "python") {
    return [...base, PYTHON_IMAGE, "sh", "-c", "pip install --no-cache-dir --disable-pip-version-check -q --target /work/.deps pytest $( [ -f requirements.txt ] && echo -r requirements.txt ) $( [ -f pyproject.toml ] && echo . )"];
  }
  return [...base, "-e", "npm_config_cache=/tmp/.npm", "-e", "npm_config_update_notifier=false", "-e", "npm_config_fund=false", "-e", "npm_config_audit=false", NODE_IMAGE, "sh", "-c", "if [ -f package-lock.json ]; then npm ci; else npm install; fi"];
}

export function testArgs(suite: TestSuite, dir: string, name: string): string[] {
  const base = ["run", "--rm", "--name", `${name}-test`, ...LOCKED, "--network", "none", "--memory", "1g", "--cpus", "1", "--pids-limit", "256", "-e", "HOME=/tmp", "-v", `${dir}:/work`, "-w", "/work/app", "--tmpfs", "/tmp:exec"];
  if (suite.kind === "python") return [...base, "-e", "PYTHONPATH=/work/.deps:/work/app", "-e", "PYTHONDONTWRITEBYTECODE=1", PYTHON_IMAGE, "python", "-m", "pytest", "-q", "-p", "no:cacheprovider"];
  return [...base, "-e", "CI=1", NODE_IMAGE, "npm", "test", "--silent"];
}

// "3 passed, 1 failed, 2 warnings in 0.4s" (pytest) or "Tests: 1 failed, 3 passed" (Jest/Vitest-like).
export function countResults(out: string): { passed: number; failed: number } {
  const num = (re: RegExp) => { let n = 0; for (const m of out.matchAll(re)) n = Math.max(n, Number(m[1])); return n; };
  return { passed: num(/(\d+) passed/g), failed: num(/(\d+) (?:failed|errors?)\b/g) };
}

const tail = (s: string) => (s.length > OUTPUT_CHARS ? `…${s.slice(-OUTPUT_CHARS)}` : s).trim();

// Copies the suite's folder to a fresh temporary folder (without installed packages), so the containers never see or
// change the project folder.
function copySuite(workspace: string, root: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-tests-"));
  const from = path.join(workspace, root);
  fs.cpSync(from, path.join(dir, "app"), { recursive: true, dereference: false, filter: (src) => !SKIP.test(path.relative(from, src).replace(/\\/g, "/")) && !fs.lstatSync(src).isSymbolicLink() });
  fs.mkdirSync(path.join(dir, ".deps"), { recursive: true });
  // The container's user is not this computer's user: it may write in the copy, nowhere else.
  const open = (p: string) => { fs.chmodSync(p, fs.statSync(p).isDirectory() ? 0o777 : 0o666); if (fs.statSync(p).isDirectory()) for (const e of fs.readdirSync(p)) open(path.join(p, e)); };
  if (process.platform !== "win32") open(dir);
  return dir;
}

export async function runSuite(docker: TestDocker, workspace: string, suite: TestSuite, extraInstall: string[] = []): Promise<SuiteResult> {
  const name = `orqestra-tests-${crypto.randomBytes(6).toString("hex")}`;
  let dir: string | null = null;
  try {
    dir = copySuite(workspace, suite.root);
    const install = await docker.run(installArgs(suite, dir, name, extraInstall), { timeoutMs: INSTALL_TIMEOUT_MS });
    if (install.code !== 0) {
      const down = /cannot connect to the docker daemon|docker daemon is not running|error during connect/i.test(install.out);
      return { ...suite, state: "not_run", passed: 0, failed: 0, output: tail(install.out), note: down ? "Docker is installed but not running, so the tests did not run." : "The packages the tests need could not be installed, so the tests did not run." };
    }
    const run = await docker.run(testArgs(suite, dir, name), { timeoutMs: TEST_TIMEOUT_MS });
    const counts = countResults(run.out);
    // pytest: 5 means no tests were collected.
    if (suite.kind === "python" && run.code === 5) return { ...suite, state: "not_run", ...counts, output: tail(run.out), note: "pytest found no tests to run." };
    const passed = run.code === 0;
    return { ...suite, state: passed ? "passed" : "failed", ...counts, output: tail(run.out), note: passed ? `${counts.passed || "All"} test${counts.passed === 1 ? "" : "s"} passed` : `${counts.failed || "Some"} test${counts.failed === 1 ? "" : "s"} failed${counts.passed ? `, ${counts.passed} passed` : ""}` };
  } catch (error) {
    return { ...suite, state: "not_run", passed: 0, failed: 0, output: "", note: `The tests could not be run: ${(error as Error).message}` };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Runs every suite. Without Docker the tests are not run, and the result says so (never "passed").
export async function runTests(docker: TestDocker | null, workspace: string, suites: TestSuite[], extraInstall: string[] = []): Promise<TestResult> {
  if (!suites.length) return { state: "not_run", suites: [], note: "The project has no tests." };
  if (!docker || !docker.available()) return { state: "not_run", suites: suites.map((s) => ({ ...s, state: "not_run", passed: 0, failed: 0, output: "", note: "Docker is not installed or not running." })), note: "The tests were not run: they run in a locked Docker container, and Docker is not available on this computer." };
  const results: SuiteResult[] = [];
  for (const s of suites) results.push(await runSuite(docker, workspace, s, extraInstall));
  const state: TestState = results.some((r) => r.state === "failed") ? "failed" : results.every((r) => r.state === "passed") ? "passed" : "not_run";
  const note = results.map((r) => `${r.root || "the project"}: ${r.note}`).join("; ");
  return { state, suites: results, note };
}

// The written files a failing run points at (a path in the output), so the task that wrote them can fix them.
export function blamedFiles(result: TestResult, written: string[]): string[] {
  const out = result.suites.filter((s) => s.state === "failed").map((s) => ({ root: s.root, text: s.output.replace(/\\/g, "/") }));
  return written.filter((w) => out.some(({ root, text }) => {
    const local = root && w.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? w.slice(root.length + 1) : w;
    return text.includes(local) || text.includes(w);
  }));
}
