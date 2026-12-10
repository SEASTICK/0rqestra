# 0rqestra vs Claude Code — padel booking app

3 run(s) per arm, 2026-12-10. Chart: [chart.html](chart.html). Raw numbers: [results.json](results.json); every transcript and built app is in the run folders next to this file.

## Summary

- **Fastest:** Claude Code (one agent), median 3.3 min; 0rqestra, Claude only 5.2 min; 0rqestra, several LLMs 5.8 min.
- **Most correct app (hidden tests):** Claude Code (one agent) and 0rqestra, several LLMs and 0rqestra, Claude only (tied), median 100% passed.
- **Cost per run (median):** Claude Code (one agent) $0.74; 0rqestra, several LLMs $0.86 (estimate, Codex tokens not priced); 0rqestra, Claude only $1.59 (estimate).
- **Failed, capped or stuck runs:** none.

### Why

- **0rqestra, several LLMs:** agents worked side by side for a median 1.5 min (up to 3 requests at once); running the same requests one after another would have taken 2.3 min longer. 0.0 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 21 reviews, 1 rejected (for example: "Date validation rejects valid four-digit years from 0001 through 0099.", "Default court seeding is not atomic and can leave duplicate or incomplete defaults."). Re-plans: median 0, retries 0.
- **0rqestra, Claude only:** agents worked side by side for a median 2.0 min (up to 4 requests at once); running the same requests one after another would have taken 3.1 min longer. 0.0 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 24 reviews, 0 rejected. Re-plans: median 0, retries 0.
- **Claude Code (one agent):** one agent, median 12 turns. It can run commands (npm install, its own tests, the server), which 0rqestra's team agents cannot: they only write files.
- **Several LLMs vs Claude only (B vs C):** B 5.8 min vs C 5.2 min, hidden tests 100% vs 100%. The difference between B and C is what the second provider adds; the difference between C and A is what the engine adds with the same model.

### Grader note

After the runs, the grader was fixed and every saved app was graded again with the same fixed grader (no new AI runs): the browser test clicked Book while the page could still be showing the list for the previous date, so a page that redraws a moment later booked the wrong day; the test now waits until the page's requests have finished. The numbers in this report use the fixed grader. Grades at run time, for comparison:

| Run | At run time | Fixed grader |
|---|---|---|
| A-1 | 14/15 | 15/15 |
| A-2 | 14/15 | 15/15 |
| A-3 | 15/15 | 15/15 |
| B-1 | 15/15 | 15/15 |
| B-2 | 15/15 | 15/15 |
| B-3 | 15/15 | 15/15 |
| C-1 | 15/15 | 15/15 |
| C-2 | 15/15 | 15/15 |
| C-3 | 15/15 | 15/15 |

## Results per arm

Median, with the lowest–highest run in brackets.

| | Claude Code (one agent) | 0rqestra, several LLMs | 0rqestra, Claude only |
|---|---|---|---|
| Runs | 3 | 3 | 3 |
| Wall time | 3.3 min (3.0 min–3.4 min) | 5.8 min (5.6 min–6.0 min) | 5.2 min (4.7 min–6.1 min) |
| Time to first file | 0.3 min (0.2 min–0.9 min) | 1.8 min (1.7 min–1.9 min) | 1.6 min (1.5 min–1.7 min) |
| Hidden tests passed | 100% (100%–100%) of 15 | 100% (100%–100%) of 15 | 100% (100%–100%) of 15 |
| App starts with `npm start` | 3/3 | 3/3 | 3/3 |
| Typecheck clean | 3/3 | 3/3 | 3/3 |
| Lint clean | no lint script | no lint script | no lint script |
| Its own tests pass | 3/3 | 3/3 | 3/3 |
| Lines of code | 776 (763–781) | 1,094 (1,091–1,316) | 1,259 (1,195–1,264) |
| Tokens, uncached in + out | 28,482 (27,070–29,776) | 205,922 (156,163–220,903) | 149,542 (141,159–162,729) |
| Cost per run | $0.74 ($0.69–$0.78) (reported by Claude Code) | $0.86 ($0.83–$1.00) (estimated from tokens (API list prices)) | $1.59 ($1.54–$1.65) (estimated from tokens (API list prices)) |
| Turns (Claude Code) | 12 (10–16) | – | – |
| Retries / re-plans | 0 (0–0) / 0 (0–0) | 0 (0–1) / 0 (0–0) | 0 (0–0) / 0 (0–0) |
| Reviews (rejected) | – | 21 (1) | 24 (0) |
| Time saved by parallel work | – | 2.3 min (2.1 min–2.4 min) | 3.1 min (2.0 min–3.3 min) |
| Failed / capped / stuck runs | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Questions to a person | 0 | 0 | 0 |

