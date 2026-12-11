import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NODE_IMAGE, type TestDocker } from "./test-check";

// The project's own checks, which builders and testers may run on their work before it goes to review: installing the
// packages, the type check and the tests. One fixed list, built from package.json; never a command from a model.
//
// Where they run:
// - With Docker: in a locked container on a copy of the project (as test-check.ts): no environment from this computer,
//   no network except for the install, an unprivileged user, limits on memory, processes and time.
// - Without Docker: on this computer, only when the project's "local checks" switch is on (off by default). Then they run
//   in the run's workspace, with an environment without keys or tokens, install scripts off and time limits, but NOT in
//   a sandbox: the type check and test scripts come from package.json, and tests and packages are code that runs as
//   the user, with the user's files and network (like Claude Code running commands). See the commit note.

export type CheckId = "install" | "typecheck" | "test";
export const CHECK_IDS: readonly CheckId[] = ["install", "typecheck", "test"];
export const CHECK_TIMEOUT_MS: Record<CheckId, number> = { install: 10 * 60_000, typecheck: 3 * 60_000, test: 5 * 60_000 };
const OUTPUT_CHARS = 4000;
// Keys, tokens and sign-ins never reach the project's code (the same rule as the app's approved checks, plus the
// providers' own variables).
const SECRET_ENV = /(key|token|secret|password|passwd|credential|auth|cookie|session|private)/i;
const PROVIDER_ENV = /^(ANTHROPIC|OPENAI|CODEX|CLAUDE|GEMINI|GOOGLE|AZURE|AWS|GH|GITHUB|NPM_TOKEN|NODE_AUTH)/i;

export interface CheckOutcome { id: CheckId; ok: boolean; code: number | null; output: string; ms: number; note: string }
export interface CheckRunner {
  mode: "docker" | "local";
  run(id: CheckId, workspace: string): Promise<CheckOutcome>;
}

interface PackageJson { scripts?: Record<string, string> }

function readPackage(workspace: string): PackageJson | null {
  try { return JSON.parse(fs.readFileSync(path.join(workspace, "package.json"), "utf8")) as PackageJson; } catch { return null; }
}

// What the project offers: install when it has a package.json, the type check when it has a typecheck script or a
// tsconfig.json, the tests when it has a real test script (not npm's placeholder).
export function availableChecks(workspace: string): CheckId[] {
  const pkg = readPackage(workspace);
  if (!pkg) return [];
  const scripts = pkg.scripts ?? {};
  const out: CheckId[] = ["install"];
  if (scripts.typecheck || fs.existsSync(path.join(workspace, "tsconfig.json"))) out.push("typecheck");
  if (scripts.test && !/no test specified/i.test(scripts.test)) out.push("test");
  return out;
}

// The fixed command for a check: arguments only, nothing from a model.
export function checkCommand(id: CheckId, workspace: string): string[] | null {
  if (!availableChecks(workspace).includes(id)) return null;
  const scripts = readPackage(workspace)?.scripts ?? {};
  if (id === "install") return ["npm", fs.existsSync(path.join(workspace, "package-lock.json")) ? "ci" : "install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"];
  if (id === "typecheck") return scripts.typecheck ? ["npm", "run", "typecheck", "--silent"] : ["npx", "--no-install", "tsc", "--noEmit"];
  return ["npm", "test", "--silent"];
}

export function isCheckId(value: unknown): value is CheckId {
  return typeof value === "string" && (CHECK_IDS as readonly string[]).includes(value);
}

export function cleanEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET_ENV.test(k) && !PROVIDER_ENV.test(k)) out[k] = v;
  return { ...out, CI: "1", npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_ignore_scripts: "true" };
}

const trim = (s: string) => (s.length > OUTPUT_CHARS ? `[... earlier output cut ...]\n${s.slice(-OUTPUT_CHARS)}` : s).trim();

function summary(id: CheckId, ok: boolean, out: string): string {
  if (id === "install") return ok ? "packages installed" : "the install failed";
  if (id === "typecheck") {
    const errors = (out.match(/error TS\d+/g) ?? []).length;
    return ok ? "typecheck clean" : `typecheck: ${errors || "some"} error${errors === 1 ? "" : "s"}`;
  }
  const num = (re: RegExp) => { let n = 0; for (const m of out.matchAll(re)) n = Math.max(n, Number(m[1])); return n; };
  const pass = num(/(?:ℹ |# )?pass(?:ed)? (\d+)/gi) || num(/(\d+) pass(?:ed|ing)?\b/gi);
  const fail = num(/(?:ℹ |# )?fail(?:ed)? (\d+)/gi) || num(/(\d+) fail(?:ed|ing)?\b/gi);
  return ok ? `${pass || "all"} test${pass === 1 ? "" : "s"} pass` : `${fail || "some"} test${fail === 1 ? "" : "s"} fail${pass ? `, ${pass} pass` : ""}`;
}

type Spawner = (cmd: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ code: number | null; out: string; timedOut: boolean }>;

const spawnFixed: Spawner = (cmd, cwd, env, timeoutMs) => new Promise((resolve) => {
  // On Windows npm and npx are .cmd files, which need a shell; the arguments are fixed constants, never model text.
  const child = spawn(cmd[0]!, cmd.slice(1), { cwd, env, shell: process.platform === "win32", windowsHide: true });
  let out = "";
  let timedOut = false;
  const add = (b: Buffer) => { if (out.length < OUTPUT_CHARS * 4) out += b.toString("utf8"); };
  child.stdout?.on("data", add);
  child.stderr?.on("data", add);
  const timer = setTimeout(() => {
    timedOut = true;
    if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGKILL");
  }, timeoutMs);
  child.on("error", (e) => { out += `\n${e.message}`; });
  child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, timedOut }); });
});

