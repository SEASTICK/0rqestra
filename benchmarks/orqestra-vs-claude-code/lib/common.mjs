// Shared harness code: process control with caps, the first-file watcher, line counts, grader parsing, statistics and
// token prices. Plain Node, no dependencies.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BENCH_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = path.resolve(BENCH_DIR, "..", "..");

// The same words for every arm. The spec is also in the project folder as SPEC.md.
export function taskPrompt(specText) {
  return [
    "Build the application specified below. The same text is in SPEC.md in the project folder; put every file in the project folder.",
    "Work on your own until it is complete: nobody will answer questions during the run.",
    "",
    specText.trim(),
  ].join("\n");
}

export function killTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
  else { try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } } }
}

// Runs a command with a time cap. onLine sees each stdout line and may return a reason to stop (a token or cost cap).
// Resolves with { code, timedOut, cappedBy, ms }.
export function runCapped(cmd, args, { cwd, env, timeCapMs, onLine, onStderr, shell = false, input = null }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, { cwd, env, shell, detached: process.platform !== "win32", stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"] });
    if (input !== null) { child.stdin.write(input); child.stdin.end(); }
    let cappedBy = null;
    let buf = "";
    const stop = (why) => { if (!cappedBy) { cappedBy = why; killTree(child); } };
    const timer = setTimeout(() => stop("time"), timeCapMs);
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        const why = onLine?.(line, Date.now() - t0);
        if (why) stop(why);
      }
    });
    child.stderr.on("data", (d) => onStderr?.(String(d)));
    child.on("error", (e) => { onStderr?.(`spawn error: ${e.message}\n`); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (buf.trim()) onLine?.(buf.replace(/\r$/, ""), Date.now() - t0);
      resolve({ code, timedOut: cappedBy === "time", cappedBy, ms: Date.now() - t0 });
    });
  });
}

// Polls a folder for the first file an arm writes (anything but the files the harness put there). The same method for
// every arm, so "time to first file" means the same thing.
export function watchFirstFile(dir, ignore = ["SPEC.md"], everyMs = 500) {
  const t0 = Date.now();
  let first = null;
  const look = () => {
    if (first !== null) return;
    try {
      if (fs.readdirSync(dir).some((f) => !ignore.includes(f))) first = Date.now() - t0;
    } catch { /* not there yet */ }
  };
  const timer = setInterval(look, everyMs);
  return { stop: () => { look(); clearInterval(timer); return first; } };
}

const CODE = /\.(ts|tsx|js|mjs|cjs|jsx|html|css|json|md|sql)$/i;
const SKIP = new Set(["node_modules", ".git", "data", ".grader", "dist", "coverage"]);
export function countLoc(dir) {
  const out = { files: 0, lines: 0, byExt: {} };
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (CODE.test(e.name) && e.name !== "package-lock.json" && e.name !== "SPEC.md") {
        const n = fs.readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).length;
        const ext = path.extname(e.name).toLowerCase();
        out.files += 1; out.lines += n; out.byExt[ext] = (out.byExt[ext] ?? 0) + n;
      }
    }
  };
  try { walk(dir); } catch { /* no folder */ }
  return out;
}

// The grader prints one line "GRADER_RESULT {json}". Anything else (npm noise) is ignored.
export function parseGraderOutput(stdout) {
  const line = String(stdout).split(/\r?\n/).reverse().find((l) => l.startsWith("GRADER_RESULT "));
  if (!line) return { ok: false, error: "The grader printed no result.", tests: [], passed: 0, total: 0 };
  let v;
  try { v = JSON.parse(line.slice("GRADER_RESULT ".length)); } catch { return { ok: false, error: "The grader result is not JSON.", tests: [], passed: 0, total: 0 }; }
  const tests = Array.isArray(v.tests) ? v.tests.map((t) => ({ id: String(t.id), title: String(t.title ?? t.id), pass: t.pass === true, ms: Number(t.ms) || 0, ...(t.error ? { error: String(t.error) } : {}) })) : [];
  return { ok: true, spec: v.spec, started: v.started === true, install: v.install ?? null, tests, passed: tests.filter((t) => t.pass).length, total: tests.length, startLog: v.startLog ?? "" };
}

// ---- statistics ----
export function median(xs) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
export function spread(xs) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!v.length) return null;
  return { min: Math.min(...v), max: Math.max(...v), n: v.length };
}
export const stat = (xs) => ({ median: median(xs), spread: spread(xs) });

