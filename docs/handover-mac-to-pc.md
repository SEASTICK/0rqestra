# Handover: Phase 1 final verification, from the Mac to the PC

Checked 2026-12-09 in a fresh cloud checkout of `SEASTICK/0rqestra` at `main` = `e13f4b9`
(Merge PR #121). This lists only what can be seen on GitHub. Anything Codex did on the Mac
that was never committed and pushed does not show up here.

## 1. Most important: the Codex work only exists on the Mac

The Codex task ("Phase 1 Final Verification & Security Hotfix") was told not to push. None of
its output is on GitHub:

- No branch or commit after `e13f4b9` touches Graphify, the audit, or the benchmark.
- `docs/virtual-folder-fas1-architecture-audit.md` and `docs/virtual-folder-benchmark-baseline.md`
  were last changed on 2026-12-06. They do not contain the baseline figures from the prompt
  (34 ms, 18 ms, 4.73 s, 4.61 s, 4.69 s), the hotfix, or the gpt-6.2-sol pilot.

**Before you leave the Mac**, save that work to a branch so the PC (and Claude) can see it:

```bash
cd path/to/0rqestra
```

```bash
git status
```

```bash
git switch -c codex/phase1-final-verification
```

```bash
git add -A && git commit -m "WIP: Phase 1 final verification and Graphify hotfix (Codex, unfinished)"
```

```bash
git push -u origin codex/phase1-final-verification
```

Check `git status` first: do not commit `.env` files, keys, or large archives such as
`live-server-fas8.tar.gz`. Pushing a work-in-progress branch is not a release, and does not
change `main`.

On the PC, fetch that branch:

```bash
git fetch origin codex/phase1-final-verification && git switch codex/phase1-final-verification
```

## 2. Status of each part of the Codex prompt (as seen from GitHub)

| # | Part | Status on GitHub | What is left |
|---|------|------------------|--------------|
| 1 | Graphify security hotfix (recipient permissions for filenames, symbols, dependencies, excerpts; cache cannot bypass permissions; revocation; regression tests; independent review) | **Not present.** No change to `apps/desktop/src/main/team/graph.ts` or its callers after `e13f4b9`. | Push the Mac's work (section 1), then finish: reproduce with synthetic restricted resources, smallest fix, regression tests, independent review. Stop and ask if the fix needs a redesign. |
| 2 | Subscription-only Codex pilot (gpt-6.2-sol, medium, max 20 calls, 5 paired tasks, $0) | **No results recorded.** | Unknown whether any calls were made. If some were, their token counts must be added to the 300,000 limit before any more calls. Write down billing mode and quota first. Codex says it has no tokens left, so the pilot cannot go on until the included quota is available again. Never pay or use a paid fallback. |
| 3 | Keep the deterministic baseline (34 ms / 18 ms / 4.73 s / 4.61 s / 4.69 s) | **Not written into the docs.** | Put the figures into `docs/virtual-folder-benchmark-baseline.md` (they exist only in the prompt and on the Mac). Do not run the benchmarks again unless source code changes. |
| 4 | Remaining verification | **Partly done here, see section 3.** | Windows run of the regression tests after the hotfix, packaged app check, two-account test (section 5). |
| 5 | Final report (PASS / PARTIAL / BLOCKED) | **Not written.** | Update the Phase 1 report, benchmark document and audit ledger once 1–4 are done. |

Current honest status of Phase 1 final verification: **BLOCKED** (the hotfix and pilot are
unfinished, and their partial results are only on the Mac).

## 3. What was checked here on `e13f4b9`

Cloud Linux container, Node 24.23.0, `npm ci`:

| Check | Result |
|---|---|
| `npm run lint` | Pass |
| `npm run typecheck` | Pass |
| `npm test` | 2013 passed, 30 skipped, **1 failed** of 2044 (195 files) |
| GitHub CI on `e13f4b9` (Check + Build, `windows-latest` and `macos-latest`) | All green |

The one failure is `apps/desktop/src/main/access/access.test.ts` → "stops a running check when
access is revoked". It times out at 15 s here every time, but passes in CI on Windows and macOS.
It fails only on Linux, which is not a target platform. The likely cause is that stopping the
check kills the shell but not the `node` process it started, so the output stays open until
that process ends after 20 s. This is worth a follow-up issue but does not block a Windows release.

Not checked here: the packaged app (no Windows machine), the symlink tests that fail with
`EPERM` on Windows (known since the audit), and two real accounts.

## 4. Release state

| Tag | Commit | Notes |
|---|---|---|
| `v0.2.8` / `commercial-v0.2.8` | `d5c3231` (PR #118) | Latest published. Has a Windows installer `0rqestra_0.2.8_x64-setup.exe`. |
| `main` | `e13f4b9` | 2 merged PRs newer than v0.2.8: #120 (tree rows) and #121 (cheaper agents, collaboration, visualisations, web search). |

**You do not need a new release to work on the PC.** Install v0.2.8 from the Releases page, or
let an installed copy update itself. To work on the code with Claude on the PC, what matters is
that the Mac's work is pushed (section 1).

A release v0.2.9 from `main` would add PRs #120 and #121. CI is green for that commit. It is
started from **Actions → Publish 0rqestra release → Run workflow** (`channel = both`, version
blank), or from the app's **Publish release** button, and is published only after `approve` on
the approval issue. See `docs/release.md`. The Graphify hotfix would **not** be in it until that
work is merged.

## 5. Two-account collaboration test (to run on two real computers)

Needs two different GitHub/0rqestra accounts (A and B), the same installed version on both,
and a shared test project with no real secrets.

1. A creates a shared project and invites B. B accepts. Both open the project.
2. On each computer, check that Team Bridge shows the other person's Manager, the published
   agent tree, and the current status from the first snapshot, without the other person having
   to change anything. Do it in both directions.
3. With an approved run that is already planned (do not start paid calls just for the test),
   compare start, status change and finish on A with what B sees. Then B → A. Write down times
   and any duplicates. Check that B never sees private chats, prompt text, raw agent logs,
   credentials or private skills.
4. Graphify / permission check for the hotfix: give B an agent with a narrower folder scope than
   A. Check that B's agents never receive filenames, symbols, dependency lists or excerpts from
   folders outside B's scope. Revoke B's access while a check is running, and confirm it stops
   and that cached results are not shown afterwards.
5. Disconnect B's network. A makes a visible change. Reconnect B and check that it catches up
   without duplicates and without old activity coming back as active. Then the same with A offline.
6. Record pass / fail / not run for each step, with version, direction, time and a short note
   (mask project IDs in shared reports).

Do not change Supabase or DigitalOcean settings or production data for this test.

## 6. Suggested order on the PC

1. On the Mac: push the Codex work to `codex/phase1-final-verification` (section 1).
2. On the PC: install v0.2.8 (or v0.2.9 if you publish it), install Node 24, clone the repository,
   `npm ci`, `npm run check`.
3. Fetch the Codex branch and have Claude review what is there, then finish the Graphify hotfix
   with regression tests and an independent review.
4. Pilot only when subscription quota is confirmed, with the $0 and 20-call rules.
5. Update the audit, benchmark doc and ledger, and write the final PASS / PARTIAL / BLOCKED report.
6. Phase 2 does not start until Phase 1 has been reviewed.
