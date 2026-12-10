#!/usr/bin/env node
// Arm A: one Claude Code agent, headless (`claude -p`), in a fresh folder that holds only SPEC.md.
// Flags checked against `claude --help` (Claude Code 2.1.327) and the permissions docs:
//   -p with the prompt on stdin, --output-format stream-json (needs --verbose with -p), --model,
//   --permission-mode acceptEdits (file edits inside the working folder are accepted; anything else would prompt),
//   --allowedTools Bash PowerShell (commands run without a prompt; the working folder is their cwd),
//   --permission-prompts none (anything that would still prompt is denied, so a run never waits for a person),
//   --safe-mode (no CLAUDE.md, skills, plugins, hooks or MCP from this computer: the same clean slate 0rqestra's agents get),
//   --strict-mcp-config, --no-session-persistence, --max-budget-usd (the cost cap).
// Subagents stay as Claude Code ships them (no --agents, no extra tools).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateCost, redact, runCapped, subscriptionEnv, taskPrompt, watchFirstFile } from "./lib/common.mjs";

export function claudeArgs({ model, costCapUsd }) {
  return [
    "-p",
    "--model", model,
    "--output-format", "stream-json", "--verbose",
    "--permission-mode", "acceptEdits",
    "--allowedTools", "Bash", "PowerShell",
    "--permission-prompts", "none",
    "--safe-mode", "--strict-mcp-config", "--no-session-persistence",
    ...(costCapUsd ? ["--max-budget-usd", String(costCapUsd)] : []),
  ];
}

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

// Reads Claude Code's stream-json lines. tokens: the running total over distinct assistant messages, without cache
// reads (the token cap counts uncached input and output for every arm).
export function parseClaudeStream(lines) {
  const s = { model: null, version: null, turns: null, costUsd: null, isError: null, subtype: null, usage: null, modelUsage: null, toolUses: {}, questions: 0, subagents: 0, permissionDenials: [], firstWriteMs: null, resultText: null, tokens: 0, sawResult: false, limit: null };
  const seen = new Map();
  for (const { line, ms } of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "system" && e.subtype === "init") { s.model = e.model ?? s.model; s.version = e.claude_code_version ?? s.version; }
    if (e.type === "assistant" && e.message) {
      const u = e.message.usage;
      if (u && e.message.id) seen.set(e.message.id, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0));
      for (const b of e.message.content ?? []) {
        if (b.type !== "tool_use") continue;
        s.toolUses[b.name] = (s.toolUses[b.name] ?? 0) + 1;
        if (WRITE_TOOLS.has(b.name) && s.firstWriteMs === null) s.firstWriteMs = ms ?? null;
        if (b.name === "AskUserQuestion") s.questions += 1;
        if (b.name === "Task" || b.name === "Agent") s.subagents += 1;
      }
    }
    // A subscription window that is used up (Claude Code's rate_limit_event), with when it resets.
    if (e.type === "rate_limit_event" && e.rate_limit_info) {
      const i = e.rate_limit_info;
      const windows = Object.entries(i.unifiedWindows ?? {}).filter(([, w]) => w?.status === "rejected");
      if (i.status === "rejected" || windows.length) s.limit = { tool: "claude", window: windows[0]?.[0] ?? i.rateLimitType ?? null, resetsAt: windows[0]?.[1]?.resetsAt ?? i.resetsAt ?? null };
    }
    if (e.type === "result") {
      s.sawResult = true;
      if (e.is_error === true && typeof e.result === "string" && /usage limit|limit reached|hit your limit|rate limit/i.test(e.result)) s.limit ??= { tool: "claude", window: null, resetsAt: null };
      s.turns = e.num_turns ?? null;
      s.costUsd = typeof e.total_cost_usd === "number" ? e.total_cost_usd : null;
      s.isError = e.is_error === true;
      s.subtype = e.subtype ?? null;
      s.usage = e.usage ?? null;
      s.modelUsage = e.modelUsage ?? null;
      s.permissionDenials = Array.isArray(e.permission_denials) ? e.permission_denials.map((d) => ({ tool: d.tool_name ?? d.tool ?? "?", input: redact(JSON.stringify(d.tool_input ?? {})).slice(0, 300) })) : [];
      s.resultText = typeof e.result === "string" ? e.result.slice(-1500) : null;
    }
  }
  s.tokens = [...seen.values()].reduce((a, b) => a + b, 0);
  return s;
}

