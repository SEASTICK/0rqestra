# Index + Orchestration Engine: test findings and fixes to examine

Tested 2026-12-09 on Windows 11, branch `universal-workspace-fas-4-6` (same commit as `origin/main`), Node 24.14.1.

## What was run

| Check | Result |
|---|---|
| `npm run typecheck` (all workspaces) | Pass |
| `eslint .` | Pass |
| Full `vitest run` | 1563 passed, 12 failed, 30 skipped (1605) |
| Engine + index tests only (`team/`, `workspace/`, `teams/multiplayer/`) | 530 passed, 2 failed (both symlink, see 3) |
| Multiplayer benchmark (`MP_BENCH`) | All 6 scenarios pass |
| Probe of `ResourceIndex` at 10 / 100 / 400 files | **Fails at 100+ files** (see 1) |
| PostgreSQL tests (`*.pg.test.ts`, 24 tests) | Not run: my temporary local server would not accept connections. The fas 8 report says 20/20 passed earlier. |

## How the engine is running

Each part of the Orchestration Engine works in the tests: queue and scheduling, agent selection, reservations, verification, playbook and assessments. Benchmark (simulated providers, six tasks):

| Scenario | Time | Tokens | Waits | Conflicts / lost changes / double starts |
|---|---|---|---|---|
| A one team | 62.9 s | 60k | none | 0 / 0 / 0 |
| B two teams, own work | 62.9 s | 121k | none | 0 / 0 / 0 |
| C two teams, split work | 35.9 s | 65k | none | 0 / 0 / 0 |
| D shared dependencies | 44.9 s | 65k | dependency 54 s | 0 / 0 / 0 |
| E file conflicts | 35.9 s | 70k | reservation 9 s | 0 / 0 / 0 |
| F disconnect/reconnect | 50.9 s | 65k | none | 0 / 0 / 0 |

Splitting work across two teams cuts the time by about 43% (C vs A). Reservations stop file conflicts at a cost of 9 s of waiting.

## Fixes to examine

### 1. Index search returns nothing in projects with more than ~64 files (high)

`apps/desktop/src/main/workspace/resource-index.ts`, `search()`.

Only the first `MAX_INSPECTED = 64` candidates, sorted by **file-name** score, are opened. A `symbol:` or `text:` search, or a plain search, for something whose file name doesn't match never reaches the file.

Probe: 100 dummy files, plus `src/zz/payments.ts` containing `chargeCustomerCard` and the word `uniqueneedle`.

| Files in project | `symbol:chargeCustomerCard` | `text:uniqueneedle` | plain search | Time for 4 searches |
|---|---|---|---|---|
| 10 | found | found | found | 0.7 s |
| 100 | **nothing** | **nothing** | **nothing** | 2.4 s |
| 400 | **nothing** | **nothing** | **nothing** | 3.6 s |

0rqestra itself has 459 source files, so agents searching a real project will often get empty results.

To examine: a persistent symbol/text index built once and updated per changed file, instead of opening files at search time. At minimum, `symbol:` and `text:` should not be limited by file-name ranking.

### 2. Symbols past 32,000 characters are never indexed (medium)

`SCAN_CHARS = 32_000` in `resource-index.ts`. A function defined after that point in a file is not found at any project size. `team/runner.ts` alone is 2,622 lines (far more than 32k characters).

To examine: index the whole file, in chunks if needed.

### Fixed 2026-12-09: findings 1 and 2

There were four limits, not one:
- **Only 64 files were opened** per search, picked by file name. Symbol, plain, dependency and test searches now index every code and SQL file in scope, up to 5,000. A text search reads files in file-name order and stops at 8 hits or 2,000 files read.
- **Only the first 32,000 characters** of a file were scanned. Now the whole file is scanned; AccessService already reads it in full and refuses files over 2 MB. Up to 2,000 symbols per file (was 120).
- **The app workspace's file list stopped at 200 files**, alphabetically (`listFiles` default in `runner.ts` `discoverySources`). It now uses `indexableWorkspaceFiles`: up to 5,000 files, 12 levels deep, skipping `node_modules`, `.git` and build folders.
- **Granted folders were also listed with a 200-file cap** (`team-service.ts`). Raised to 5,000.

