# 0rqestra vs Claude Code — padel booking app

3 run(s) per arm, 2026-12-10. Chart: [chart.html](chart.html). Raw numbers: [results.json](results.json); every transcript and built app is in the run folders next to this file.

## Summary

- **Fastest:** Claude Code (one agent), median 2.3 min; 0rqestra, Claude only 3.4 min; 0rqestra, several LLMs 4.0 min.
- **Most correct app (hidden tests):** Claude Code (one agent) and 0rqestra, several LLMs and 0rqestra, Claude only (tied), median 100% passed.
- **Cost per run (median):** Claude Code (one agent) $0.57; 0rqestra, several LLMs $1.06 (estimate, Codex tokens not priced); 0rqestra, Claude only $1.84 (estimate).
- **Failed, capped or stuck runs:** 0rqestra, several LLMs 2 of 3.

### Why

- **0rqestra, several LLMs:** agents worked side by side for a median 1.9 min (up to 6 requests at once); running the same requests one after another would have taken 5.4 min longer. 0.0 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 36 reviews, 14 rejected (for example: "Date validation rejects valid four-digit years below 0100.", "Concurrent startup can seed the default courts twice.", "Booking creation accepts a string courtId despite the numeric request-body contract."). Re-plans: median 1, retries 3.
- **0rqestra, Claude only:** agents worked side by side for a median 2.6 min (up to 4 requests at once); running the same requests one after another would have taken 5.4 min longer. 0.0 min of each run (median) had no agent request running (planning in code, the test check, waiting between rounds). Review: 38 reviews, 1 rejected (for example: "test/bookings.test.ts compares results of listCourts/getBooking/listBookings with deepStri"). Re-plans: median 0, retries 0.
- **Claude Code (one agent):** one agent, median 16 turns. It can run commands (npm install, its own tests, the server), which 0rqestra's team agents cannot: they only write files.
- **Several LLMs vs Claude only (B vs C):** B 4.0 min vs C 3.4 min, hidden tests 100% vs 100%. The difference between B and C is what the second provider adds; the difference between C and A is what the engine adds with the same model.

### Run notes

- **B-1:** The harness first set this run aside as a subscription usage limit. It was the engine's own cap of 25 agent requests, so it counts as a failed run (harness fixed afterwards).

## Results per arm

Median, with the lowest–highest run in brackets.

| | Claude Code (one agent) | 0rqestra, several LLMs | 0rqestra, Claude only |
|---|---|---|---|
| Runs | 3 | 3 | 3 |
| Wall time | 2.3 min (2.3 min–2.6 min) | 4.0 min (3.2 min–4.2 min) | 3.4 min (2.7 min–3.9 min) |
| Time to first file | 0.2 min (0.2 min–0.2 min) | 1.0 min (1.0 min–1.0 min) | 1.1 min (1.0 min–1.4 min) |
| Hidden tests passed | 100% (100%–100%) of 15 | 100% (93%–100%) of 15 | 100% (93%–100%) of 15 |
| App starts with `npm start` | 3/3 | 3/3 | 3/3 |
| Typecheck clean | 3/3 | 2/3 | 2/3 |
| Lint clean | no lint script | no lint script | no lint script |
| Its own tests pass | 3/3 | 2/3 | 1/3 |
| Lines of code | 807 (761–835) | 987 (975–1,324) | 1,130 (925–1,288) |
| Tokens, uncached in + out | 23,524 (22,348–55,328) | 289,287 (266,793–317,444) | 184,484 (153,997–200,886) |
| Cost per run | $0.57 ($0.56–$0.85) (reported by Claude Code) | $1.06 ($0.91–$1.17) (estimated from tokens (API list prices)) | $1.84 ($1.55–$1.99) (estimated from tokens (API list prices)) |
| Turns (Claude Code) | 16 (14–18) | – | – |
| Retries / re-plans | 0 (0–0) / 0 (0–0) | 3 (2–5) / 1 (0–1) | 0 (0–1) / 0 (0–0) |
| Reviews (rejected) | – | 36 (14) | 38 (1) |
| Time saved by parallel work | – | 5.4 min (3.7 min–5.6 min) | 5.4 min (4.9 min–5.5 min) |
| Failed / capped / stuck runs | 0 / 0 / 0 | 2 / 0 / 1 | 0 / 0 / 0 |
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
| Cancelling frees the slot | 3/3 | 2/3 | 2/3 |
| Booking input is validated (400) and unknown court is 404 | 3/3 | 3/3 | 3/3 |
| Bookings survive a restart | 3/3 | 3/3 | 3/3 |
| GET / serves the page with the required elements | 3/3 | 3/3 | 3/3 |
| In a browser: book a slot, see it booked, cancel it | 3/3 | 3/3 | 3/3 |

### Tokens and cost per provider (median per run)