export function summarizeTokens(usage) {
  if (!usage) return null;
  return { inputTokens: usage.input_tokens ?? 0, cacheWriteTokens: usage.cache_creation_input_tokens ?? 0, cachedInputTokens: usage.cache_read_input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0 };
}

// Runs arm A in appDir (which already holds SPEC.md). Logs go to logDir. Returns the run's numbers.
export async function runClaudeCode({ appDir, logDir, specText, model = "claude-opus-5-5", timeCapMs, tokenCap, costCapUsd }) {
  fs.mkdirSync(logDir, { recursive: true });
  const transcript = fs.createWriteStream(path.join(logDir, "transcript.jsonl"));
  const stderr = fs.createWriteStream(path.join(logDir, "stderr.log"));
  const lines = [];
  let tokens = 0;
  const seen = new Map();
  const watch = watchFirstFile(appDir);
  const run = await runCapped("claude", claudeArgs({ model, costCapUsd }), {
    cwd: appDir, env: subscriptionEnv(), timeCapMs, input: taskPrompt(specText),
    onStderr: (t) => stderr.write(redact(t)),
    onLine: (line, ms) => {
      transcript.write(`${JSON.stringify({ ms, line: redact(line) })}\n`);
      lines.push({ line, ms });
      try {
        const e = JSON.parse(line);
        const u = e.type === "assistant" ? e.message?.usage : null;
        if (u && e.message.id) {
          seen.set(e.message.id, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0));
          tokens = [...seen.values()].reduce((a, b) => a + b, 0);
        }
        // Stop at once when a subscription window is used up; the run is not counted and is done again after the reset.
        if (e.type === "rate_limit_event" && (e.rate_limit_info?.status === "rejected" || Object.values(e.rate_limit_info?.unifiedWindows ?? {}).some((w) => w?.status === "rejected"))) return "limit";
      } catch { /* not JSON */ }
      return tokenCap && tokens > tokenCap ? "tokens" : null;
    },
  });
  const firstFileMs = watch.stop();
  await new Promise((r) => transcript.end(r));
  await new Promise((r) => stderr.end(r));
  const s = parseClaudeStream(lines);
  const usage = summarizeTokens(s.usage);
  const budgetHit = s.subtype === "error_max_budget_usd";
  const capped = run.cappedBy === "limit" ? null : run.cappedBy ?? (budgetHit ? "cost" : null);
  const status = s.limit || run.cappedBy === "limit" ? "limit" : capped ? "capped" : !s.sawResult ? "crashed" : s.isError ? "failed" : "completed";
  return {
    arm: "A", status, cappedBy: capped, limit: s.limit ?? (run.cappedBy === "limit" ? { tool: "claude", window: null, resetsAt: null } : null), exitCode: run.code, wallMs: run.ms, firstFileMs, firstWriteToolMs: s.firstWriteMs,
    model: s.model ?? model, claudeCodeVersion: s.version, turns: s.turns, toolUses: s.toolUses, subagents: s.subagents,
    usage, tokensTotal: s.tokens, costReportedUsd: s.costUsd, costEstimatedUsd: usage ? estimateCost(s.model ?? model, usage) : null,
    byProvider: usage ? { claude: { calls: s.turns, ...usage, costReportedUsd: s.costUsd } } : {},
    interventions: { questions: s.questions, permissionDenials: s.permissionDenials },
    stuck: s.questions > 0 && status !== "completed",
    resultText: s.resultText ? redact(s.resultText) : null,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const get = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const appDir = path.resolve(get("app", "."));
  const r = await runClaudeCode({ appDir, logDir: path.resolve(get("logs", path.join(appDir, "..", "logs"))), specText: fs.readFileSync(path.join(appDir, "SPEC.md"), "utf8"), model: get("model", "claude-opus-5-5"), timeCapMs: Number(get("time-cap-min", 45)) * 60_000, tokenCap: Number(get("token-cap", 0)) || null, costCapUsd: Number(get("cost-cap-usd", 0)) || null });
  console.log(JSON.stringify(r, null, 2));
}
