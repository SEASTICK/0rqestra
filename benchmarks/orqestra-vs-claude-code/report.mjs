#!/usr/bin/env node
// Builds REPORT.md, results.json and chart.html from a results folder (setup.json and <arm>-<n>/run.json).
//   node benchmarks/orqestra-vs-claude-code/report.mjs results/<date>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stat } from "./lib/common.mjs";

export const ARM_NAMES = { A: "Claude Code (one agent)", B: "0rqestra, several LLMs", C: "0rqestra, Claude only" };

// A run counts as a success only when the arm finished on its own: a cap, a crash, a stuck run or a failed team run is
// a failure, and is still reported with what it built.
export const succeeded = (r) => r.status === "completed";
const passRate = (r) => (r.grader?.total ? (100 * r.grader.passed) / r.grader.total : 0);
const costOf = (r) => (typeof r.costReportedUsd === "number" ? r.costReportedUsd : r.costEstimatedUsd ? (r.costEstimatedUsd.low + r.costEstimatedUsd.high) / 2 : null);

export function aggregate(runs) {
  const arms = {};
  for (const arm of [...new Set(runs.map((r) => r.arm))].sort()) {
    const rs = runs.filter((r) => r.arm === arm);
    const tests = {};
    for (const r of rs) for (const t of r.grader?.tests ?? []) { tests[t.id] ??= { title: t.title, passed: 0, runs: 0 }; tests[t.id].runs += 1; if (t.pass) tests[t.id].passed += 1; }
    const providers = {};
    for (const r of rs) for (const [tool, p] of Object.entries(r.byProvider ?? {})) {
      providers[tool] ??= { input: [], cached: [], output: [], calls: [], costLow: [], costHigh: [], costReported: [] };
      const q = providers[tool];
      // Claude Code reports fresh input, cache writes and cache reads apart; 0rqestra's ledger folds all three into input.
      // The table counts input the ledger's way for every arm.
      const folded = p.cacheWriteTokens !== undefined ? (p.inputTokens ?? 0) + (p.cacheWriteTokens ?? 0) + (p.cachedInputTokens ?? 0) : (p.inputTokens ?? 0);
      q.input.push(folded); q.cached.push(p.cachedInputTokens ?? 0); q.output.push(p.outputTokens ?? 0); q.calls.push(p.calls ?? 0);
      if (p.costEstimatedUsd) { q.costLow.push(p.costEstimatedUsd.low); q.costHigh.push(p.costEstimatedUsd.high); }
      if (typeof p.costReportedUsd === "number") q.costReported.push(p.costReportedUsd);
    }
    const count = (f) => rs.filter(f).length;
    arms[arm] = {
      name: ARM_NAMES[arm] ?? arm, runs: rs.length,
      wallMs: stat(rs.map((r) => r.wallMs)), firstFileMs: stat(rs.map((r) => r.firstFileMs)),
      passRate: stat(rs.map(passRate)), testsPassed: stat(rs.map((r) => r.grader?.passed ?? 0)), testsTotal: rs[0]?.grader?.total ?? 0, tests,
      appStarts: count((r) => r.grader?.started), typecheckClean: count((r) => r.checks?.typecheck?.ok === true), lint: { defined: count((r) => r.checks?.lint?.defined), clean: count((r) => r.checks?.lint?.ok === true) },
      ownTestsPass: count((r) => r.checks?.ownTests?.ok === true), loc: stat(rs.map((r) => r.checks?.loc?.lines)),
      cost: stat(rs.map(costOf)), costKind: rs.some((r) => typeof r.costReportedUsd === "number") ? "reported by Claude Code" : "estimated from tokens (API list prices)",
      tokensUncached: stat(rs.map((r) => r.tokensTotal)), providers: Object.fromEntries(Object.entries(providers).map(([k, q]) => [k, { calls: stat(q.calls), input: stat(q.input), cached: stat(q.cached), output: stat(q.output), costLow: stat(q.costLow), costHigh: stat(q.costHigh), costReported: stat(q.costReported) }])),
      retries: stat(rs.map((r) => r.retries ?? 0)), replans: stat(rs.map((r) => r.replans ?? 0)), turns: stat(rs.map((r) => r.turns)),
      reviews: { total: rs.reduce((n, r) => n + (r.reviews?.total ?? 0), 0), rejected: rs.reduce((n, r) => n + (r.reviews?.rejected ?? 0), 0), problems: rs.flatMap((r) => r.reviews?.problems ?? []).slice(0, 12) },
      parallelSavedMs: stat(rs.map((r) => r.timeline?.savedMs)), parallelMs: stat(rs.map((r) => r.timeline?.parallelMs)), idleMs: stat(rs.map((r) => r.timeline?.idleMs)), peakAgents: stat(rs.map((r) => r.timeline?.peak)),
      failed: count((r) => !succeeded(r)), capped: count((r) => r.status === "capped"), stuck: count((r) => r.stuck || r.status === "stuck"),
      interventions: rs.reduce((n, r) => n + (r.interventions?.questions ?? 0), 0),
      permissionDenials: rs.reduce((n, r) => n + (r.interventions?.permissionDenials?.length ?? 0), 0),
    };
  }
  return arms;
}

