#!/usr/bin/env node
// Before vs after, per arm, from two results folders (each with results.json): writes COMPARED.md in the second.
//   node benchmarks/orqestra-vs-claude-code/compare.mjs results/<before> results/<after>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH_DIR, median } from "./lib/common.mjs";
import { ARM_NAMES } from "./report.mjs";

const sum = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0);
const costOf = (r) => (typeof r.costReportedUsd === "number" ? r.costReportedUsd : r.costEstimatedUsd ? (r.costEstimatedUsd.low + r.costEstimatedUsd.high) / 2 : null);

// One run's totals across its providers. Input is counted the ledger's way (fresh + cache writes + cache reads).
export function runTotals(r) {
  const ps = Object.values(r.byProvider ?? {});
  const input = sum(ps.map((p) => (p.cacheWriteTokens !== undefined ? (p.inputTokens ?? 0) + (p.cacheWriteTokens ?? 0) + (p.cachedInputTokens ?? 0) : p.inputTokens ?? 0)));
  const cached = sum(ps.map((p) => p.cachedInputTokens ?? 0));
  return {
    wallMs: r.wallMs ?? null, firstFileMs: r.firstFileMs ?? null,
    passRate: r.grader?.total ? (100 * r.grader.passed) / r.grader.total : 0,
    input, cached, cachedShare: input ? (100 * cached) / input : null, output: sum(ps.map((p) => p.outputTokens ?? 0)),
    cost: costOf(r), reviews: r.reviews?.total ?? null, rejected: r.reviews?.rejected ?? null,
    claudePartial: Boolean(r.byProvider?.codex),
    // Requests: the engine's agent requests; for Claude Code its turns.
    requests: sum(ps.map((p) => p.calls ?? 0)) || r.turns || null,
    allPassed: Boolean(r.grader?.total) && r.grader.passed === r.grader.total,
    notCompleted: r.status !== "completed",
    typecheckClean: r.checks?.typecheck?.defined ? r.checks.typecheck.ok === true : null,
    mode: r.mode ?? null,
  };
}

export function armSummary(runs) {
  const t = runs.map(runTotals).map((x) => ({ ...x, cachedPerRequest: x.requests ? x.cached / x.requests : null }));
  const m = (k) => median(t.map((x) => x[k]));
  const count = (k) => t.filter((x) => x[k] === true).length;
  const modes = t.map((x) => x.mode).filter(Boolean);
  const modeText = modes.length ? [...new Set(modes)].map((m) => `${m} ${modes.filter((x) => x === m).length} of ${t.length}`).join(", ") : null;
  return { modeText, runs: runs.length, allPassed: count("allPassed"), notCompleted: count("notCompleted"), typecheckClean: count("typecheckClean"),
    meanPassRate: t.length ? sum(t.map((x) => x.passRate)) / t.length : null,
    cachedPerRequest: m("cachedPerRequest"), requests: m("requests"), wallMs: m("wallMs"), firstFileMs: m("firstFileMs"), passRate: m("passRate"), input: m("input"), cached: m("cached"), cachedShare: m("cachedShare"), output: m("output"), cost: m("cost"), reviews: m("reviews"), rejected: m("rejected"), codexUnpriced: t.some((x) => x.claudePartial) };
}

const fmt = {
  min: (ms) => (ms == null ? "–" : `${(ms / 60_000).toFixed(1)} min`),
  pct1: (x) => (x == null ? "–" : `${x.toFixed(1)}%`),
  pct: (x) => (x == null ? "–" : `${Math.round(x)}%`),
  num: (x) => (x == null ? "–" : Math.round(x).toLocaleString("en-US")),
  usd: (x) => (x == null ? "–" : `$${x.toFixed(2)}`),
};
const change = (a, b, better = "lower") => {
  if (a == null || b == null || a === 0) return "";
  const d = ((b - a) / a) * 100;
  if (Math.abs(d) < 1) return " (same)";
  const good = better === "lower" ? d < 0 : d > 0;
  return ` (${d > 0 ? "+" : ""}${Math.round(d)}%${good ? ", better" : ", worse"})`;
};