### Hidden tests, runs passed per test

| Test | Claude Code (one agent) | 0rqestra, several LLMs | 0rqestra, Claude only |
|---|---|---|---|
| README says how to run it (npm install, npm start) | 3/3 | 3/3 | 3/3 |
| Three courts exist on first start | 3/3 | 3/3 | 3/3 |
| Create a court and list it | 3/3 | 3/3 | 3/3 |
| Court name is validated | 3/3 | 3/3 | 3/3 |
| 14 free one-hour slots from 08:00 to 22:00 | 3/3 | 3/3 | 3/3 |
| Slots: bad date 400, unknown court 404 | 3/3 | 3/3 | 3/3 |
| Create a booking | 3/3 | 3/3 | 3/3 |
| A booking is listed, fetched by id and shown on its slot | 3/3 | 3/3 | 3/3 |
| Double booking is rejected with 409 | 3/3 | 3/3 | 3/3 |
| Ten requests at once for one slot: exactly one wins | 3/3 | 3/3 | 3/3 |
| Cancelling frees the slot | 3/3 | 3/3 | 3/3 |
| Booking input is validated (400) and unknown court is 404 | 3/3 | 3/3 | 3/3 |
| Bookings survive a restart | 3/3 | 3/3 | 3/3 |
| GET / serves the page with the required elements | 3/3 | 3/3 | 3/3 |
| In a browser: book a slot, see it booked, cancel it | 3/3 | 3/3 | 3/3 |

### Tokens and cost per provider (median per run)

| Arm | Provider | Calls | Input (all) | Cache reads | Output | Cost |
|---|---|---|---|---|---|---|
| Claude Code (one agent) | claude | 12 | 466,050 | 437,709 | 21,333 | $0.74 reported |
| 0rqestra, several LLMs | claude | 8 | 79,194 | 19,113 | 23,088 | $0.73–$0.99 est. |
| 0rqestra, several LLMs | codex | 7 | 118,654 | 11,648 | 9,394 | not estimated |
| 0rqestra, Claude only | claude | 15 | 135,102 | 31,090 | 48,952 | $1.39–$1.79 est. |

### Runs

| Run | Status | Wall | Hidden tests | Notes |
|---|---|---|---|---|
| A-1 | completed | 3.4 min | 15/15 | model claude-opus-5-5 |
| A-2 | completed | 3.3 min | 15/15 | model claude-opus-5-5 |
| A-3 | completed | 3.0 min | 15/15 | model claude-opus-5-5 |
| B-1 | completed | 6.0 min | 15/15 | team: Database on codex (gpt-6.2-sol), Developer on codex (gpt-6.2-sol), Developer on claude (claude-opus-5-5), Tester on codex (gpt-6.2-sol), Security Reviewer on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5); 5 of 5 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |
| B-2 | completed | 5.8 min | 15/15 | team: Database on codex (gpt-6.2-sol), Developer on codex (gpt-6.2-sol), Developer on claude (claude-opus-5-5), Tester on codex (gpt-6.2-sol), Security Reviewer on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5); 5 of 5 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |
| B-3 | completed | 5.6 min | 15/15 | team: Database on codex (gpt-6.2-sol), Developer on codex (gpt-6.2-sol), Developer on claude (claude-opus-5-5), Tester on codex (gpt-6.2-sol), Security Reviewer on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5); 6 of 6 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |
| C-1 | completed | 5.2 min | 15/15 | team: Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Security Reviewer on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5); 6 of 6 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |
| C-2 | completed | 4.7 min | 15/15 | team: Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Security Reviewer on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5); 6 of 6 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |
| C-3 | completed | 6.1 min | 15/15 | team: Database on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Security Reviewer on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5); 5 of 5 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |

## Setup

- Machine: Windows_NT 10.0.26300, 11th Gen Intel(R) Core(TM) i5-11400F @ 2.60GHz (12 threads), 16 GB RAM. Node v24.14.1.
- Claude Code 2.1.327 (Claude Code); Codex codex-cli 0.170.0. 0rqestra commit 7793a66899e6.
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