const min = (ms) => (ms === null || ms === undefined ? "–" : `${(ms / 60_000).toFixed(1)} min`);
const usd = (x) => (x === null || x === undefined ? "–" : `$${x.toFixed(2)}`);
const num = (x) => (x === null || x === undefined ? "–" : Math.round(x).toLocaleString("en-US"));
const pct = (x) => (x === null || x === undefined ? "–" : `${Math.round(x)}%`);
const ms = (s, f) => (s?.median === null || s?.median === undefined ? "–" : s.spread.n > 1 ? `${f(s.median)} (${f(s.spread.min)}–${f(s.spread.max)})` : f(s.median));

export function summaryLines(arms) {
  const ids = Object.keys(arms);
  if (!ids.length) return ["No runs yet."];
  const by = (key, best) => ids.filter((a) => arms[a][key].median !== null).sort((x, y) => best * (arms[x][key].median - arms[y][key].median));
  const fastest = by("wallMs", 1), correct = by("passRate", -1);
  const lines = [];
  if (fastest.length) lines.push(`**Fastest:** ${arms[fastest[0]].name}, median ${min(arms[fastest[0]].wallMs.median)}${fastest.slice(1).map((a) => `; ${arms[a].name} ${min(arms[a].wallMs.median)}`).join("")}.`);
  if (correct.length) {
    const top = arms[correct[0]].passRate.median;
    const tied = correct.filter((a) => arms[a].passRate.median === top);
    lines.push(`**Most correct app (hidden tests):** ${tied.map((a) => arms[a].name).join(" and ")}${tied.length > 1 ? " (tied)" : ""}, median ${pct(top)} passed${correct.filter((a) => !tied.includes(a)).map((a) => `; ${arms[a].name} ${pct(arms[a].passRate.median)}`).join("")}.`);
  }
  lines.push(`**Cost per run (median):** ${ids.map((a) => `${arms[a].name} ${usd(arms[a].cost.median)}${arms[a].costKind.startsWith("estimated") ? " (estimate" + (arms[a].providers.codex ? ", Codex tokens not priced" : "") + ")" : ""}`).join("; ")}.`);
  const fails = ids.filter((a) => arms[a].failed);
  lines.push(fails.length ? `**Failed, capped or stuck runs:** ${fails.map((a) => `${arms[a].name} ${arms[a].failed} of ${arms[a].runs}`).join("; ")}.` : "**Failed, capped or stuck runs:** none.");
  return lines;
}