// ---- API-equivalent prices (USD per million tokens). Subscriptions are not billed per token; this makes the arms
// comparable. Claude Opus 5.5: $4 in, $20 out, $0.20 cache read, cache write $5 (5 min) / $8 (1 h).
// Codex: no price is assumed; its tokens are reported and its cost is shown as not estimated. ----
export const PRICES = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 },
};
export function estimateCost(model, { inputTokens = 0, cachedInputTokens = 0, cacheWriteTokens = 0, outputTokens = 0 }) {
  const p = PRICES[model];
  if (!p) return null;
  return (inputTokens * p.input + cachedInputTokens * p.cacheRead + cacheWriteTokens * p.cacheWrite + outputTokens * p.output) / 1e6;
}

// 0rqestra's ledger reports input tokens with the cache reads and writes folded in, and the reads apart, so the writes
// cannot be told from fresh input. The uncached part is priced at the fresh-input rate (low) and the cache-write rate
// (high); the truth lies between.
export function estimateCostRange(model, { inputTokens = 0, cachedInputTokens = 0, outputTokens = 0 }) {
  const p = PRICES[model];
  if (!p) return null;
  const uncached = Math.max(0, inputTokens - cachedInputTokens);
  const base = cachedInputTokens * p.cacheRead + outputTokens * p.output;
  return { low: (base + uncached * p.input) / 1e6, high: (base + uncached * p.cacheWrite) / 1e6 };
}

// ---- subscriptions only: no run may reach a pay-per-use API ----
// The environment every arm's tools get: without API keys, base URLs or cloud-provider switches, the same rule as
// 0rqestra's own adapters (providers/process.ts providerEnv). A tool then signs in only with its subscription login.
const PAID_ENV = [/^ANTHROPIC_/, /^CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)$/, /^OPENAI_/, /^CODEX_API_KEY$/, /^AZURE_OPENAI_/, /^AWS_/, /^GOOGLE_APPLICATION_CREDENTIALS$/, /^GEMINI_API_KEY$/];
export function subscriptionEnv(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([k, v]) => v !== undefined && !PAID_ENV.some((p) => p.test(k))));
}

// Checks before any run: Claude Code signed in with a claude.ai subscription and Codex with ChatGPT. Returns the
// problems (empty when both are fine). tools: which tools the chosen arms use.
export function subscriptionProblems({ claudeStatus, codexStatus, tools }) {
  const out = [];
  if (tools.includes("claude")) {
    let s = null;
    try { s = JSON.parse(claudeStatus ?? ""); } catch { /* not JSON */ }
    if (!s?.loggedIn) out.push("Claude Code is not signed in.");
    else if (s.authMethod !== "claude.ai" || !s.subscriptionType) out.push(`Claude Code is signed in with ${s.authMethod ?? "an unknown method"}, not a claude.ai subscription.`);
  }
  if (tools.includes("codex") && !/logged in using chatgpt/i.test(codexStatus ?? "")) out.push("Codex is not signed in with ChatGPT (it may be using an API key).");
  return out;
}

// ---- setup facts for the report ----
export function cmdOut(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32", timeout: 30_000, ...opts });
  return (r.stdout || "").trim() || null;
}
export function setupInfo() {
  return {
    date: new Date().toISOString(),
    machine: { platform: `${os.type()} ${os.release()}`, arch: os.arch(), cpu: os.cpus()[0]?.model ?? "?", cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30) },
    node: process.version,
    claudeCode: cmdOut("claude", ["--version"]),
    codex: cmdOut("codex", ["--version"]),
    orqestraCommit: cmdOut("git", ["rev-parse", "HEAD"], { cwd: REPO_DIR }),
    orqestraDirty: Boolean(cmdOut("git", ["status", "--porcelain", "--", "apps/desktop/src"], { cwd: REPO_DIR })),
  };
}

// Never keep secrets in logs: anything that looks like a key or token is masked before a line is written.
const SECRET = /(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|(?:api[_-]?key|token|authorization)["']?\s*[:=]\s*["']?[A-Za-z0-9._-]{16,})/gi;
export const redact = (s) => String(s).replace(SECRET, "[redacted]");

export function copyDir(src, dst, skip = new Set(["node_modules"])) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d, skip);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

/**
 * A subscription usage limit in a 0rqestra team event, or null. Only the engine's "usage_limit" reason counts:
 * its "limit" reason is the run's own cap of agent requests (or cost budget), which is a failed run, not a limit to wait out.
 */
export function usageLimitIn(e) {
  const reason = e?.kind === "team" && e.event?.type === "task" ? e.event.reason : null;
  if (reason?.kind === "usage_limit") return { tool: reason.provider ?? e.event.tool ?? null, window: null, resetsAt: reason.resetsAt ?? null };
  if (e?.kind === "error" && typeof e.message === "string" && !/agent requests|cost budget/i.test(e.message)
    && /usage limit|hit your limit/i.test(e.message)) return { tool: null, window: null, resetsAt: null };
  return null;
}
