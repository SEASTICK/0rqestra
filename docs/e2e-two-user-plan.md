# End-to-end test with two users: run plan

Status: tracks A and D done on 6 December 2026 (final run on `main` at `72b42f9`); track B automated and ready to run
once Philip has set up the Dev test accounts ([e2e-dev-setup.md](e2e-dev-setup.md)); track C ready for Philip and Edwin
([e2e-track-c-checklist.md](e2e-track-c-checklist.md)). Started on `main` at `dbbf2b7` (app version 0.2.0 in `apps/desktop/package.json`;
Edwin published Dev `v0.2.1` from `2102af5`). Results are filled in under each track as they come in.

Rules for the whole test: real apps and real accounts, no made-up results. Existing cost caps stay as they are
(global gateway cap 5 USD, the commercial test account's monthly budget 1.00 USD), no new paid resources, no database
changes without separate approval. Faults found are fixed; no new features.

## What can run where

| Need | This cloud session | GitHub Actions runner | Philip's or Edwin's computer |
|---|---|---|---|
| Commercial Supabase | yes | yes | yes |
| Commercial Live Sync server (`commercial.201-79-3-175.sslip.io`) | after Philip allows the host | yes | yes |
| Dev Supabase and Dev Live Sync | no (network policy) | yes | yes |
| Dev AI engine (Claude Code, Codex subscriptions) | no | no | yes |
| Commercial AI (gateway) | yes, within the test account's budget | yes | yes |

So the work splits into four tracks. A and B are automated; C needs people because the Dev engine runs on personal
AI subscriptions; D is automated and costs at most what is left of the test account's budget.

## Track A: Commercial, two real customer apps in this session (automated)

Two instances of the customer app built from `main` (`prepare-release.mjs commercial`), each with its own
`--user-data-dir` and its own test account, driven with Playwright's Electron support and screenshotted.

1. Both sign in. A creates a team project and invites B; B accepts (invitations, membership).
2. Presence: each sees the other online; B quits, A sees B offline; B returns.
3. Project chat both ways; shared tasks: A publishes, B claims, A sees the claim.
4. File sync: A writes a file in the managed workspace, B receives it; B edits, A receives it.
5. Simultaneous work: both edit different files at once; both edit the same file at once. Expected: no silent
   overwrite (the reservation refuses the second writer, or a conflict copy is kept).
6. Reconnect: B's network to the Live Sync server is cut (blocked at the proxy level of that instance), A works on;
   B comes back and gets the missed events once.
7. Dev-only features: Edwin's `shared_orchestration_view` does not exist in Commercial; the app must show shared
   resources as unavailable, without errors, and everything else must work.

Needs from Philip: allow the host `commercial.201-79-3-175.sslip.io` in this environment, and a second commercial
test account (sign-up needs a real email confirmation).

## Track B: Dev, the same two-app run on a GitHub Actions runner (automated)

The harness from track A, now in the repository ([tools/e2e](../tools/e2e/README.md)), pointed at Orqestra Dev
(`wlwspolislzdkdqukdfd` and `201-79-3-175.sslip.io`), runs as the manual workflow "Two-user test (Orqestra Dev)".
Credentials come from the GitHub Environment `e2e-dev` (free), stored by Philip's setup script from his computer; they
never pass through the chat. No AI calls in this track. Also checks separation: a Dev session works on the Dev Live
Sync server and is refused by the commercial Live Sync server and the commercial backend. Setup:
[e2e-dev-setup.md](e2e-dev-setup.md).

## Track C: the AI engine on a real, larger project (Philip and Edwin, Dev)

The only part that needs people, because the Dev engine uses their own Claude Code and Codex subscriptions.
About an hour, both in the same shared Dev project on two computers, with Orqestra Dev 0.2.2 installed from the
release run itself (built from the same commit as the customer app, not yet published), so the tested build is the
one that is approved.

1. Philip asks for a realistic project in the shared project, for example "a small booking web app with a REST API,
   a SQLite database, a front end, tests and a README". Orqestra picks the Lead and the other models.
2. Check while it runs, on both computers: which Lead was chosen and why (reply details); several agents working at
   the same time; sub-agents with real delegated tasks in the project tree; an independent reviewer at the end;
   Edwin's computer shows the same activity, the same tree and the same contributors as Philip's.
3. Ask in the chat for one interactive graph, one 3D plot and one formula; check that both render and can be rotated
   or zoomed.
4. Afterwards: the project's own tests pass (run them), and the result is in both workspaces.

I prepare a one-page checklist for this and read the run logs afterwards; Philip and Edwin only do the steps above.

## Track D: Commercial AI through the gateway (automated, this session)

With the commercial test account (budget 1.00 USD, 0.914 USD spent on 6 December, so about 0.086 USD left):

1. One small team run with Orqestra AI in the real customer app: Lead choice, at least two agents, a review step.
2. Token and cost accounting: the app's usage view, `my_ai_billing` and the per-run cost must agree, per model.
3. Budget limits: the run continues until the account's budget is reached; the gateway must refuse further calls
   with a clear message and the app must stop cleanly. Nothing is raised.
4. Visual answers through the gateway: one graph and one formula.

A larger realistic project is not possible within that budget without raising a cap, so in Commercial the engine is
tested small; the same engine is tested at full size in track C.

## Before the joint release

All critical checks in A, B, C and D pass, faults are fixed on `main`, CI is green, and both apps are built from the
same commit with the same version (higher than Edwin's Dev `0.2.1`), following `docs/release.md`.

## Results

Run on 6 December 2026 in a cloud session, with two instances of the commercial customer app (0.2.2 build of the
branch under test), each with its own user-data folder, its own operating-system user and its own commercial test
account: A (monthly AI budget 1.00 USD) and B (created for this test with AI budget 0, approved by Philip). The apps
were driven with Playwright's Electron support; B's network was cut with an `iptables` rule on B's user only.
Screenshots and logs stayed in the session; nothing from them is committed.

### Track A: collaboration between two customer apps (Commercial)

| Check | Result |
|---|---|
| Friend request and accept, project invitation, "Accept & Join Project" | Pass |
| Presence: B shown Online, Offline during B's network cut, Online again after it | Pass |
| Team chat both ways | Pass |
| Live Sync "Connected · Live" on both apps | Pass |
| Shared checklist: A adds an item assigned to B, B sees it | Pass |
| Shared checklist: B starts the item, A sees it in progress | Pass: A shows "In progress · e2e_test_b · updated just now by e2e_test_b" |
| Automatic file sync A → B and B → A | Fail at first, fixed ([#84](https://github.com/SEASTICK/0rqestra/pull/84)), then pass |
| Different files edited at the same time on both apps | Pass after #84 |
| The same file edited at the same time | Pass: no silent overwrite. The later writer gets a recorded conflict, both versions are kept, and the app shows "files need your choice" with "Changed here and by e2e_test_b. Both versions are kept." |
| Network cut on B: status, then reconnect | Fail at first (status stayed "Connected · Live"), fixed ([#85](https://github.com/SEASTICK/0rqestra/pull/85)): "Reconnecting…" about 18 s after the cut, "Connected · Live" about 15 s after the network returned |
| Missed team chat after the cut | Pass: delivered once (one row per run in `team_messages`, each shown once) |
| File written by A during B's cut | Pass: B received it after reconnecting |
| Dev-only shared orchestration (Edwin's `shared_orchestration_view`) in Commercial | Pass: the RPCs do not exist in Commercial (`PGRST202`), the app shows shared resources as unavailable, no window errors in any run |

Faults found and fixed:

1. **Automatic sync never started for the owner** when the Cloud workspace setup was cut off after the server had
   marked the workspace ready: the local link was saved without a folder and was skipped. The same applied to a
   member who joined before the owner added a workspace. Fixed in #84: the copy is linked once the workspace is
   ready, filled from the workspace (no seeding).
2. **The Live Sync connection line never left "Connected"**: the preload's `onLive` removed earlier listeners, so of
   the two parts of the window that listen, only the last one registered got updates. Fixed in #85.

### Track D: Commercial AI through the gateway

| Check | Result |
|---|---|
| Dynamic Lead choice | Pass: the router picked the Lead per question (a cheap model for a small visual question, reasoning off) |
| Several agents and an independent review step | Pass: the reviewer rejected work three times for not running pytest, then escalated to the Manager |
| Token and cost accounting | Pass: per model, the app's AI & Billing requests, tokens and dollars equal `my_ai_billing`, and their sum equals the month's spend; one team run cost 0.0065 USD |
| Budget limits | Pass: A was stopped with "What is left of your own monthly AI budget is not enough", B (budget 0) with "Budget limit reached"; the run stopped cleanly and was kept |
| Visual answers: chart, 3D surface (rotatable, hover values), formula | Pass after a fix in [#83](https://github.com/SEASTICK/0rqestra/pull/83): the Manager's filter had removed graph blocks from team answers |
| Caps | Unchanged: global gateway cap 5 USD, A's monthly budget 1.00 USD, B's 0; no new paid resources |

Also fixed in #83: a plan without a goal was dropped, and the team's cost was missing from the usage summary.

A larger realistic project is not possible within A's budget, so it is tested in track C.

### Fixed after tracks A and D

- **A member's private Manager chat reached the team** ([#87](https://github.com/SEASTICK/0rqestra/pull/87)): Team
  catch-up told the other member that a teammate's private AI request had failed for budget reasons. A request in the
  private Manager chat is no longer published at all, and a direct run is shared only as "Direct request", without its
  text, answer or reason for failing. Checked in the real app with both test accounts: no new shared row after a
  private request, and nothing about it in the other member's catch-up.
- **The reviewer rejected work for not running tests it cannot run** ([#88](https://github.com/SEASTICK/0rqestra/pull/88)):
  the reviewer has no tools, so tests that were not run are reported as not verified, not as a fault in the work. The
  same task that had been rejected three times was approved on the first attempt (0.0017 USD), and a new complete task
  (a Python module with pytest tests, 27 s, 0.0038 USD) was approved on the first attempt; its 14 tests pass when run.
  Both on the commercial test account; caps unchanged.

### Track B: the automated two-user test

The harness in [tools/e2e](../tools/e2e/README.md) was run in this session against Commercial with fresh user-data
folders (as on a new runner): all 28 checks passed (sign-in, friends, a new shared project with a Cloud workspace,
invitation, chat, checklist, file sync, simultaneous edits, network cut and recovery, the missed message delivered
once). The separation check was tried with the roles swapped: the Dev Live Sync server refused a commercial session
(`invalid_session`) and the commercial server accepted it; the Dev backend is not reachable from this session. Against
Dev it runs on GitHub's runner once the `e2e-dev` environment exists.

### Track C

Not run yet: needs Philip and Edwin, see [e2e-track-c-checklist.md](e2e-track-c-checklist.md).

### Observations, not fixed (not faults that block the release)

- The model menu shows raw model ids for some models.
- Some Commercial texts still say "0rqestra" (for example "0rqestra Cloud comes later" in Manage, although the
  managed workspace works).
- The team router does not take the account's remaining budget into account; the gateway refuses instead.
- The plan card labelled a Python module as "Website".
