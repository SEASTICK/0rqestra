// Collects the CHECK lines of a run into one table and fails when a check failed or never ran.
//   node report.mjs <E2E_DIR> [phase...]
// Writes Markdown to $GITHUB_STEP_SUMMARY when set, otherwise to stdout.
import fs from "node:fs";
import path from "node:path";

const [dir, ...phasesArg] = process.argv.slice(2);
const phases = phasesArg.length ? phasesArg : ["separation", "seed", "pair", "scenario"];

// Every check a complete run reports; one that is missing counts as failed ("did not run").
const EXPECTED = {
  separation: [
    "separation: the own Live Sync server accepts the session",
    "separation: the other backend refuses the session",
    "separation: the other Live Sync server refuses the session",
  ],
  launch: ["a: the window opens", "a: the system keyring is available", "b: the window opens", "b: the system keyring is available"],
  seed: ["a: signed in (session stored with the system keyring)", "a: has a username", "b: signed in (session stored with the system keyring)", "b: has a username"],
  pair: ["A and B are friends", "A creates a shared project with a Cloud workspace", "B accepts the invitation and gets the project with its files", "B is a member of the project, seen by A"],
  scenario: [
    "A: Live Sync connected", "B: Live Sync connected",
    "A: the project's files are linked after a restart", "B: the project's files are linked after a restart",
    "A sees B's team chat message", "B sees A's team chat message",
    "B sees the checklist item A added", "A sees that B started the checklist item",
    "B gets A's file", "A gets B's file",
    "A gets B's file written at the same time", "B gets A's file written at the same time",
    "Same file at the same time: A's version is kept", "Same file at the same time: B's version is kept",
    "B shows that Live Sync is reconnecting during the cut", "A sees B offline during the network cut",
    "B is connected again after the cut", "A sees B online again after the cut",
    "B gets the team chat message it missed, once", "B gets the file A wrote during the cut",
  ],
};

const rows = [];
let failed = 0;
for (const phase of phases) {
  const logs = fs.readdirSync(path.join(dir, "out")).filter((f) => f.startsWith(`${phase}-`) && f.endsWith(".log"));
  const seen = new Map();
  const errors = [];
  for (const f of logs) {
    for (const line of fs.readFileSync(path.join(dir, "out", f), "utf8").split("\n")) {
      const m = line.match(/^\[[a-z]+\] CHECK (PASS|FAIL) (.+?) :: (.*)$/);
      if (m) seen.set(m[2], { ok: m[1] === "PASS", value: m[3] });
      else if (/^\[[a-z]+\] (STEP ERROR|HARD TIMEOUT)/.test(line)) errors.push(line.slice(0, 300));
    }
  }
  const names = [...new Set([...(EXPECTED[phase] ?? []), ...seen.keys()])];
  for (const name of names) {
    const r = seen.get(name);
    const ok = Boolean(r?.ok);
    if (!ok) failed++;
    rows.push(`| ${phase} | ${name} | ${r ? (ok ? "Pass" : "Fail") : "Fail (did not run)"} | ${r && !ok ? "`" + r.value.replace(/[|`]/g, " ").slice(0, 160) + "`" : ""} |`);
  }
  for (const e of errors) rows.push(`| ${phase} | step stopped | Fail | \`${e.replace(/[|`]/g, " ")}\` |`);
  failed += errors.length;
}

const md = [`## Two-user test: ${failed ? `${failed} failed` : "all passed"}`, "", "| Phase | Check | Result | Detail |", "|---|---|---|---|", ...rows, ""].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
console.log(md);
process.exit(failed ? 1 : 0);
