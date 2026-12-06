# 0rqestra Live Event Server (Live Sync)

Lets the 0rqestra apps of everyone in a shared project exchange events in real time, without a
commit, push or pull. Phase 1 carries a minimal, validated **test event** (`live.test`) to prove the
transport, authentication and channel isolation. Phase 2 carries **what each person's agents are
doing**: agent status, the current task, an activity feed and checklist changes. Each person keeps
their own Manager, agents and AI subscriptions; only short status lines travel. Manager Bridge, file
sync, Live Preview and GitHub publishing come in later phases (see the roadmap at the end). Phase 3
(Manager Bridge) coordinates the Managers' tasks through Supabase and needs no change to this server.

## How it works

- **Transport:** one WebSocket per app session at `wss://<host>/v1/live` (Node.js 24, TypeScript,
  the `ws` package). JSON frames; the protocol is described at the top of `src/protocol.ts`.
- **Authentication:** the app sends its 0rqestra (Supabase) access token in the first frame, never in
  the URL. The server asks Supabase Auth (`GET /auth/v1/user`) whether the session is valid and takes
  the user's identity from that answer. Missing, invalid, signed-out and expired sessions are refused
  (close codes 4008, 4001, 4002). The connection is closed when the token expires unless the app has
  sent a renewed one. Tokens are never logged.
- **Project channels:** one channel per shared project. Joining checks membership through Supabase
  with the user's own token, under the same row-level security as the app (`shared_projects`,
  `team_members`). The server holds **no secret key** and needs no database change.
- **Permission per event:** every published event re-checks the sender's membership, and every
  delivery re-checks the recipient's. Owners and editors may publish; viewers only receive (the
  existing role model, `…_project_roles.sql`). Revoked access ends the subscription (`revoked`) and
  refuses publishing. Because a signed-out token still passes the Data API until it expires, the
  session itself is re-checked with Supabase Auth before publishing and delivering (reused for at
  most 10 s), and a sweep every 15 s re-verifies quiet sessions and memberships. Supabase being
  unreachable fails closed.
- **Heartbeat and recovery:** the server pings every 15 s and drops connections that do not answer;
  the app pings every 15 s and treats a missing pong (10 s) as a dead connection, then reconnects with
  exponential backoff (1 s → 30 s, jitter), authenticates again and rejoins each project once, through
  the membership check.
- **Missed events:** the server numbers events per project and keeps the last 200 (10 minutes) in
  memory. A rejoining app sends its epoch and last sequence number and gets what it missed; if the
  server restarted or the gap is older, it answers `resync` and the app reloads the project's state
  from Supabase, which stays the source of truth. Events are de-duplicated by id.

## Phase 2: agents, activity and checklist