export function comparedMarkdown(before, after, beforeLabel = "results of the first benchmark") {
  const arms = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const L = ["# Before vs after the engine changes", "", `Median per run unless the row says otherwise, before (${beforeLabel}) and after (this folder). Same spec, grader, machine, caps and arm order.`, ""];
  const rows = [
    ["Wall time", "wallMs", fmt.min, "lower"], ["Time to first file", "firstFileMs", fmt.min, "lower"], ["Hidden tests passed (median)", "passRate", fmt.pct, "higher"], ["Hidden tests passed (mean)", "meanPassRate", fmt.pct1, "higher"],
    ["Runs that passed every hidden test", "allPassed", null, "higher"], ["Runs that failed, got stuck or hit a cap", "notCompleted", null, "lower"], ["Runs with a clean typecheck", "typecheckClean", null, "higher"],
    ["Input tokens (all)", "input", fmt.num, "lower"], ["Cached input tokens", "cached", fmt.num, "higher"], ["Share of input from cache", "cachedShare", fmt.pct, "higher"], ["Requests per run", "requests", fmt.num, "same"], ["Cached tokens per request", "cachedPerRequest", fmt.num, "higher"],
    ["Output tokens", "output", fmt.num, "lower"], ["Cost per run", "cost", fmt.usd, "lower"], ["Reviews", "reviews", fmt.num, "lower"], ["Rejections", "rejected", fmt.num, "same"],
  ];
  for (const a of arms) {
    const b = before[a], n = after[a];
    L.push(`## ${ARM_NAMES[a] ?? a}`, "", "| | Before | After |", "|---|---|---|");
    for (const [label, key, f0, better] of rows) {
      if (a === "A" && (key === "reviews" || key === "rejected")) continue;
      const f = f0;
      if (!f0) { L.push(`| ${label} | ${b ? `${b[key]} of ${b.runs}` : "–"} | ${n ? `${n[key]} of ${n.runs}` : "–"} |`); continue; }
      L.push(`| ${label} | ${b ? f(b[key]) : "–"} | ${n ? f(n[key]) : "–"}${b && n && better !== "same" ? change(b[key], n[key], better) : ""} |`);
    }
    if (a !== "A" && (b?.modeText || n?.modeText)) L.splice(L.length, 0, `| Mode picked (solo/team) | ${b?.modeText ?? "team (before step 4)"} | ${n?.modeText ?? "–"} |`);
    if ((b?.codexUnpriced || n?.codexUnpriced)) L.push("", "Cost covers Claude only: Codex tokens are counted above but not priced.");
    L.push("");
  }
  L.push("Arm A (Claude Code) did not change: its numbers move only with run-to-run spread and the provider's speed on the day.", "",
    "For Claude Code, requests are its turns (one turn can hold several model calls), so its cached tokens per request are not directly comparable with 0rqestra's.", "");
  return L.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Optional: the output file name (default COMPARED.md) and how to name the "before" folder in the text.
  const [beforeDir, afterDir] = process.argv.slice(2, 4).map((d) => path.resolve(BENCH_DIR, d));
  const outName = process.argv[4] ?? "COMPARED.md";
  const beforeLabel = process.argv[5] ?? undefined;
  const load = (d) => JSON.parse(fs.readFileSync(path.join(d, "results.json"), "utf8")).runs;
  const group = (runs) => Object.fromEntries([...new Set(runs.map((r) => r.arm))].map((a) => [a, armSummary(runs.filter((r) => r.arm === a))]));
  const out = path.join(afterDir, outName);
  fs.writeFileSync(out, comparedMarkdown(group(load(beforeDir)), group(load(afterDir)), beforeLabel));
  console.log(out);
}
