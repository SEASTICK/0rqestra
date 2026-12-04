# 0rqestra — Architecture

Revision 2, 2026-11-16 — revised after the independent Stage 1 review.

Every section is labelled:

- **Decision** — agreed in conversation (Stage 1 items 1–8).
- **Proposal** — not agreed; needs the user's review.

**Update 2026-11-16:** the user chose **Electron + TypeScript + React** as the desktop stack
(§3). Other sections marked Proposal remain proposals.

Related:

- [`provider-integrations.md`](provider-integrations.md) — verified CLI behavior.
- [`tree-routing-and-permissions.md`](tree-routing-and-permissions.md) — routing and
  enforcement semantics.

## 1. Decision — high-level components

- **Desktop app for Windows and macOS.** Both are full targets from the start.
- **Local orchestration engine.** It runs on the user's machine and:
  - owns tree configuration;
  - validates every Manager dispatch;
  - supervises provider processes;
  - records task state;
  - emits events.
- **Provider adapters**, one per provider integration (initially Claude Code and Codex).
- **Future iOS companion.** It monitors and controls a Windows or Mac runner over a network
  connection. It never runs provider CLIs itself.
- **Inference runs with the providers.** CLI processes and project file operations run on the
  user's own machine. Cloud execution is out of scope for the initial release.

## 2. Requirement — engine and contracts independent of the desktop UI

This came from the review. The layering below is the target structure. Its detailed contents are
proposals.

```
+------------------------------- Desktop shell (Electron) ----------------------------+
|  UI (renderer/webview): tree editor, Manager chat, activity feed, node settings     |
|        |  narrow, validated, versioned command/event API (no raw process access)    |
+--------|-----------------------------------------------------------------------------+
         v
+------------------ Orchestration engine (UI-independent, TypeScript) ----------------+
|  Tree model + validation | Dispatch validator | Task state machine | Event log      |
|  Permission profiles     | Limits / retries   | Persistence        | Recovery       |
|        |  ProviderAdapter interface                                                  |
+--------|-----------------------------------------------------------------------------+
         v
  Claude Code adapter (claude -p, stream-json)    Codex adapter (codex app-server, JSON-RPC)
         |                                                 |
   user-installed, unmodified `claude`              user-installed `codex`
```

**Engine–UI contract.** The engine exposes one contract:

- commands: `project.open`, `tree.save`, `prompt.submit`, `task.cancel`, `question.answer`,
  `approval.respond`, …;
- a stream of typed events.

Both are defined as versioned JSON schemas. The desktop UI and the future iOS companion consume
the same contract. The companion reaches it through an authenticated remote transport that will
be designed later.

**Engine independence.** The engine has no dependency on Electron APIs. It can run:

- as an Electron utility process;
- headless under a test runner with a deterministic fake provider;
- behind a remote transport for the future iOS companion.

Most acceptance criteria can therefore be tested without any UI or live model.

## 3. Decision — desktop stack (chosen by the user 2026-11-16: Electron)

The comparison below is kept as the record of why Electron was chosen.

