# Benchmark: 0rqestra vs Claude Code

The same build task for three arms, with the same spec text, stack, machine and caps:

| Arm | What runs |
|---|---|
| A | One Claude Code agent, headless (`claude -p`), Claude Opus 5.5. |
| B | 0rqestra's engine with every connected tool (Claude + Codex): Planner, parallel builders, review by another tool, test check, re-plan. |
| C | The same as B with only Claude connected: separates "the engine helps" from "several LLMs help". |

Each run starts in a fresh temp folder that holds only `SPEC.md`. After it ends, the hidden grader (`grader/`) is copied
in and run, then the project's own typecheck, lint and tests, and a line count. Every transcript, event log and built app
is kept in `results/<date>/<arm>-<n>/`.

## Run it

```
node benchmarks/orqestra-vs-claude-code/run-all.mjs --spec padel --runs 3
```

This uses your real subscriptions. Options: `--arms A,B,C`, `--runs N`, `--time-cap-min 45`, `--token-cap 10000000`
(uncached input + output per run), `--cost-cap-usd 40` (arm A, Claude Code's own `--max-budget-usd`),
`--b-tools claude,codex`, `--skip-build`, `--out results/<name>`, `--no-local-checks`. `--spec library` runs the second
task, `--spec both` (or `padel,library`) runs both, each into its own folder, with a side-by-side `REPORT.md` on top.
0rqestra's local checks (its agents run the project's install with scripts off, type check and tests on this computer
when Docker is not available; the app's per-project switch) are on unless `--no-local-checks`; the report says which.
Test the harness with the tiny spec first:

```
node benchmarks/orqestra-vs-claude-code/run-all.mjs --spec hello --runs 1
```

Subscriptions only: the runner refuses to start unless Claude Code is signed in with claude.ai and Codex with
ChatGPT, and no API key reaches a tool. When a usage limit is reached, the run in progress is set aside (not counted,
kept in `_limited/`) and the benchmark stops; continue after the reset with
`node benchmarks/orqestra-vs-claude-code/run-all.mjs --resume results/<date>` (same settings, finished runs skipped).

Rebuild a report from a results folder: `node benchmarks/orqestra-vs-claude-code/report.mjs results/<date>`.

Needs: Node 24, Claude Code and Codex signed in with subscriptions, Chrome or Edge (the grader's browser test; set
`BENCH_BROWSER` to its path if it is elsewhere). The desktop app is built before the first timed run (`npm run build -w
@0rqestra/desktop`); that is setup and not counted.

## Files

- `task/SPEC.md` — the padel booking app (a small, connected job). `task-library/SPEC.md` — a library with four parts that
  share only a written API contract (API, admin page, overdue reminder job, CSV import): a job where parallel work should
  pay off. `task-hello/SPEC.md` — a tiny spec for testing the harness only.
- `reference/library/` — a reference implementation of the library spec, used only to check the grader (16 of 16, three
  runs in a row; a deliberately broken copy fails the two tests it should). Never given to an arm.
- `grader/` — hidden acceptance tests: API behaviour, persistence, validation, ten bookings of one slot at once, and a
  headless-browser booking and cancel (Chrome/Edge over the DevTools protocol, no npm packages). Prints JSON per test.
- `run-claude-code.mjs` — arm A. `run-orqestra.mjs` + `orqestra-bench.mjs` — arms B and C, driving
  `apps/desktop/src/main/team/bench.ts` (the app's own TeamService, team builder, run card and automatic recovery).
- `run-all.mjs` — the runner. `report.mjs` — `REPORT.md`, `results.json` and `chart.html`.

## Fairness rules

- Same spec text and the same task prompt (`taskPrompt` in `lib/common.mjs`) for every arm; no arm gets hints.
- The grader is never in an arm's folder while it runs. Never tune the spec, the grader or 0rqestra's prompts on results
  of real runs; use the hello spec to test the harness.
- Setup (building the desktop app, the grader's `npm install` for an app that did not install its packages) is not
  timed. An arm's own `npm install` is.
- No person answers during a run. Arm A runs with `--permission-prompts none` (anything that would ask is denied and
  logged); 0rqestra's questions and decision points are counted, and a run that needs a person ends as "stuck".
- Known differences are listed at the end of every report.
