# 0rqestra vs Claude Code — hello spec

1 run(s) per arm, 2026-12-11. Chart: [chart.html](chart.html). Raw numbers: [results.json](results.json); every transcript and built app is in the run folders next to this file.

## Summary

- **Fastest:** Claude Code (one agent), median 1.0 min; 0rqestra, several LLMs 2.2 min; 0rqestra, Claude only 4.5 min.
- **Most correct app (hidden tests):** Claude Code (one agent) and 0rqestra, several LLMs (tied), median 100% passed; 0rqestra, Claude only 80%.
- **Cost per run (median):** Claude Code (one agent) $0.45; 0rqestra, several LLMs $0.44 (estimate, Codex tokens not priced); 0rqestra, Claude only $1.46 (estimate).
- **Failed, capped or stuck runs:** 0rqestra, several LLMs 1 of 1; 0rqestra, Claude only 1 of 1.

### Why

- **0rqestra, several LLMs:** agents worked side by side for a median 0.6 min (up to 3 requests at once); running the same requests one after another would have taken 0.8 min longer. 0.2 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 4 reviews, 1 rejected (for example: "test/hello.test.ts, last test: `result.body.error` is read on the union type `{ status: 20"). Re-plans: median 1, retries 3.
- **0rqestra, Claude only:** agents worked side by side for a median 0.7 min (up to 2 requests at once); running the same requests one after another would have taken 0.7 min longer. 0.4 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 5 reviews, 1 rejected (for example: "Criterion 'createApp() is exported and the existing tests' expectations still hold' is not"). Re-plans: median 2, retries 0.
- **Claude Code (one agent):** one agent, median 7 turns. It can run commands (npm install, its own tests, the server), which 0rqestra's team agents cannot: they only write files.
- **Several LLMs vs Claude only (B vs C):** B 2.2 min vs C 4.5 min, hidden tests 100% vs 80%. The difference between B and C is what the second provider adds; the difference between C and A is what the engine adds with the same model.

## Results per arm

Median, with the lowest–highest run in brackets.

| | Claude Code (one agent) | 0rqestra, several LLMs | 0rqestra, Claude only |
|---|---|---|---|
| Runs | 1 | 1 | 1 |
| Wall time | 1.0 min | 2.2 min | 4.5 min |
| Time to first file | 0.4 min | 0.7 min | 0.6 min |
| Hidden tests passed | 100% of 5 | 100% of 5 | 80% of 5 |
| App starts with `npm start` | 1/1 | 1/1 | 1/1 |
| Typecheck clean | 1/1 | 1/1 | 1/1 |
| Lint clean | no lint script | no lint script | no lint script |
| Its own tests pass | 1/1 | 0/1 | 1/1 |
| Lines of code | 163 | 151 | 225 |
| Tokens, uncached in + out | 39,351 | 81,420 | 139,924 |
| Cost per run | $0.45 (reported by Claude Code) | $0.44 (estimated from tokens (API list prices)) | $1.46 (estimated from tokens (API list prices)) |
| Turns (Claude Code) | 7 | – | – |
| Retries / re-plans | 0 / 0 | 3 / 1 | 0 / 2 |
| Reviews (rejected) | – | 4 (1) | 5 (1) |
| Time saved by parallel work | – | 0.8 min | 0.7 min |
| Failed / capped / stuck runs | 0 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 |
| Questions to a person | 0 | 0 | 0 |

### Hidden tests, runs passed per test

| Test | Claude Code (one agent) | 0rqestra, several LLMs | 0rqestra, Claude only |
|---|---|---|---|
| README says to run npm install and npm start | 1/1 | 1/1 | 1/1 |
| GET /api/hello | 1/1 | 1/1 | 1/1 |
| GET /api/hello?name=Ada | 1/1 | 1/1 | 1/1 |
| A name over 50 characters is 400 | 1/1 | 1/1 | 1/1 |
| In a browser: type a name, click, see the greeting | 1/1 | 1/1 | 0/1 |

### Tokens and cost per provider (median per run)

| Arm | Provider | Calls | Input (all) | Cache reads | Output | Cost |
|---|---|---|---|---|---|---|
| Claude Code (one agent) | claude | 7 | 262,338 | 223,115 | 4,358 | $0.45 reported |
| 0rqestra, several LLMs | claude | 7 | 47,822 | 15,238 | 12,015 | $0.37–$0.50 est. |
| 0rqestra, several LLMs | codex | 5 | 77,856 | 42,112 | 1,077 | not estimated |
| 0rqestra, Claude only | claude | 15 | 179,861 | 83,260 | 43,323 | $1.27–$1.66 est. |

### Runs

| Run | Status | Wall | Hidden tests | Notes |
|---|---|---|---|---|
| A-1 | completed | 1.0 min | 5/5 | model claude-opus-5-5 |
| B-1 | failed | 2.2 min | 5/5 | team: Developer on codex (gpt-6.2-sol), Tester on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5); running: The plan refers to files that are not in the project folder: test/hello.test.ts (task t1), tsconfig.json (task  |
| C-1 | failed | 4.5 min | 4/5 | team: Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5); running: The plan refers to files that are not in the project folder: src/app.ts (task t1), src/server.ts (task t1), src |

## Setup

- 0rqestra's local checks were ON (turned on explicitly for this benchmark): without Docker, its builders and testers ran the project's npm install (install scripts off), type check and tests on this computer before review, and the engine's test check at the end used the same runner. Claude Code runs the same commands itself.
- Machine: Windows_NT 10.0.26300, 11th Gen Intel(R) Core(TM) i5-11400F @ 2.60GHz (12 threads), 16 GB RAM. Node v24.14.1.
- Claude Code 2.1.327 (Claude Code); Codex codex-cli 0.170.0. 0rqestra commit 40e6dd7c89fa.
- Claude model in every arm: claude-opus-5-5 (arm A with --model; 0rqestra's Claude agents with the same model; Claude calls the engine moves to another seat run on Claude Code's default model, which is the same on this machine). Codex runs on its own default model, recorded per call in results.json.
- Arm B tools: claude + codex; arm C: claude only. Caps per run: 45 min, 10,000,000 uncached tokens, $40 reported cost (arm A only; Claude Code's --max-budget-usd).
- Arm order alternates per round (A,B,C / B,C,A / C,A,B). Each run starts in a fresh temp folder holding only SPEC.md; the grader is copied in after the run ends.

## Limits and known differences

- One task type and few runs: the spread above is real and a single run can swing a median.
- Subscription rate limits (5-hour and weekly windows) can slow or stop a run; such runs count as failed and are listed above.
- Costs are API-equivalent list prices for comparison, not what a subscription bills. Claude Code reports its own cost; 0rqestra's Claude cost is a range because its ledger does not separate cache writes from fresh input; Codex tokens are reported but not priced.
- 0rqestra's team agents only write files; they cannot run npm install, the server or tests (the engine runs the project's tests only in Docker, which this machine does not have, so the test check reports "not run"). Claude Code runs commands itself. The grader runs `npm install` for an app that has no node_modules; that time is not counted for any arm, while arm A's own npm install is inside its time.
- The bench drives the engine headless and leaves out the Manager conversation: the task text is the Planner's brief, and on a re-plan the window's re-plan message is (the window would let the Manager write that brief). The starter Planner is put back for each re-plan, because the window drops it once the team is built.
- The engine's automatic per-request model routing is off, so Claude runs the same model in every arm.