| Arm | Provider | Calls | Input (all) | Cache reads | Output | Cost |
|---|---|---|---|---|---|---|
| Claude Code (one agent) | claude | 16 | 351,886 | 305,618 | 16,480 | $0.57 reported |
| 0rqestra, several LLMs | claude | 13 | 85,451 | 24,876 | 34,685 | $0.94–$1.18 est. |
| 0rqestra, several LLMs | codex | 13 | 221,989 | 22,144 | 6,117 | not estimated |
| 0rqestra, Claude only | claude | 22 | 178,565 | 45,748 | 51,667 | $1.57–$2.11 est. |

### Runs

| Run | Status | Wall | Hidden tests | Notes |
|---|---|---|---|---|
| A-1 | completed | 2.6 min | 15/15 | model claude-opus-5-5 |
| A-2 | completed | 2.3 min | 15/15 | model claude-opus-5-5 |
| A-3 | completed | 2.3 min | 15/15 | model claude-opus-5-5 |
| B-1 | failed | 4.0 min | 14/15 | team: Developer on codex (gpt-6.2-sol), Tester on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5); request_limit |
| B-2 | completed | 4.2 min | 15/15 | team: Developer on codex (gpt-6.2-sol), Tester on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5); 2 of 2 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |
| B-3 | stuck | 3.2 min | 15/15 | team: Database on codex (gpt-6.2-sol), Developer on codex (gpt-6.2-sol), Developer on claude (claude-opus-5-5), Tester on codex (gpt-6.2-sol), Reviewer on claude (claude-opus-5-5), Security Reviewer on codex (gpt-6.2-sol); person: 3 of 5 tasks finished. The limit of 25 agent requests for this run is reached. Task t2 asked for something outsi |
| C-1 | completed | 3.9 min | 15/15 | team: Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5), Security Reviewer on claude (claude-opus-5-5); 5 of 5 tasks finished. Task t2 asked for something outside its scope: src/db.ts is written by task t1, which comes after |
| C-2 | completed | 3.4 min | 14/15 | team: Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5), Security Reviewer on claude (claude-opus-5-5); 5 of 5 tasks finished. Task t5 asked for something outside its scope: src/bookings.ts is written by task t2, which comes |
| C-3 | completed | 2.7 min | 15/15 | team: Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Developer on claude (claude-opus-5-5), Tester on claude (claude-opus-5-5), Reviewer on claude (claude-opus-5-5), Security Reviewer on claude (claude-opus-5-5); 5 of 5 tasks finished. The project's tests were not run (The tests were not run: they run in a locked Docker container,  |

## Setup

- Machine: Windows_NT 10.0.26300, 11th Gen Intel(R) Core(TM) i5-11400F @ 2.60GHz (12 threads), 16 GB RAM. Node v24.14.1.
- Claude Code 2.1.327 (Claude Code); Codex codex-cli 0.170.0. 0rqestra commit d5b84a2d27a1.
- Claude model in every arm: claude-opus-5-5 (arm A with --model; 0rqestra's Claude agents with the same model; Claude calls the engine moves to another seat run on Claude Code's default model, which is the same on this machine). Codex runs on its own default model, recorded per call in results.json.
- Arm B tools: claude + codex; arm C: claude only. Caps per run: 45 min, 10,000,000 uncached tokens, $40 reported cost (arm A only; Claude Code's --max-budget-usd).
- Ran in 2 sessions because a subscription's usage limit was reached: 2026-12-10 20:07, 2026-12-10 20:17. A run stopped by a limit is not counted; it was done again from the start after the reset. The 0rqestra commit changed between sessions: d5b84a2d27a1, 1d91dd9d385a.
- Arm order alternates per round (A,B,C / B,C,A / C,A,B). Each run starts in a fresh temp folder holding only SPEC.md; the grader is copied in after the run ends.

## Limits and known differences

- One task type and few runs: the spread above is real and a single run can swing a median.
- Subscription rate limits (5-hour and weekly windows) can slow or stop a run; such runs count as failed and are listed above.
- Costs are API-equivalent list prices for comparison, not what a subscription bills. Claude Code reports its own cost; 0rqestra's Claude cost is a range because its ledger does not separate cache writes from fresh input; Codex tokens are reported but not priced.
- 0rqestra's team agents only write files; they cannot run npm install, the server or tests (the engine runs the project's tests only in Docker, which this machine does not have, so the test check reports "not run"). Claude Code runs commands itself. The grader runs `npm install` for an app that has no node_modules; that time is not counted for any arm, while arm A's own npm install is inside its time.
- The bench drives the engine headless and leaves out the Manager conversation: the task text is the Planner's brief, and on a re-plan the window's re-plan message is (the window would let the Manager write that brief). The starter Planner is put back for each re-plan, because the window drops it once the team is built.
- The engine's automatic per-request model routing is off, so Claude runs the same model in every arm.