Speed: listing now uses a new batch access check, `AccessService.inspectWorkspaceFiles`. It checks access and the live folder once per search, and keeps the per-file path, link and plain-file checks. New tests cover projects with 300+ files, a declaration at line 3,001, and the batch check refusing exactly what the single-file check refuses.

| Files | Found? | First search | Next symbol search | Text search |
|---|---|---|---|---|
| 400 | yes | 3.8 s | 0.4 s | 4.0 s |
| 2,000 | yes (text search: no, see below) | 18.7 s | 2.4 s | 18.1 s, then stops |

Still open (part of finding 3):
- The first search and every text search read each file through `readWorkspaceFile`, about 9 ms per file. It checks access three times per read on purpose, to catch files changing during the read. An index saved between runs would remove the first-search cost.
- A text search stops after 2,000 files. In a bigger project, a match in a file late in name order can still be missed.

### 3. The index is rebuilt for each run and not shared (medium, design)

`new ResourceIndex()` is created inside each `TeamRun` (`team/runner.ts:322`). It caches metadata for up to 5,000 files (256 before the fix) and is thrown away when the run ends. Your Manager and SEASTICK's never share it. Searches are also slow: 0.6–0.9 s each on 100–400 files.

To examine: whether to save the index between runs and share it between teams. ("Shared Index 2.0" in the target diagram is the existing index + engine, not a separate feature.)

### 4. Symlink security tests can't run on Windows (medium, test coverage)

11 of 12 failures are `EPERM: operation not permitted, symlink`. Windows only allows symlinks with Developer Mode or admin rights. These tests check that agents can't write or read through links out of the project (tool-engine folder guard, sandbox copy, `writeFiles`, undo history, preview).

The app code isn't proven wrong. But these protections are never verified on the Windows machines that run the app.

To examine: skip with a clear message when symlinks can't be created, and use directory junctions (`fs.symlinkSync(target, path, "junction")`, no admin needed) to test the same protection. Also enable Developer Mode, or run these in CI on Windows.

### 5. Stopped CLI processes may outlive the "stopped" event on Windows (low–medium)

`providers/text-cli.test.ts` › "sorts failures … stops on request and when it goes silent" fails every time. Its assertions pass, but the temp folder can't be deleted afterwards (`EPERM`) even with 3 s of retries. So the stopped or stalled child process still holds the folder.

`killTree()` (`providers/process.ts:224`) starts `taskkill /F /T` without waiting for it, and reports the stop before the process is gone. No leftover processes were found afterwards, so they do die eventually.

To examine: wait for the child's `exit` (or for taskkill to finish) before emitting `cancelled`/`failed`. Otherwise a stopped agent could keep files locked, or keep writing, for a moment after the UI says it stopped.

### 6. Benchmark reconnect time reads 0 (low)

Scenario F (disconnect/reconnect) reports `reconnectMs: 0` even though its total time is 15 s longer than C. Either the metric isn't measured in the simulation, or it's measured in the wrong place. Also, every benchmark uses simulated files (`integration: "n/a"`), so real file sync isn't covered.

### 7. PostgreSQL multiplayer tests are skipped by default (low, process)

The 24 tests covering the shared task registry, reservations and two Managers only run with `PG_BIN` and `PG_PORT` set, plus a running server that trusts local `postgres` connections. They don't run in a normal `npm test`, so changes to the multiplayer database logic can break them unnoticed.

To examine: a script that starts a temporary cluster (`initdb` + `pg_ctl`) for these tests, or run them in CI with a Postgres service.

## Suggested order

1. Fix 1 and 2 (the index misses most code in real projects), then decide on 3.
2. Fix 5 (stopping agents reliably on Windows).
3. Fix 4 and 7 (make the security and multiplayer tests actually run).
4. Fix 6.