- **Event kinds** (`src/protocol.ts`; any other field is refused):
  - `agent.status`: run, task and agent ids, the agent's name and role, the engine's own task status
    (`waiting`, `working`, `waiting_context`, `reviewing`, `done`, `unverified`, `failed`,
    `blocked`, `stopped`), the task's title (160 characters) and a short description from the plan
    (300), the attempt, and `rev`, an ordering number. Optional (feature `agent.model`, project
    view phase 3): `model` (the model the agent really runs on, 120 characters), `provider` (a named
    tool such as `claude` or `codex`; local connection ids never travel) and `family` (one of the
    project view's twelve families). The server lists `features` in its `ready` frame and in
    `/healthz`; an app sends the optional fields only to a server that lists `agent.model`, so a new
    app and an older server, or an older app and a new server, keep working unchanged.
  - `activity`: a task started, finished, failed, was blocked or stopped, or a run started or
    finished, with the run, the task and agent names and the title.
  - `checklist.changed`: a checklist item's id and new version only. Receivers re-read the checklist
    from Supabase (`checklist_items`), which stays the source of truth.
- **What stays on the computer:** chat and Manager conversations, prompts, terminal and model
  output, file contents, local paths (scrubbed from titles), credentials. A task given to one agent
  directly from its panel is a private request and travels only as "Direct request". The desktop
  side (`apps/desktop/src/main/teams/live-work.ts`) only reads events the agent engine already
  produces: no AI calls.
- **Work state:** the server keeps, per project, the latest `agent.status` per task (a lower `rev`
  never replaces a higher one) and the last 50 activity events, and sends them as `state` right
  after each join, behind the same membership check. Finished tasks are dropped after 30 minutes,
  everything after 12 hours. After a server restart the state is rebuilt as the apps rejoin: each
  app sends its current agent status again on every (re)join, under stable event ids.
- **Ordering and duplicates:** events have stable ids (a hash of their content's identity), so a
  republished or replayed event is kept once by the server and by the apps. The apps order agent
  status by `rev` and the feed by time. Incoming changes are never published again: only the
  engine's own events and the user's own checklist changes are sent.
- **Reconnecting:** while an app is disconnected its Team Bridge says the information may be out of
  date. On rejoin it gets the work state, re-reads the checklist and briefs, and resends its own
  agent status.

## Workspace server (Universal Workspace phase 3)

The same package has a second program, `dist/workspace-main.js`: a workspace server a shared project's
**owner** can run on a server of their own, so members work on the same files without GitHub. (0rqestra
Cloud, the managed workspaces, needs no server at all: it lives in the Supabase project's Storage, see
`docs/architecture.md`, "Remote and managed workspaces".) Nothing here is deployed on the droplet.

- **Access per member, revocable:** the app asks Supabase for a workspace ticket with the member's own
  session (`issue_workspace_ticket`, migration `…_project_workspaces.sql`). A ticket is random, bound to
  one member, one project and this server's public address, valid 15 minutes, and stored only as a
  hash. The server checks it with `check_workspace_ticket` (publishable key only; no secret) and reuses
  an answer for at most `WORKSPACE_ACCESS_TTL_MS` (5 s). Supabase answers only while the person is still
  a member and the owner has not revoked their workspace access. The server never receives a member's
  Supabase session.
- **Storage:** `<root>/<project id>/` per project, named only from the project's UUID; an index with
  each file's size and SHA-256; a quota per project (the owner asks, capped by
  `WORKSPACE_MAX_QUOTA_MB`); writes need the version the writer last saw (`If-Match`) or
  `If-None-Match: *`; atomic writes; links never followed. Viewers read only. Behind a TLS proxy only
  HTTPS requests are taken. Provisioning a project (`POST /v1/workspaces/<id>/provision`, owner only) is
  idempotent.
- **Automatic sync (phase 4):** every change gets the project's next version and is kept in a journal
  (the last 2000 changes) that clients read with `GET /v1/workspaces/<id>/events?since=<version>`;
  a client further back is told to resync. `PUT` and `DELETE` take an `X-Op-Id` header, and
  `POST /v1/workspaces/<id>/rename` (`{from, to, base, opId}`) moves a file at the version the client saw.
  A retried operation id is applied once. Phase 6: replaced and removed versions are kept for 30 days (at
  most the project's quota, not counted in it) and served by `GET /v1/workspaces/<id>/versions/<sha256>`;
  an authorized workspace admin may provision like the owner. The server refuses `.env` files, private keys, credential
  files, dependencies and caches whatever the client sends (`src/workspace/sync-policy.ts`).
- **Run it:** the image of this package with `node dist/workspace-main.js`, a volume for
  `WORKSPACE_ROOT`, and a TLS proxy (for example Caddy) in front. Environment: see
  `src/workspace-main.ts`; API: see the top of `src/workspace/server.ts`.
- **Tests:** `src/workspace/workspace.test.ts` (store, HTTP API, tickets) and
  `src/workspace/workspace-join.e2e.test.mjs` (two desktop accounts and an outsider: managed workspaces
  against the stand-in Supabase's Storage, and this server over HTTP). The database rules are checked on a
  local PostgreSQL by `supabase/tests/local/project-workspaces.local.mjs`. Phase 4:
  `src/workspace/workspace-sync.e2e.test.mjs` and `supabase/tests/local/workspace-sync.local.mjs`.

## Why no Redis (yet)

Phase 1 runs as a single instance: channels and the short replay history fit in memory, and a
restart is covered by `resync`. Redis (pub/sub between instances and a shared history) becomes
necessary when more than one instance runs; the droplet runs exactly one container.

## Run locally

```powershell
npm run build -w @0rqestra/live-server
```

```powershell
$env:SUPABASE_URL="https://wlwspolislzdkdqukdfd.supabase.co"; $env:SUPABASE_PUBLISHABLE_KEY="sb_publishable_..."; $env:PORT="8080"; npm start -w @0rqestra/live-server
```

Point an app at it with `ORQESTRA_LIVE_URL=ws://localhost:8080` (or `"liveUrl": "wss://…"` in
`teams-config.json`). Without a configured address, Live Sync is off and the app works as before.
The app's main process exposes `teams:live-test` / `teams:live-state` and pushes `teams:live`
messages to the window (preload: `orqestra.teams.liveTest`, `liveState`, `onLive`).

Environment: `PORT` (8080), `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `LIVE_ENVIRONMENT` (`dev`, the
default, or `commercial`), and optionally `LIVE_ACCESS_TTL_MS` (reuse membership answers for up to this
long; default 0 = check every event). The server refuses to start when `SUPABASE_URL` is not the project of
its environment (`src/config.ts`), names its environment in `ready` and `/healthz`, and refuses sessions
issued by another Supabase project, so a Dev account cannot sign in to the commercial server or back.

## Deploy (DigitalOcean droplet)

The droplet (tag "Orqestra", FRA1) runs two separate servers from the same code: **dev** for
Orqestra Dev (`orqestra-live`, 127.0.0.1:8787, `wss://201-79-3-175.sslip.io/v1/live`) and
**commercial** for the customer app (`orqestra-live-commercial`, 127.0.0.1:8789,
`wss://commercial.201-79-3-175.sslip.io/v1/live`), each a Docker container started by systemd with its own
env file, Supabase project, image repository and Caddy site. Caddy terminates TLS with automatic Let's
Encrypt certificates; ufw allows only 22, 80 and 443. No secrets are involved: the containers get only
public Supabase values.

A push to main that changes the server deploys dev; commercial is deployed, rolled back or checked by
hand from the workflow (`.github/workflows/live-server-deploy.yml`, inputs target and action). CI's deploy
keys belong to unprivileged users that can only ask a trusted root tool to deploy, roll back or report
on their own environment; nothing from the upload runs on the host. Setup, the security model, what a
key can still do, and how to restore each environment are in [deploy/README.md](deploy/README.md).

The first setup of a fresh droplet (Docker, Caddy, ufw, the dev unit) is `deploy/setup-server.sh`; the
second environment and the restricted deploy path are added with `deploy/setup-environments.sh`. The
droplet has weekly DigitalOcean backups.

## Tests

`npm test` runs `src/server.test.ts` (real sockets, the real Supabase verifier against a stand-in
Supabase over HTTP), `src/live-sync.e2e.test.mjs` (the desktop client against this server, with a
TCP proxy that simulates a network outage), `src/live-work.e2e.test.mjs` (phase 2: two desktop apps'
publisher and store, wired as in the app, exchanging agent status, activity and checklist changes,
with an outage, an outsider and a removed member), `src/protocol.test.ts`, `src/environments.test.ts`
(dev and commercial servers side by side: configuration checks, and accounts of one refused by the other)
and `src/deploy-tools.test.ts` (the droplet's deploy tool in a sandbox, Linux only).

## Roadmap and status

Status words: *implemented* (code in the repository), *verified locally* (automated tests on this
Windows computer against a stand-in Supabase), *verified live* (run against the deployed service and
the real Supabase project, with who, where and when).

- **Phase 1, Live Event Server:** implemented, verified locally (2026-12-02). Deployed on the
  droplet at the test address `wss://201-79-3-175.sslip.io` (sslip.io: test only; production needs
  `live.<domain>`). Verified live (2026-12-02, one Windows computer, two app profiles, two real
  test accounts): `/healthz`, TLS, forged token refused by the real Supabase, both accounts
  connected and exchanged test events in both directions; when the service was restarted for the
  phase 2 deploy, both apps reconnected and authenticated again by themselves. **Not yet verified
  live:** reconnect after a real network outage (the attempt did not reach the apps), timing of
  revoked membership and of sign-out, and an outside account being refused.
- **Phase 2, agents, activity and checklist:** implemented, verified locally (2026-12-02: protocol,
  server, desktop unit tests and an end-to-end test of two apps against the real server, including
  an outage, an outsider and a removed member). Deployed on the droplet (2026-12-02, image
  `orqestra-live:p2-202612021855`; the phase 1 image is kept for `--rollback`): `/healthz`, TLS and
  a forged token refused by the real Supabase checked from outside. **Not yet verified live** with
  two real accounts on two computers running a phase 2 build of the app.
- **Phase 3, Manager Bridge (shared task register, atomic reservations, overlap check, conflict
  handling):** implemented, verified locally (2026-12-03, one Windows computer): the migration
  `supabase/migrations/20261203122145_live_sync_task_registry.sql` applied with every earlier migration to
  a local PostgreSQL 18 (`supabase/tests/local/task-registry.local.mjs`: 47 checks, including two psql
  sessions racing for the same file in 20 rounds with exactly one winner each time), two Managers' app code
  (`TaskRegistryClient` and `ReservationCoordinator`) against that database
  (`apps/desktop/src/main/teams/two-managers.pg.test.ts`, 8 scenarios), and unit tests. It needs **no change
  to this server**: the register lives in Supabase, changes are announced on the existing private briefs
  topic, and a blocked start shows in the phase 2 activity feed as a `task_blocked` activity. Applied to the
  production Supabase project on 2026-12-03 (migration version `20261203122145`, with the user's approval);
  checked there: row-level security on, members may only read the register, no write privileges for
  signed-in users, nothing callable without signing in, lease tokens still unreadable, and no new security
  advisor findings beyond the project's usual pattern of signed-in RPC functions. **Not yet verified live**
  with two real accounts on two computers running a phase 3 build of the app. Details: "Live Sync phase 3" in `docs/teams-setup.md`.
- **Phase 4, file sync and Live Preview:** not started.
- **Phase 5, GitHub publishing:** not started.