// On this computer (see the note at the top). `enabled` is read before every check, so switching it off stops new ones.
export function localCheckRunner(o: { enabled: () => boolean; spawn?: Spawner; env?: NodeJS.ProcessEnv }): CheckRunner & { enabled: () => boolean } {
  const run = o.spawn ?? spawnFixed;
  return {
    mode: "local",
    enabled: o.enabled,
    async run(id, workspace) {
      const t0 = Date.now();
      if (!o.enabled()) return { id, ok: false, code: null, output: "", ms: 0, note: "Local checks are off for this project." };
      if (!isCheckId(id)) return { id, ok: false, code: null, output: "", ms: 0, note: `"${String(id)}" is not one of the project's checks (${CHECK_IDS.join(", ")}).` };
      const cmd = checkCommand(id, workspace);
      if (!cmd) return { id, ok: false, code: null, output: "", ms: 0, note: `The project has no ${id} check.` };
      const r = await run(cmd, workspace, cleanEnv(o.env), CHECK_TIMEOUT_MS[id]);
      const ok = r.code === 0 && !r.timedOut;
      return { id, ok, code: r.code, output: trim(r.out), ms: Date.now() - t0, note: r.timedOut ? `${id} stopped after ${CHECK_TIMEOUT_MS[id] / 60_000} minutes` : summary(id, ok, r.out) };
    },
  };
}

// In a locked container on a copy of the workspace: the install with a network, every other check without one.
export function dockerCheckRunner(docker: TestDocker): CheckRunner {
  return {
    mode: "docker",
    async run(id, workspace) {
      const t0 = Date.now();
      if (!isCheckId(id)) return { id, ok: false, code: null, output: "", ms: 0, note: `"${String(id)}" is not one of the project's checks.` };
      const cmd = checkCommand(id, workspace);
      if (!cmd) return { id, ok: false, code: null, output: "", ms: 0, note: `The project has no ${id} check.` };
      const name = `orqestra-check-${crypto.randomBytes(6).toString("hex")}`;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-check-"));
      try {
        fs.cpSync(workspace, path.join(dir, "app"), { recursive: true, dereference: false, filter: (src) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(path.relative(workspace, src) ? `/${path.relative(workspace, src)}` : "") && !fs.lstatSync(src).isSymbolicLink() });
        const locked = ["run", "--rm", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000", "--label", "dev.orqestra.tests=1", "--memory", "2g", "--cpus", "2", "--pids-limit", "512", "-e", "HOME=/tmp", "-e", "CI=1", "-e", "npm_config_cache=/tmp/.npm", "-v", `${dir}:/work`, "-w", "/work/app", "--tmpfs", "/tmp:exec"];
        const install = checkCommand("install", workspace)!;
        const r1 = await docker.run([...locked, "--name", `${name}-i`, NODE_IMAGE, ...install], { timeoutMs: CHECK_TIMEOUT_MS.install });
        if (id === "install" || r1.code !== 0) return { id, ok: r1.code === 0, code: r1.code, output: trim(r1.out), ms: Date.now() - t0, note: summary("install", r1.code === 0, r1.out) };
        const r2 = await docker.run([...locked, "--network", "none", "--name", `${name}-c`, NODE_IMAGE, ...cmd], { timeoutMs: CHECK_TIMEOUT_MS[id] });
        return { id, ok: r2.code === 0, code: r2.code, output: trim(r2.out), ms: Date.now() - t0, note: summary(id, r2.code === 0, r2.out) };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

// Docker when it is there; else this computer when the project allows it; else nothing runs.
export function chooseCheckRunner(o: { docker: TestDocker | null; localEnabled: () => boolean }): CheckRunner | null {
  if (o.docker?.available()) return dockerCheckRunner(o.docker);
  if (o.localEnabled()) return localCheckRunner({ enabled: o.localEnabled });
  return null;
}

// The type check's errors in the given files only ("src/app.ts(76,44): error TS2345: ..."), so a task is sent back
// only for its own files, not for another task's unfinished work.
export function errorsIn(output: string, files: string[]): string[] {
  const own = new Set(files.map((f) => f.replace(/\\/g, "/").toLowerCase()));
  return output.split(/\r?\n/).filter((line) => {
    const m = /^\s*([^\s(][^(]*?)\(\d+,\d+\): error TS\d+/.exec(line) ?? /^\s*([^\s:][^:]*?):\d+:\d+ - error TS\d+/.exec(line);
    return m ? own.has(m[1]!.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase()) : false;
  });
}