**Corrected premise:** both Electron and Tauri can launch and supervise external executables.
Neither CLI needs Node.js at runtime (see
[provider-integrations.md §3](provider-integrations.md#3-cross-cutting-conclusions)). That is
therefore not a reason to prefer either option.

| Criterion | Electron + TypeScript + React | Tauri 2 + Rust core + TypeScript/React UI |
|---|---|---|
| Implementation complexity | One language (TypeScript) for UI and engine; engine runs in a Node utility process | Two languages. Engine in Rust, or a TypeScript engine bundled as a sidecar (which needs Node or a compiled bundle). More build plumbing |
| UI ecosystem | Same web ecosystem (React Flow for the tree, xterm.js for raw output) | Same web ecosystem in the webview. Webview differences between WebView2 (Windows) and WKWebView (macOS) need testing |
| Packaging / signing / updates | Mature, widely documented Windows + macOS signing, notarization, auto-update | Supported and documented, smaller community; updater and signing need their own setup |
| Resource usage | Larger install (bundled Chromium) and higher idle memory | Smaller binaries, lower idle memory (system webview) |
| Maintainability | Frequent Chromium security updates must be shipped; one-language codebase | Fewer runtime updates to ship; two-language codebase |
| Security model | Safe only with strict configuration (see §4) | Capability-based permission system by default; still needs a narrow command surface |
| iOS companion | Separate codebase in either case. The companion talks to the engine contract, not to the desktop shell | Tauri has iOS targets, but the companion's job (remote view and control) differs from the desktop's job, so sharing a shell gains little |

**Decision: Electron + TypeScript + React**, with the engine in TypeScript outside the
renderer. It was recommended in revision 2 and chosen by the user on 2026-11-16.

- The deciding factors are one language across UI and engine, and the most proven Windows +
  macOS packaging and signing path. This matters for a small team developing on Windows first.
- The cost is size and memory, plus a security configuration that must be done right.
- Because the engine is UI-independent (§2), moving to Tauri later means replacing only the
  shell, not the engine.

Tauri remains the documented alternative if install size or memory footprint later outweighs
a single-language codebase.

## 4. Requirement — Electron security

These came from the review and apply to the chosen Electron stack. What the foundation actually
verifies for each item is listed in §8 under "What the security checks prove". Items 3–5 apply to
every IPC channel added later.

1. **Renderer is sandboxed and isolated:**
   - `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`;
   - no `remote` module;
   - no loading of remote content;
   - navigation and `window.open` blocked;
   - strict Content-Security-Policy (no inline scripts, no remote origins).
   - The one exception is the product preview (2026-11-18). Pages the agents built are shown in an
     `<iframe>` from the `orqestra-preview://` scheme. The main process serves only files inside that
     project's `workspace/`, never through a link. Each project gets its own host (a hash of the id),
     so the frame has its own origin and cannot reach the window, `window.orqestra` or IPC. The page's
     CSP allows only its own files (no network, no forms sent anywhere), the window's CSP allows only
     that scheme as a frame, frames cannot navigate anywhere else, and downloads are refused. The
     agents' code therefore runs only as web code in Chromium's sandbox, never in Node.js and never
     with keys in its environment.
   - **Apps the team built** (a `package.json` with a `dev` or `start` script) run only in a Docker
     container (`main/sandbox/`): a copy of the app's folder, user `node`, no capabilities,
     `no-new-privileges`, memory/CPU/process and time limits, the port on 127.0.0.1 only, and no environment
     from this computer. The window reaches the app only through the preview scheme (its own host), which
     passes requests to that port and adds the preview's CSP. The `docker` command gets fixed arguments
     built in `sandbox/plan.ts`; nothing from a user or a model becomes an argument.
   - For **Select** in the preview, the preview adds one small script (`main/preview/picker.ts`, served
     at `/__orqestra/picker.js` of the project's host) to each HTML page. It does nothing until the window
     asks, accepts messages only from the window around it, and only posts back which element was
     clicked (tag, a short CSS path, its text and the start of its HTML). The window reads that message
     only from the preview frame, cuts it short and uses it as quoted text in a message to the Manager.
2. **Narrow preload API.** `contextBridge` exposes a small, typed set of intent methods, for
   example `submitPrompt(text)`, `cancelTask(taskId)`, `answerQuestion(questionId, text)`,
   `respondToApproval(requestId, decision)`, `saveTree(tree)`. It never exposes `ipcRenderer`
   itself.
3. **Validated IPC:**
   - every IPC channel is allow-listed;
   - every payload is schema-validated in the main process before use;
   - the sender frame is checked;
   - invalid messages are rejected and logged.
4. **No command execution exposed to the renderer.** There is no IPC method that runs a command,
   spawns a process, reads an arbitrary path, or sets environment variables. The renderer
   expresses intents. Only the engine decides what process runs, with which arguments, in which
   directory.
5. **Privileged work stays out of the renderer.** Process supervision, provider adapters,
   filesystem access, and credential access run in the main process or an Electron utility
   process. Project paths are canonicalized and checked by the engine.

## 5. Proposal — credential ownership

| Credential | Owner | 0rqestra's role |
|---|---|---|
| Claude subscription login (OAuth) | Claude Code binary (its own storage) | **Never reads, copies, stores, proxies, or forwards it.** Opens a terminal running the user's own `claude` so the user signs in through Anthropic's flow. Detects status from CLI output only. Required by Anthropic's terms ([provider-integrations.md §1.1](provider-integrations.md#11-terms-products-that-run-claude-code-and-subscription-credentials)). |
| ChatGPT sign-in for Codex | Codex (`auth.json` or OS keyring, per its `cli_auth_credentials_store` setting) | Same posture: user runs `codex login`. 0rqestra reads only `account/read` status; it never uses external-token mode. |

Keeping credentials inside the provider tools is a custody decision. It does **not** by itself
settle whether 0rqestra's use fits each provider's deployment conditions. That remains
unresolved ([provider-integrations.md §1.1, §2.2](provider-integrations.md#22-authentication-and-deployment-conditions)).
| Provider API keys the user explicitly gives 0rqestra | 0rqestra | Stored only in the OS secret store (Windows Credential Manager / macOS Keychain, e.g. via Electron `safeStorage`). Injected only into the environment of the specific child process for an agent configured for API-key auth. Never sent to the renderer, never logged, never written to project or config files. |

**Environment hygiene.** For agents configured for subscription auth, 0rqestra removes
`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY`, and similar variables from the child
environment. A key inherited from the user's shell would otherwise take over billing silently.

## 6. Proposal — supporting subsystems

- **Storage:**
  - tree configuration per project in a 0rqestra-owned location (not inside the project
    folder unless the user opts in), as versioned JSON;
  - task state, event log, and session-ID mapping in SQLite.
  - The final choice is open; see §9.
- **Provider adapter interface:**
  - `checkInstalled`, `authStatus`, `listModels` (may return "not supported" — Claude Code has no
    model-listing command);
  - `startTask(profile, sessionRef)`, `send`, `interrupt`, `forceStop`;
  - a normalized event stream;
  - `capabilities()` — which permission controls this provider and platform can actually
    enforce. This feeds the fail-closed check in
    [tree-routing-and-permissions.md §3](tree-routing-and-permissions.md#3-proposal--permission-enforcement-layers).
- **Task state machine:** `queued → starting → running → (awaiting-user | awaiting-approval) →
  succeeded | failed | cancelled | interrupted`. It carries attempt, retry, and review-round
  counters (definitions in [acceptance-criteria.md AC-08](acceptance-criteria.md#ac-08-retry-review-round-outage-and-request-limit-semantics-routing-26)).
- **Identifiers and provenance:** engine-owned request, work-item, task, and output IDs
  ([tree-routing-and-permissions.md §2.2](tree-routing-and-permissions.md#22-engine-owned-identifiers)).
- **Event streaming:**
  - adapters normalize provider events (status, text deltas, tool and file actions, approvals,
    errors, usage, model actually used);
  - the engine appends them to the event log, then fans them out to the UI, the Manager's
    context, and (later) the companion.
- **Process ownership and recovery:** one provider process per task, a persisted process
  ledger, orphan detection after a crash, and no automatic relaunch. See
  [tree-routing-and-permissions.md §4](tree-routing-and-permissions.md#4-proposal--process-ownership-and-cancellation).

## 7. What can be built and tested on Windows vs. what needs a Mac

| Area | Windows (current dev machine) | Needs a Mac |
|---|---|---|
| Engine, tree validation, routing, task state, persistence, recovery | Yes, headless with fake provider | — |
| UI (tree editor, chat, activity feed) | Yes | Visual check on macOS |
| Electron security configuration tests | Yes | Re-run on macOS |
| Claude Code adapter | Yes, native Windows. Note: no OS sandbox on native Windows; clean interrupt needs a runtime test | macOS behavior, including OS sandbox availability |
| Codex adapter | Yes, with Windows sandbox caveats (build- and policy-dependent) | macOS sandbox behavior |
| OS secret storage | Windows Credential Manager | macOS Keychain |
| Packaging, code signing, notarization | Windows installer and signing | macOS signing and notarization (Mac + Apple Developer account) |
| CI | `windows-latest` runners | `macos-latest` runners can run engine/UI tests; signing still needs credentials |

## 8. Development foundation (Electron, established 2026-11-16)

**Layout (npm workspaces):**

| Path | Contents |
|---|---|
| `packages/contracts` | Foundation-level provider adapter types (`ProviderAdapter`, `ProviderEvent`, `TaskRequest`) |
| `packages/provider-fake` | Deterministic fake provider that replays scripted events and records launches |
| `packages/engine` | Foundation-level `runTask` plus tests against the fake provider. Routing, retries, and the task state machine come in a later stage (Stage 2 is the interface) |
| `apps/desktop` | Electron shell: secure window settings; navigation, popup, webview, and permission guards; one sender-validated IPC channel; placeholder page (no React yet — the interface is Stage 2); `--smoke` self-check; failure-case verifier; electron-builder config |
| `.github/workflows/ci.yml` | Lint, typecheck, test, smoke, and smoke failure cases on `windows-latest` and `macos-latest`. Job timeout 20 min |

**Pinned tool versions:** Electron 44.10.1, electron-builder 26.18.0, TypeScript 6.0.3,
Vitest 4.1.12, ESLint 10.14.0, typescript-eslint 8.72.1.

- Each was the newest release at least two weeks old on 2026-11-16 that was compatible with the
  others.
- TypeScript 7 is not used, because typescript-eslint 8.72 supports only TypeScript `<6.1.0`.

**Node.js:** `^24.11.0`, the Node 24 LTS line.

- Every installed dependency accepts Node 24. ESLint 10 requires `^20.19 || ^22.13 || >=24`,
  which is why the earlier `>=22.12.0` was wrong.
- No dependency needs a specific 24.x minor version.
- `package.json` `engines`, `.nvmrc` (`24`), CI (`node-version-file: .nvmrc`), and the README all
  agree.
- `.npmrc` sets `engine-strict=true`. A probe package requiring Node `^99` failed with
  `EBADENGINE`, confirming npm enforces the range.

**What the security checks prove**

| Requirement (§4) | Unit test (`security.test.ts`) | Runtime smoke (`smoke.ts`), real window |
|---|---|---|
| Sandbox | Configured value `sandbox: true` | Preload reports `process.sandboxed === true` (Electron's own flag inside the renderer). A copy with the sandbox disabled fails |
| Context isolation | Configured value | Preload reports `process.contextIsolated === true`. A copy with isolation disabled fails |
| No Node.js in the page | Configured values | Page sees `typeof require/process === "undefined"` |
| Narrow preload API | — | Page's `window.orqestra` has exactly `["getAppInfo"]`. A copy exposing an extra method fails |
| Sender-validated IPC | Exact webContents ID, main frame, and canonical file URL; negative cases for a wrong webContents, a subframe, other origins and files, query strings, and a missing frame | IPC round trip from the real page succeeds |
| `window.open` denied | — | Returns `null`. A copy without the guard fails |
| Navigation blocked | — | URL unchanged after an attempt. A copy without the guard fails |
| CSP, permission-request handler, webview blocking | Configured only | **Not exercised at runtime** |

Smoke diagnostics travel from the preload to the main process on a smoke-only IPC channel. The
renderer flag that enables them is set only in smoke mode. **Nothing new is exposed to the
page.**

**Smoke termination.** `smoke-outcome.ts` holds the verdict. `main.ts` creates it at module
load, before `app.whenReady()` or any other asynchronous startup. That one outcome object:

- owns the 20 s watchdog;
- installs the uncaught-exception and unhandled-rejection handlers;
- is idempotent: the first verdict wins, and later calls are ignored. Unit tests cover this.

Every outcome prints exactly one `SMOKE PASSED` (exit 0), or one `FAIL  [<handler>] <reason>`
line followed by one `SMOKE FAILED` (exit 1).

Failure handlers:

| Handler | Covers |
|---|---|
| `watchdog` | No verdict in time |
| `startup` | Rejection of `app.whenReady()`, or any throw in permission setup or `BrowserWindow` construction |
| `uncaught-exception`, `unhandled-rejection` | Errors outside a promise chain |
| `preload-error` | The preload throws |
| `did-fail-load`, `load-rejected` | The page fails to load |
| `render-process-gone` | The renderer process dies |
| `unresponsive` | The window stops responding |
| `window-closed` | The window closes before checks finish |
| `check-threw` | A check throws |
| `check` | A check assertion fails |

**Failure-case verifier.** `npm run smoke:failures` copies the build to a temp directory,
breaks the copy, runs smoke, and deletes the copy; the real build is never modified.

- An unmodified copy must pass.
- Every failure case must exit **exactly 1**, print exactly one `SMOKE FAILED`, and be caught by
  a handler on its expected list.
- Inherently racy cases (a crash or close at preload start, a hang) list every handler that may
  legitimately win.

Results of the latest run:

| Case | Handler that caught it |
|---|---|
| unmodified copy | (passes) |
| app never becomes ready | `watchdog` |
| app readiness rejects | `startup` |
| permission setup throws | `startup` |
| BrowserWindow construction throws | `startup` |
| uncaught exception during startup | `uncaught-exception` |
| unhandled rejection during startup | `unhandled-rejection` |
| preload throws | `preload-error` |
| renderer crashes at preload start (racy) | `load-rejected` |
| renderer crashes while checks wait | `render-process-gone` |
| renderer hangs (racy) | `watchdog` |
| window closes itself early (racy) | `did-fail-load` |
| window closes while checks wait | `window-closed` |
| renderer page missing | `did-fail-load` |
| preload exposes an extra API | `check` |
| preload API throws during a check | `check-threw` |
| sandbox disabled | `check` |
| context isolation disabled | `preload-error` |
| popup guard removed | `check` |
| navigation guard removed | `did-fail-load` |

**Handlers exercised: 11 of 12.** **`unresponsive` is not exercised.** Chromium's hang detection
fires later than the watchdog, so a hang is caught by `watchdog` instead. The `unresponsive`
handler exists, but no test proves it fires.

The verifier also caught a real bug in an earlier round. A strict string comparison of file URLs
rejected the app's own page when it ran from a Windows short path (`MINDAT~1`). Node encodes `~`
as `%7E`; Chromium does not. URLs are now compared as decoded file paths.

**Check results (2026-11-16, Windows 11, Node 24.14.1, npm 11.11.0, run after the latest changes)**

| Check | Command | Result |
|---|---|---|
| Clean install | `npm ci` | exit 0 (406 packages) |
| Lint, typecheck, unit tests | `npm run check` | exit 0; 22 tests in 3 files |
| Smoke (dev build) | `npm run smoke` | exit 0; 5/5 PASS; `SMOKE PASSED` |
| Smoke failure cases | `npm run smoke:failures -w @0rqestra/desktop` | exit 0; 20/20 as expected (1 pass, 19 fail-closed with exit 1); 11/12 handlers exercised |
| Package | `npm run package -w @0rqestra/desktop` | exit 0; unsigned `win-unpacked`, default icon |
| Smoke (packaged app) | `release/win-unpacked/0rqestra.exe --smoke` | exit 0; `SMOKE PASSED` |
| CI on Windows and macOS runners | GitHub Actions run for `fbf8dd3` (old repository) | **Passed on both runners, as reported by the user on 2026-11-16.** Not observed by Claude |
| macOS install and smoke | Same run, `macos-latest` job | **Passed, as reported by the user.** Not run on a physical Mac |

The table above is a historical record from the old repository. Its commands used the old
workspace name; the current one is `@0rqestra/desktop`.

**CI history in SEASTICK/0rqestra (observed by Claude through the GitHub CLI, 2026-11-17)**

| Commits | Result |
|---|---|
| `be12f67`, `97a88ef`, `895d808`, `7371844`, `b57f908`, `f95ee9c` | Both jobs passed |
| `f877f7d`, `5da0a98` | `windows-latest` failed: smoke failure case "BrowserWindow construction throws" crashed with exit code 3221225477 (0xC0000005) instead of exiting 1 |
| `36ee43c` | Both failed: the Windows crash above, and the macOS case below |
| `06faa18`, `7752279`, `83f8a88` | `macos-latest` failed: smoke failure case "navigation guard removed" exited 0 instead of failing closed (`did-fail-load` or `check` expected) |

Both failures are intermittent (the same cases pass in other runs) and are not yet explained.
CI was not changed to hide them. The user accepted item 9 for the Windows-only scope on
2026-11-17 and **deferred** macOS verification: it is neither passed nor dropped.

**Latest local run (2026-11-17, Windows 11, Node 24.14.1, commit `83f8a88`):** `npm run check`
exit 0, 103 tests in 9 files (including tests added later for the release tools and in-app
updates).

**Later addition.** Offline tests for the provider probe runners were added under
`tools/provider-probes/`. `npm run check` now runs 60 tests in 4 files (22 foundation tests plus
38 probe-runner tests against fake processes). They passed locally on Windows. They have since
run in CI as part of `npm test` in the new repository. On 2026-11-17 four regression tests were
added for the denied-write checks, bringing the probe-runner tests to 42; later the same day
11 more were added for approval correlation and exit checks, bringing them to 53.

No environment failures occurred in this run. One permission-classifier timeout in the assistant
tooling delayed a command; it was retried unchanged and is unrelated to the application.

**`npm audit`** (exit 1): 13 moderate, 0 high or critical. All 13 come from a single advisory,
**GHSA-g3hv-75wg-m249** — minimatch `>=7.0.0 <11.0.1`, "potential denial of service via
globparts amplification".

Vulnerable copies (all dev-only; the shipped app has no runtime dependencies):

- `minimatch@10.2.6`, required by `eslint@10.14.0` (`^10.2.6`),
  `@typescript-eslint/typescript-estree@8.72.1` (`^10.2.2`), and `app-builder-lib@26.18.0`
  (`^10.2.5`, via electron-builder);
- `minimatch@9.0.9`, under `@electron/universal` (via electron-builder).

Remediation options considered, none applied:

| Option | Assessment |
|---|---|
| (a) `eslint@10.15.0` | Depends on minimatch `^11.0.5`. Published 2026-11-13, newer than the two-week pinning rule. Fixes only ESLint's path |
| (b) npm `overrides` forcing minimatch `^11.0.5` | Crosses a major version for packages declaring `^9`/`^10`. Untested |
| (c) npm's suggested `electron-builder@25.1.0` / `typescript-eslint@8.36.0` | Older releases (downgrades) |

Exposure: the advisory needs attacker-controlled glob patterns, but these tools only use the
repository's own fixed patterns. Revisit when typescript-eslint and electron-builder move to
minimatch 11, or if the user approves testing option (b).

**Other known limitations:**

- `appId` `dev.orqestra.desktop` is a placeholder; replace it before any signed release.
- Code signing and notarization are out of scope until a release stage.
- File-URL comparison is case-insensitive only on Windows.

## 8b. Universal Workspace (2026-12-03)

A project's identity is separate from where its files are. The identity is the persistent project id
the window keeps with each project (`crypto.randomUUID()`, localStorage). Where its files are is the
project's **workspace configuration**, kept in the main process on this computer only
(`<userData>/workspaces/registry.json`, never sent to Teams): a list of locations and which one is
primary. Code: `apps/desktop/src/main/workspace/`.

- **Location kinds** (`types.ts`): `app` (the project's own folder in 0rqestra,
  `<userData>/projects/<id>/workspace`, always present), `local` (a folder on this computer),
  `github` (a repository, with this computer's checkout path if cloned, `linked` for a Teams
  checkout), `remote` (a folder on an SSH server, usable through a local mount), and, prepared only,
  `cloud` (0rqestra Cloud) and `network` (SMB/NFS/WebDAV, usable through a mount). GitHub is optional.
- **Paths** (`paths.ts`): normalized per platform (Windows drive and UNC paths, macOS/Linux POSIX
  paths, `~`), compared case-insensitively on Windows and macOS, and kept with the platform they were
  recorded on, so a path from another kind of computer is never used.
- **Registry** (`registry.ts`): read on every call, written atomically; an unreadable file is kept
  aside. **Migration**: the first time a project is seen (the window sends every project id at start,
  and any resolve does too), its configuration is made from what it already had: folders granted in
  Computer access (a checkout with a GitHub remote becomes a `github` location) and its Teams
  checkout. The primary location is the folder Work directly already used (the first granted folder
  that allows changes), else the Teams checkout, else `app`, so nothing changes for the project.
- **Resolver** (`resolver.ts`): the one answer to "which folder, for which purpose".
  `team-run` and `preview` are always the app's folder (agents write there first; the user reviews
  each change before it reaches the real folder). `direct` (the Manager's Work directly, direct work,
  the canvas) is the primary location only when Computer access allows changes there, else the first
  granted folder that allows changes, else the app's folder; the reason for a fallback is reported.
  `open` is the primary location's folder, else the Teams checkout, else the app's folder. Computer
  access remains the security boundary and is still enforced where files are read and written.
- **Kept in step**: granting, revoking or allowing changes in a folder (Computer access), cloning from
  GitHub and linking a Teams checkout record or drop locations; removing a project forgets its
  configuration. IPC: `workspace:ensure|view|set-primary|add-location|remove-location|forget`; the
  window names folders by their id from the app's folder menu, never by a path.
- **Supabase (prepared, not applied):** `20261203140000_shared_project_workspace_kind.sql` adds
  `shared_projects.workspace_kind` (`files`, `github`, later `remote`/`cloud`/`network`), kept in step
  with the repository columns by a trigger. The app does not use it yet. No change to the Live Event
  Server is needed.

### Automatic project joining (2026-12-03)

An invited person answers a project invitation with **Accept & Join Project** or **Decline** (a
small card, `ui/ProjectJoin.jsx`, also on the Friends page). Joining never asks for a folder,
repository, branch or server. `main/teams/project-join.ts` and `TeamsService.joinProject` run:

1. **Membership:** `respond_project_invite` (idempotent; a second press or a retry returns the same
   project), then the teams are reloaded and the membership and role are confirmed.
2. **Workspace:** the shared project's configuration: a GitHub repository (owner, name, branch) or
   files in 0rqestra only.
3. **Provision:** a valid copy already on this computer is reused as it is (`prepareCheckout`, which
   never resets or overwrites; paths are compared through the real path, so Windows short names
   match); otherwise it is cloned into the folder for repositories. The checkout is linked, granted
   in Computer access and recorded in the Workspace Registry. A files-only project is linked without
   a folder.
4. **Open:** the join reports `joined`; the window adds the project with the person's own Manager and
   agent tree (their saved member tree, else a new one) and opens it, then finishes the join.

A missing 0rqestra sign-in (`needs_sign_in`) or GitHub sign-in (`needs_github`) pauses the join;
it resumes by itself after the sign-in (GitHub: gh is checked every 5 s while a join waits). Joins
are kept in `<userData>/teams/joins.json`, so a waiting or interrupted join resumes after a restart.
A failure creates nothing on this computer (no local project, link or folder; a clone that failed
removes only what it made); Retry continues from where it stopped. A withdrawn invitation stops with
a message and no Retry. No database or Live Event Server change is needed.

### Remote and managed workspaces (phase 3, 2026-12-03)

A shared project can keep its files in a shared workspace instead of (or before) GitHub. Supabase
`project_workspaces` says which kind (no credentials); only the team owner sets it
(migration `20261203170605_project_workspaces.sql`).

- **Managed (0rqestra Cloud): Supabase Storage**, private bucket `workspaces`, no extra service and no
  cost beyond the Supabase plan (no Edge Function, no scheduled job). Each member uses their own session;
  row-level security and storage policies decide on every request, so removing a member or revoking
  their workspace access (`revoke_workspace_access`) takes effect at once. Contents are stored by SHA-256
  (`<project>/blobs/<sha256>`) and never overwritten; `workspace_files` maps each path to its content and
  changes only through `commit_workspace_file` when the writer's base version is still current.
- **Quotas and cost:** per project at most 5 GB (default 1 GB), and 20 GB in total for all managed
  workspaces (`private.workspace_limits`), well inside the plan's included storage. `begin_workspace_upload`
  refuses an upload that would not fit before it is sent. `workspace_usage` reports usage with a warning
  level (80 % or the owner's `cleanup_at_percent`, 95 %, full), which the app shows.
- **Automatic cleanup:** old versions and removed files are kept for `retention_days` (7, 30 or 90; default
  30). After each upload the uploading member's app runs the cleanup: `claim_workspace_cleanup` marks
  what may go (old versions past the retention; while at or above the cleanup level, or when an upload
  would not fit, the oldest old versions until it is 10 points below and the upload fits; uploads never
  committed after a day), the Storage API deletes them (the storage policy allows deleting only marked
  contents), and `finish_workspace_cleanup` forgets them. Current files are never removed. Contents of
  deleted projects are cleaned up by the uploader's app (`claim_orphaned_workspace_blobs`).
- **Remote (owner-run server):** the workspace server in `apps/live-server` (`workspace-main.ts`), reached
  with short-lived per-member tickets (`issue_workspace_ticket` / `check_workspace_ticket`), so the server
  never sees a member's Supabase session.
- **Desktop:** a copy in `<userData>/workspaces/remote/<shared project>/files`
  (`main/workspace/remote-workspace.ts`, `managed-workspace.ts`), linked and granted like a checkout and
  recorded in the Workspace Registry (`cloud` or `remote` https location), so the resolver gives it to the
  Manager and agents. Get latest and Upload my changes move whole files and never overwrite a change made
  on both sides; losing access never deletes the local copy. Accept & Join Project fetches the copy without
  an address or folder. GitHub can still be linked later. Automatic incremental sync is phase 4 (below).

### Automatic workspace sync and the team's work log (phase 4, 2026-12-03)

Two members' copies of a shared workspace stay in step by themselves, without GitHub, Git pushes or
pulls, and without any model call: synchronization is plain rules in the app, the database and the
workspace server, so the same inputs always give the same result.

- **One ordered log per project.** Every change gets the project's next number, the workspace version:
  `workspace_events` / `workspace_heads` in Supabase (migration `20261203220000_workspace_sync.sql`), and
  the journal in the workspace server's `index.json` (`GET /v1/workspaces/<id>/events?since=`). An entry
  is compact: kind, path (and old path for a rename), SHA-256, the version it replaced, size, who, when,
  and the client's operation id. No file contents, prompts or local paths. Each change is announced as
  `workspace_changed` (version only) on the project's existing private Realtime topic
  `teams:<project>:briefs`, the one presence, work briefs and catch-up already use.
- **Operations, not uploads.** `sync_put_file`, `sync_delete_file` and `sync_rename_file` (and the server's
  `PUT` / `DELETE` with `X-Op-Id`, `POST /rename`) apply only when the writer's base version is still
  current, and are idempotent per operation id: a retry after a lost answer returns the original
  version, and an id reused for something else is refused. The Phase 3 calls still work and are logged.
- **The engine** (`apps/desktop/src/main/workspace/workspace-sync.ts`): a cycle pulls (from its cursor,
  or by comparing the whole file list on first sync or when the cursor is older than the log reaches),
  then pushes. Before sending, the planned operations and their ids are written to `state.json`, so a
  crash or a cut connection resends the same ids. Files are written to a temporary file, checked against
  their SHA-256, then renamed into place, so a cut download leaves the old version untouched. Leftover
  temporary files are cleaned up on the next cycle. Events are applied by content hash, so a duplicate or
  replayed event changes nothing. A file that is still being written is sent once it has stayed unchanged
  for a second.
- **Conflicts keep both versions.** When a file changed on both sides, or was edited on one side and
  deleted on the other, nothing is overwritten. The local version stays in place and the teammate's is
  kept under `conflicts/`. The workspace panel lists it with **Keep mine**, **Use theirs** or **Keep both**
  (the teammate's version as "<name> (teammate's copy).<ext>").
- **What never syncs.** `.env` files (except `.env.example` and similar), private keys and certificates,
  credential files (`.npmrc`, `.netrc`, `credentials.json`, …), `.ssh`/`.aws`/`.gnupg`, dependencies
  (`node_modules`, virtual environments), caches and build caches, `.git` and app folders, and paths in
  `.gitignore` / `.orqestraignore`. The built-in rules are enforced three times: by the app when sending
  and receiving (`workspace/sync-policy.ts`), by the workspace server (`live-server/src/workspace/sync-policy.ts`,
  kept identical by a test), and by the database (`private.is_syncable_path`). Paths that escape the
  workspace, use reserved Windows names or contain control characters are refused, and links are never
  followed.
- **Access.** Membership and the editor role are checked on every operation (database or ticket).
  Viewers receive but never send. When workspace access is revoked, sync stops and the local copy is
  kept. The log returns file entries only to members with workspace access.
- **Status.** Each copy shows one line: up to date (with its version), syncing, offline, **the owner's
  workspace server can't be reached** (remote workspaces, retried with growing pauses up to a minute),
  access ended, or an error. Pending changes and conflicts are counted.
- **Work log.** The same log carries `agent.activity`, `task.progress`, `review.status` and
  `workspace.version` entries (`append_work_event`, strictly validated: short ids, one-line titles, no
  prompts or paths), published by the app from its runs with stable ids, so a reconnect never duplicates
  them (`main/teams/work-log.ts`). A teammate who was away catches up when the briefs channel is joined
  again or on the next `workspace_changed`, and sees what agents did, task progress, reviews and which
  version each member has reached. The log keeps the last 5000 entries and at most 30 days.
- **Not in phase 4:** Manager task ownership and coordination across members (phase 5, below).

Tests: `apps/desktop/src/main/workspace/workspace-sync.test.ts` (engine, policy, controller) and
`apps/live-server/src/workspace/workspace-sync.e2e.test.mjs` cover two independent desktop clients
against the stand-in Supabase and a real workspace server over HTTP: concurrent edits, offline changes,
lost answers and cut transfers, duplicate events, denied access, an unavailable owner server, and
work-log catch-up. `supabase/tests/local/workspace-sync.local.mjs` runs the migration's rules on a local
PostgreSQL.

### Managers coordinating one project (phase 5, 2026-12-04)

Each person keeps their own Manager and agent tree. What their Managers share is a list of tasks per
shared project, on top of the Team Bridge, the work briefs and the existing path leases. Every rule is
deterministic backend code; no model call decides who may do what.

- **Shared tasks** (migration `20261204090000_shared_tasks.sql`, table `shared_tasks`): a stable key, a
  title, repository-relative paths, the keys it depends on, a status (open, claimed, done, cancelled), who
  holds it and until when. Members read it (never the claim token); nobody writes it directly.
  `publish_shared_tasks` refuses unknown dependencies and cycles.
- **Claims** (`claim_shared_task`) are atomic: the project row is locked, as `acquire_reservation` does,
  so of two Managers claiming one task at the same moment exactly one gets it. A claim is granted only
  when the task is free (or its holder's claim has run out) and every dependency is done, or held by the
  same run. The answer otherwise says who holds the task, or which dependencies block it and who holds
  those. A claim is a lease: renewed every 30 seconds (`renew_task_claim`, two-minute lease). After a lost
  connection `resume_task_claim` gives an expired claim back under a new token only if nobody claimed the
  task meanwhile. Once taken over the claim is lost for good, and the old token can neither renew nor
  finish anything. `finish_task_claim` marks a task done, which unblocks dependent tasks, or releases it.
- **Starting a run** in a linked project (`teams/shared-tasks.ts`, wired in `teams-ipc.ts`): first the
  path lease (`reservations.ts`, unchanged), then the plan's tasks are published and claimed in
  dependency order, all or none. A plan task may take a teammate's task (`"shared": "<key>"`) or wait for
  one (`"needs": ["<key>"]`); every other task becomes a new shared task `<run>.<task>`, and a retry keeps
  the run's keys. If anything cannot be claimed, the start is refused with who holds what, the claims made
  are released and the tasks just published are withdrawn (`withdraw_shared_tasks`). A task that finishes
  completes its claim at once; when the run ends, whatever is left is released.
- **Publishing writes.** Every write is checked against the task's claim and the path lease before it is
  published, and both are enforced again in the database. Agents' answers are drafted apart from the
  project folder. Right before publishing, the runner (`team/runner.ts`) also checks that every file still
  has the version (SHA-256) its agent saw; that version is updated after the task's own writes. If another
  agent, a teammate's sync or an editor changed the file meanwhile, nothing is written and the task stops
  as `stale_version`; Retry redoes it on the current file.
- **External editors** in a shared workspace copy go through the Phase 4 checks, and Phase 5 adds one
  more. When a teammate's version replaced a file that was unchanged here, the engine keeps the version
  before it and theirs for a day. A later local save that drops their change is not sent: it misses lines
  they added, or brings back lines they removed (both, if their change did both). Such a save is
  typically an editor that still had the old file open. Editing one of their new lines does not count.
  The engine keeps both versions and shows a `stale_edit` conflict (Keep mine / Use theirs / Keep both),
  so a stale write never silently replaces newer work.
- **Each Manager's view** (`shared_task_view`): open, held and recently finished tasks, who holds each
  one, what blocks it, and the files reserved right now. It is added to the Manager's "Team right now"
  note as a few marked-as-data lines, and to the Team Bridge under **Shared tasks**. Changes are announced
  as `tasks_changed` on the project's briefs topic.

Tests: `apps/desktop/src/main/teams/shared-tasks.pg.test.ts` runs two Managers on separate accounts
against a real PostgreSQL. It covers simultaneous claims, dependencies across Managers, all-or-nothing
starts, overlapping writes, lease and claim expiry with reconnect (resumed, or lost to a teammate), and
access. Also: `shared-tasks.test.ts` (rules and the claim lease without a database),
`team/team.test.ts` (publish refused over a newer file version), and
`workspace/workspace-sync.test.ts` (an external editor's stale save held back as a conflict).

### Choosing the workspace, admins, history and recovery (phase 6, 2026-12-04)

- **New project asks where the files live**: Start from scratch (0rqestra's own folder), Local folder,
  GitHub repository, Remote server, 0rqestra Cloud or Network storage (`workspaceProviders` in
  `ui/workspace-ui.mjs`). A provider that cannot be used now is disabled with the reason: GitHub needs the
  GitHub CLI signed in; Remote server and 0rqestra Cloud need a signed-in 0rqestra account. Remote server and
  Cloud create the project with its own team (you are the owner) and a shared project without a
  repository, then set up the workspace as in phase 3 (`createWorkspaceProject`). Network storage records
  the share and its mounted folder as the primary location. Existing projects, folders and GitHub links are
  not changed.
- **Who configures**: the team owner, and editors the owner authorizes as workspace admins (migration
  `20261204120000_workspace_admins.sql`, `set_workspace_admin`). The right is checked on every call
  (`private.can_configure_workspace`). It ends at once when an admin becomes a viewer, leaves the team or
  loses workspace access. Granting admins and revoking access stay with the owner. The workspace server
  learns the right from `check_workspace_ticket` (`can_configure`), so an admin can provision a remote
  workspace. Invitees inherit the configured workspace when they join.
- **Shared version history**: every change is in the workspace's log. 0rqestra Cloud keeps old contents
  for the retention period; the workspace server now does too (`<project>/versions/<sha256>`, 30 days, at
  most the quota, outside the quota and the file list, `GET /versions/<sha256>`). The workspace panel
  shows a file's (or every file's) history:
  - **Restore this version** brings one file back.
  - **Restore workspace to here** undoes every later change, newest first, using the version each change
    replaced.
  - Restores are written locally and then sent like any change, so a teammate's newer work becomes a
    conflict rather than being overwritten. A history that no longer reaches back is refused, never
    guessed.
- **Backups**: a copy of this computer's workspace files is made before every restore and before a full
  compare removes files. **Back up now** makes one on demand. The newest 5 are kept in
  `<workspace>/backups`, and any of them can be restored (the current copy is backed up first).
- **Offline recovery**: a workspace whose version went back (a reinstalled or restored owner server)
  never makes a copy delete files. The copy keeps everything, backs it up, and sends its files again.
- **Security** is checked again across remote storage and sync:
  - Project isolation: tickets and RLS are per project, and storage paths come only from the project's
    UUID.
  - Credentials: the session is encrypted with the OS key store. Tickets are kept in memory only. Network
    shares and servers keep no passwords, and `.env` files and keys never sync.
  - Revocation in an active session: the next request is refused by the server; the local copy is kept.
  - Path traversal, links and Windows junctions: paths are checked on every side, and the folder a sync
    writes into must resolve inside the copy (`fs.realpathSync`), so a junction made inside it cannot
    redirect a write.

Tests: `apps/live-server/src/workspace/workspace-phase6.e2e.test.mjs` runs the full flow with two
independent clients on both backends. `workspace/workspace-sync.test.ts` covers history, restore, backups,
reset recovery and the junction guard. `supabase/tests/local/workspace-admins.local.mjs` checks the admin
rules on PostgreSQL, and `live-server/src/workspace/workspace.test.ts` checks version retention.

## 9. Open questions

- ~~Stack~~ — resolved 2026-11-16: Electron.
- **License** for the public open-source release (for example MIT or Apache-2.0) — user
  decision. It is separate from the already agreed decision to release as open source.
- **Storage format** details (JSON + SQLite proposed).
- **iOS companion** transport, pairing, and authentication — later stage.
- **Provider gates** in [provider-integrations.md §4](provider-integrations.md#4-gates-before-real-adapters-are-enabled).
- **Routing and process proposals** awaiting decision:
  [tree-routing-and-permissions.md §2.12](tree-routing-and-permissions.md#212-decisions-for-the-user).

**Stage boundary.** The agreed Stage 2 is the **interface**. Orchestration (routing, retries,
the task state machine) and real provider adapters are built in later stages, which are not yet
scheduled. Each adapter is enabled only after its gates in provider-integrations.md §4.