export function whyLines(arms) {
  const out = [];
  for (const a of ["B", "C"]) {
    const s = arms[a];
    if (!s) continue;
    out.push(`- **${s.name}:** agents worked side by side for a median ${min(s.parallelMs.median)} (up to ${num(s.peakAgents.spread?.max)} requests at once); running the same requests one after another would have taken ${min(s.parallelSavedMs.median)} longer. ${min(s.idleMs.median)} of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: ${s.reviews.total} reviews, ${s.reviews.rejected} rejected${s.reviews.problems.length ? ` (for example: ${s.reviews.problems.slice(0, 3).map((p) => `"${p.slice(0, 90)}"`).join(", ")})` : ""}. Re-plans: median ${num(s.replans.median)}, retries ${num(s.retries.median)}.`);
  }
  if (arms.A) out.push(`- **${arms.A.name}:** one agent, median ${num(arms.A.turns.median)} turns. It can run commands (npm install, its own tests, the server), which 0rqestra's team agents cannot: they only write files.`);
  if (arms.B && arms.C) out.push(`- **Several LLMs vs Claude only (B vs C):** ${arms.B.wallMs.median !== null && arms.C.wallMs.median !== null ? `B ${min(arms.B.wallMs.median)} vs C ${min(arms.C.wallMs.median)}, hidden tests ${pct(arms.B.passRate.median)} vs ${pct(arms.C.passRate.median)}.` : "not enough runs."} The difference between B and C is what the second provider adds; the difference between C and A is what the engine adds with the same model.`);
  return out;
}

