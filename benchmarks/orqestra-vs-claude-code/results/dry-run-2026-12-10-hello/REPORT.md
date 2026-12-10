# 0rqestra vs Claude Code — hello spec

1 run(s) per arm, 2026-12-10. Chart: [chart.html](chart.html). Raw numbers: [results.json](results.json); every transcript and built app is in the run folders next to this file.

## Summary

- **Fastest:** Claude Code (one agent), median 1.1 min; 0rqestra, Claude only 2.3 min; 0rqestra, several LLMs 3.2 min.
- **Most correct app (hidden tests):** Claude Code (one agent) and 0rqestra, several LLMs and 0rqestra, Claude only (tied), median 100% passed.
- **Cost per run (median):** Claude Code (one agent) $0.22; 0rqestra, several LLMs $0.62 (estimate, Codex tokens not priced); 0rqestra, Claude only $0.58 (estimate).
- **Failed, capped or stuck runs:** none.

### Why

- **0rqestra, several LLMs:** agents worked side by side for a median 1.4 min (up to 4 requests at once); running the same requests one after another would have taken 2.0 min longer. 0.0 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 11 reviews, 2 rejected (for example: "src/greet.ts: success message changed to `Hello, ${trimmed || 'World'}!`, which breaks the", "src/greet.ts: error text changed to 'Name must be at most 50 characters'; the task spec re", "src/greet.ts: the success message was changed to `Hello, ${trimmed || 'World'}!`, which br"). Re-plans: median 0, retries 1.
- **0rqestra, Claude only:** agents worked side by side for a median 0.9 min (up to 3 requests at once); running the same requests one after another would have taken 1.1 min longer. 0.0 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 5 reviews, 0 rejected. Re-plans: median 0, retries 0.
- **Claude Code (one agent):** one agent, median 7 turns. It can run commands (npm install, its own tests, the server), which 0rqestra's team agents cannot: they only write files.
- **Several LLMs vs Claude only (B vs C):** B 3.2 min vs C 2.3 min, hidden tests 100% vs 100%. The difference between B and C is what the second provider adds; the difference between C and A is what the engine adds with the same model.

## Results per arm

Median, with the lowest–highest run in brackets.

| | Claude Code (one agent) | 0rqestra, several LLMs | 0rqestra, Claude only |
|---|---|---|---|
| Runs | 1 | 1 | 1 |
| Wall time | 1.1 min | 3.2 min | 2.3 min |
| Time to first file | 0.5 min | 1.0 min | 1.0 min |
| Hidden tests passed | 100% of 5 | 100% of 5 | 100% of 5 |
| App starts with `npm start` | 1/1 | 1/1 | 1/1 |
| Typecheck clean | 1/1 | 1/1 | 1/1 |
| Lint clean | no lint script | no lint script | no lint script |
| Its own tests pass | 1/1 | 1/1 | 1/1 |
| Lines of code | 171 | 296 | 309 |
| Tokens, uncached in + out | 11,932 | 193,667 | 53,526 |
| Cost per run | $0.22 (reported by Claude Code) | $0.62 (estimated from tokens (API list prices)) | $0.58 (estimated from tokens (API list prices)) |
| Turns (Claude Code) | 7 | – | – |
| Retries / re-plans | 0 / 0 | 1 / 0 | 0 / 0 |
| Reviews (rejected) | – | 11 (2) | 5 (0) |
| Time saved by parallel work | – | 2.0 min | 1.1 min |
| Failed / capped / stuck runs | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Questions to a person | 0 | 0 | 0 |

### Hidden tests, runs passed per test

| Test | Claude Code (one agent) | 0rqestra, several LLMs | 0rqestra, Claude only |
|---|---|---|---|
| README says to run npm install and npm start | 1/1 | 1/1 | 1/1 |
| GET /api/hello | 1/1 | 1/1 | 1/1 |
| GET /api/hello?name=Ada | 1/1 | 1/1 | 1/1 |
| A name over 50 characters is 400 | 1/1 | 1/1 | 1/1 |
| In a browser: type a name, click, see the greeting | 1/1 | 1/1 | 1/1 |

### Tokens and cost per provider (median per run)

| Arm | Provider | Calls | Input (all) | Cache reads | Output | Cost |
|---|---|---|---|---|---|---|
| Claude Code (one agent) | claude | 7 | 186,683 | 175,415 | 4,738 | $0.22 reported |
| 0rqestra, several LLMs | claude | 11 | 61,170 | 17,759 | 18,013 | $0.54–$0.71 est. |
| 0rqestra, several LLMs | codex | 9 | 140,348 | 10,496 | 2,391 | not estimated |
| 0rqestra, Claude only | claude | 10 | 56,566 | 21,527 | 18,487 | $0.51–$0.65 est. |

### Runs

| Run | Status | Wall | Hidden tests | Notes |
|---|---|---|---|---|
| A-1 | completed | 1.1 min | 5/5 | model claude-opus-5-5 |
| B-1 | completed | 3.2 min | 5/5 | team: Developer on codex (gpt-6.2-sol), Developer on claude (claude-opus-5-5), Tester on codex (gpt-6.2-sol), Security Reviewer on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5); 4 of 4 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |
| C-1 | completed | 2.3 min | 5/5 | team: Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5), Security Reviewer on claude (claude-opus-5-5); 4 of 4 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |

## Setup

- Machine: Windows_NT 10.0.26300, 11th Gen Intel(R) Core(TM) i5-11400F @ 2.60GHz (12 threads), 16 GB RAM. Node v24.14.1.
- Claude Code 2.1.327 (Claude Code); Codex codex-cli 0.170.0. 0rqestra commit 27f6deca6a82 (with uncommitted changes in apps/desktop/src).
- Claude model in every arm: claude-opus-5-5 (arm A with --model; 0rqestra's Claude agents with the same model; Claude calls the engine moves to another seat run on Claude Code's default model, which is the same on this machine). Codex runs on its own default model, recorded per call in results.json.
- Arm B tools: claude + codex; arm C: claude only. Caps per run: 20 min, 3,000,000 uncached tokens, $10 reported cost (arm A only; Claude Code's --max-budget-usd).
- Arm order alternates per round (A,B,C / B,C,A / C,A,B). Each run starts in a fresh temp folder holding only SPEC.md; the grader is copied in after the run ends.

## Limits and known differences

- One task type and few runs: the spread above is real and a single run can swing a median.
- Subscription rate limits (5-hour and weekly windows) can slow or stop a run; such runs count as failed and are listed above.
- Costs are API-equivalent list prices for comparison, not what a subscription bills. Claude Code reports its own cost; 0rqestra's Claude cost is a range because its ledger does not separate cache writes from fresh input; Codex tokens are reported but not priced.
- 0rqestra's team agents only write files; they cannot run npm install, the server or tests (the engine runs the project's tests only in Docker, which this machine does not have, so the test check reports "not run"). Claude Code runs commands itself. The grader runs `npm install` for an app that has no node_modules; that time is not counted for any arm, while arm A's own npm install is inside its time.
- The bench drives the engine headless and leaves out the Manager conversation: the task text is the Planner's brief, and on a re-plan the window's re-plan message is (the window would let the Manager write that brief). The starter Planner is put back for each re-plan, because the window drops it once the team is built.
- The engine's automatic per-request model routing is off, so Claude runs the same model in every arm.