export function chartHtml(arms) {
  const ids = Object.keys(arms);
  const W = 640, row = 46, H = 70 + ids.length * row;
  const maxMs = Math.max(1, ...ids.map((a) => arms[a].wallMs.spread?.max ?? 0));
  const bar = (a, i, x0, width, value, lo, hi, label, color) => {
    const y = 40 + i * row;
    return `<text x="${x0 - 8}" y="${y + 17}" text-anchor="end" font-size="12">${arms[a].name}</text>`
      + `<rect x="${x0}" y="${y + 4}" width="${Math.max(1, value * width)}" height="20" fill="${color}" rx="3"/>`
      + (hi > lo ? `<line x1="${x0 + lo * width}" x2="${x0 + hi * width}" y1="${y + 14}" y2="${y + 14}" stroke="#333" stroke-width="1.5"/>` : "")
      + `<text x="${x0 + Math.max(value, hi) * width + 6}" y="${y + 18}" font-size="12">${label}</text>`;
  };
  const time = ids.map((a, i) => { const s = arms[a].wallMs; return bar(a, i, 190, 330, (s.median ?? 0) / maxMs, (s.spread?.min ?? 0) / maxMs, (s.spread?.max ?? 0) / maxMs, min(s.median), "#5b8def"); }).join("");
  const pass = ids.map((a, i) => { const s = arms[a].passRate; return bar(a, i, 190, 330, (s.median ?? 0) / 100, (s.spread?.min ?? 0) / 100, (s.spread?.max ?? 0) / 100, pct(s.median), "#3fae6b"); }).join("");
  const svg = (title, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="system-ui, sans-serif"><text x="10" y="22" font-size="15" font-weight="600">${title}</text>${body}</svg>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>0rqestra vs Claude Code</title></head><body style="font-family:system-ui,sans-serif;max-width:700px;margin:24px auto">
<h1 style="font-size:20px">0rqestra vs Claude Code</h1><p>Median per arm; the line shows the lowest and highest run.</p>
${svg("Wall time (lower is better)", time)}
${svg("Hidden tests passed (higher is better)", pass)}
</body></html>`;
}

export function reportMarkdown(setup, arms, runs) {
  const ids = Object.keys(arms);
  const L = [];
  L.push(`# 0rqestra vs Claude Code — ${setup.spec === "padel" ? "padel booking app" : `${setup.spec} spec`}`, "");
  L.push(`${setup.runs} run(s) per arm, ${setup.date.slice(0, 10)}. Chart: [chart.html](chart.html). Raw numbers: [results.json](results.json); every transcript and built app is in the run folders next to this file.`, "");
  L.push("## Summary", "", ...summaryLines(arms).map((l) => `- ${l}`), "", "### Why", "", ...whyLines(arms), "");
  const regraded = runs.filter((r) => r.graderAtRun);
  if (regraded.length) {
    const why = [...new Set(regraded.map((r) => r.grader?.regraded?.why).filter(Boolean))].join("; ");
    L.push("### Grader note", "", `After the runs, the grader was fixed and every saved app was graded again with the same fixed grader (no new AI runs): ${why}. The numbers in this report use the fixed grader. Grades at run time, for comparison:`, "");
    L.push("| Run | At run time | Fixed grader |", "|---|---|---|");
    for (const r of regraded) L.push(`| ${r.arm}-${r.n} | ${r.graderAtRun.passed}/${r.graderAtRun.total} | ${r.grader.passed}/${r.grader.total} |`);
    L.push("");
  }
  const noted = runs.filter((r) => r.note);
  if (noted.length) { L.push("### Run notes", ""); for (const r of noted) L.push(`- **${r.arm}-${r.n}:** ${r.note}`); L.push(""); }
  L.push("## Results per arm", "", "Median, with the lowest–highest run in brackets.", "");
  L.push(`| | ${ids.map((a) => arms[a].name).join(" | ")} |`, `|---|${ids.map(() => "---").join("|")}|`);
  const rowOf = (label, f) => L.push(`| ${label} | ${ids.map((a) => f(arms[a])).join(" | ")} |`);
  rowOf("Runs", (s) => s.runs);
  rowOf("Wall time", (s) => ms(s.wallMs, min));
  rowOf("Time to first file", (s) => ms(s.firstFileMs, min));
  rowOf("Hidden tests passed", (s) => `${ms(s.passRate, pct)} of ${s.testsTotal}`);
  rowOf("App starts with `npm start`", (s) => `${s.appStarts}/${s.runs}`);
  rowOf("Typecheck clean", (s) => `${s.typecheckClean}/${s.runs}`);
  rowOf("Lint clean", (s) => (s.lint.defined ? `${s.lint.clean}/${s.lint.defined} (defined in ${s.lint.defined})` : "no lint script"));
  rowOf("Its own tests pass", (s) => `${s.ownTestsPass}/${s.runs}`);
  rowOf("Lines of code", (s) => ms(s.loc, num));
  rowOf("Tokens, uncached in + out", (s) => ms(s.tokensUncached, num));
  rowOf("Cost per run", (s) => `${ms(s.cost, usd)} (${s.costKind})`);
  rowOf("Turns (Claude Code)", (s) => ms(s.turns, num));
  rowOf("Retries / re-plans", (s) => `${ms(s.retries, num)} / ${ms(s.replans, num)}`);
  rowOf("Reviews (rejected)", (s) => (s.reviews.total ? `${s.reviews.total} (${s.reviews.rejected})` : "–"));
  rowOf("Time saved by parallel work", (s) => ms(s.parallelSavedMs, min));
  rowOf("Failed / capped / stuck runs", (s) => `${s.failed} / ${s.capped} / ${s.stuck}`);
  rowOf("Questions to a person", (s) => s.interventions);
  L.push("");
  L.push("### Hidden tests, runs passed per test", "", `| Test | ${ids.map((a) => arms[a].name).join(" | ")} |`, `|---|${ids.map(() => "---").join("|")}|`);
  const testIds = [...new Set(ids.flatMap((a) => Object.keys(arms[a].tests)))];
  for (const t of testIds) L.push(`| ${arms[ids.find((a) => arms[a].tests[t])].tests[t].title} | ${ids.map((a) => (arms[a].tests[t] ? `${arms[a].tests[t].passed}/${arms[a].tests[t].runs}` : "–")).join(" | ")} |`);
  L.push("", "### Tokens and cost per provider (median per run)", "", "| Arm | Provider | Calls | Input (all) | Cache reads | Output | Cost |", "|---|---|---|---|---|---|---|");
  for (const a of ids) for (const [tool, p] of Object.entries(arms[a].providers)) {
    const cost = p.costReported.median !== null ? `${usd(p.costReported.median)} reported` : p.costLow.median !== null ? `${usd(p.costLow.median)}–${usd(p.costHigh.median)} est.` : "not estimated";
    L.push(`| ${arms[a].name} | ${tool} | ${num(p.calls.median)} | ${num(p.input.median)} | ${num(p.cached.median)} | ${num(p.output.median)} | ${cost} |`);
  }
  L.push("", "### Runs", "", "| Run | Status | Wall | Hidden tests | Notes |", "|---|---|---|---|---|");
  for (const r of runs) {
    const team = r.team ? `team: ${r.team.map((t) => `${t.role} on ${t.tool}${t.model ? ` (${t.model})` : ""}`).join(", ")}` : `model ${r.model ?? "?"}`;
    L.push(`| ${r.arm}-${r.n} | ${r.status}${r.cappedBy ? ` (${r.cappedBy} cap)` : ""} | ${min(r.wallMs)} | ${r.grader?.passed ?? 0}/${r.grader?.total ?? 0} | ${team}${r.why ? `; ${String(r.why).slice(0, 120).replace(/\|/g, "/")}` : ""} |`);
  }
  L.push("", "## Setup", "");
  if (setup.localChecks) L.push("- 0rqestra's local checks were ON (turned on explicitly for this benchmark): without Docker, its builders and testers ran the project's npm install (install scripts off), type check and tests on this computer before review, and the engine's test check at the end used the same runner. Claude Code runs the same commands itself.");
  else if (setup.localChecks === false) L.push("- 0rqestra's local checks were OFF: without Docker its agents ran no commands.");
  L.push(`- Machine: ${setup.machine.platform}, ${setup.machine.cpu} (${setup.machine.cores} threads), ${setup.machine.memoryGb} GB RAM. Node ${setup.node}.`);
  L.push(`- Claude Code ${setup.claudeCode ?? "?"}; Codex ${setup.codex ?? "?"}. 0rqestra commit ${setup.orqestraCommit?.slice(0, 12) ?? "?"}${setup.orqestraDirty ? " (with uncommitted changes in apps/desktop/src)" : ""}.`);
  L.push(`- Claude model in every arm: ${setup.model} (arm A with --model; 0rqestra's Claude agents with the same model; Claude calls the engine moves to another seat run on Claude Code's default model, which is the same on this machine). Codex runs on its own default model, recorded per call in results.json.`);
  L.push(`- Arm B tools: ${setup.bTools.join(" + ")}; arm C: claude only. Caps per run: ${setup.caps.timeMin} min, ${num(setup.caps.tokens)} uncached tokens, $${setup.caps.costUsd} reported cost (arm A only; Claude Code's --max-budget-usd).`);
  if ((setup.sessions?.length ?? 1) > 1) {
    const commits = [...new Set(setup.sessions.map((x) => x.orqestraCommit?.slice(0, 12)))];
    L.push(`- Ran in ${setup.sessions.length} sessions because a subscription's usage limit was reached: ${setup.sessions.map((x) => x.startedAt?.slice(0, 16).replace("T", " ")).join(", ")}. A run stopped by a limit is not counted; it was done again from the start after the reset${setup.setAside ? ` (${setup.setAside} set aside, kept in _limited/)` : ""}.${commits.length > 1 ? ` The 0rqestra commit changed between sessions: ${commits.join(", ")}.` : ""}`);
  }
  L.push(`- Arm order alternates per round (A,B,C / B,C,A / C,A,B). Each run starts in a fresh temp folder holding only SPEC.md; the grader is copied in after the run ends.`, "");
  L.push("## Limits and known differences", "");
  L.push("- One task type and few runs: the spread above is real and a single run can swing a median.");
  L.push("- Subscription rate limits (5-hour and weekly windows) can slow or stop a run; such runs count as failed and are listed above.");
  L.push("- Costs are API-equivalent list prices for comparison, not what a subscription bills. Claude Code reports its own cost; 0rqestra's Claude cost is a range because its ledger does not separate cache writes from fresh input; Codex tokens are reported but not priced.");
  L.push("- 0rqestra's team agents only write files; they cannot run npm install, the server or tests (the engine runs the project's tests only in Docker, which this machine does not have, so the test check reports \"not run\"). Claude Code runs commands itself. The grader runs `npm install` for an app that has no node_modules; that time is not counted for any arm, while arm A's own npm install is inside its time.");
  L.push("- The bench drives the engine headless and leaves out the Manager conversation: the task text is the Planner's brief, and on a re-plan the window's re-plan message is (the window would let the Manager write that brief). The starter Planner is put back for each re-plan, because the window drops it once the team is built.");
  L.push("- The engine's automatic per-request model routing is off, so Claude runs the same model in every arm.");
  return L.join("\n") + "\n";
}

export function loadRuns(outDir) {
  return fs.readdirSync(outDir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(outDir, e.name, "run.json")))
    .map((e) => JSON.parse(fs.readFileSync(path.join(outDir, e.name, "run.json"), "utf8")))
    .sort((a, b) => a.arm.localeCompare(b.arm) || a.n - b.n);
}

// Both specs at once (run-all --spec padel,library): one table, every arm on each spec side by side.
export function sideBySideMarkdown(specs) {
  const L = ["# 0rqestra vs Claude Code — both tasks", "", "Median per arm. Each task's own REPORT.md (in its folder) has the details, the setup and the limits.", ""];
  const arms = [...new Set(specs.flatMap((s) => Object.keys(s.arms)))].sort();
  const min = (ms) => (ms == null ? "–" : `${(ms / 60_000).toFixed(1)} min`);
  const pct = (x) => (x == null ? "–" : `${Math.round(x)}%`);
  const usd = (x) => (x == null ? "–" : `$${x.toFixed(2)}`);
  L.push(`| Arm | ${specs.map((s) => `${s.spec}: time | ${s.spec}: hidden tests | ${s.spec}: cost`).join(" | ")} |`, `|---|${specs.map(() => "---|---|---").join("|")}|`);
  for (const a of arms) {
    const cells = specs.flatMap((s) => { const x = s.arms[a]; return x ? [min(x.wallMs?.median), pct(x.passRate?.median), usd(x.cost?.median)] : ["–", "–", "–"]; });
    L.push(`| ${specs.map((s) => s.arms[a]?.name).find(Boolean) ?? a} | ${cells.join(" | ")} |`);
  }
  L.push("", ...specs.map((s) => `- ${s.spec}: [${s.spec}/REPORT.md](${s.spec}/REPORT.md)`), "");
  return L.join("\n");
}

export function writeCombined(outDir, specNames) {
  const specs = specNames.filter((s) => fs.existsSync(path.join(outDir, s, "results.json"))).map((s) => ({ spec: s, arms: JSON.parse(fs.readFileSync(path.join(outDir, s, "results.json"), "utf8")).arms }));
  const file = path.join(outDir, "REPORT.md");
  fs.writeFileSync(file, sideBySideMarkdown(specs));
  return file;
}

export function writeReport(outDir) {
  const setup = JSON.parse(fs.readFileSync(path.join(outDir, "setup.json"), "utf8"));
  const aside = path.join(outDir, "_limited");
  setup.setAside = fs.existsSync(aside) ? fs.readdirSync(aside).length : 0;
  const runs = loadRuns(outDir);
  const arms = aggregate(runs);
  const reportFile = path.join(outDir, "REPORT.md");
  fs.writeFileSync(reportFile, reportMarkdown(setup, arms, runs));
  fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify({ setup, arms, runs: runs.map((r) => ({ ...r, resultText: undefined })) }, null, 2));
  fs.writeFileSync(path.join(outDir, "chart.html"), chartHtml(arms));
  return { reportFile, arms };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] ?? ".");
  console.log(writeReport(dir).reportFile);
}
