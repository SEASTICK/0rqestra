# Plan: one conversation from a quick question to a full project, and work that starts by itself

Status: **plan for review. No code in this plan has been written.** Nothing here is merged to `main` before 0.2.2 is
published (the release-candidate rule). It changes no database and creates no paid resource.

Philip's two requests, in short:

1. **One workspace.** A person starts with a question and can carry on in the same conversation to analysis, files, the
   AI team, a GitHub repository and other people, without choosing between "chat" and "project" and without
   starting over. No ordinary question is refused with "create a project first". Everything is private by default.
2. **Work starts at once.** No Start button and no plan approval by default. Orqestra answers simple questions
   directly, and plans, starts, delegates, reviews and repairs larger work by itself. It stops to ask only when
   essential information is missing, a new permission is needed, an action is sensitive or irreversible, or an
   approved budget is reached. Manual plan approval stays as an option.

The plan builds on what exists, including Edwin's Universal Workspace and folder work (virtual-folder phases 1–7),
the Lightweight Manager (manager phases 1–8) and multiplayer. It adds no parallel system for anything that exists.

## 1. What exists today (inventory)

| Area | Today (file) | What it means for this plan |
|---|---|---|
| "Ask anything" | A special project with id `general` and only a Manager node (`ui/chats.mjs` `ensureGeneral`, `isGeneral`). The window hides the tree and team features for it (`App.jsx`, `general` checks, about 20 places). | The split between chat and project is a window decision on one project id, not two systems. |
| Conversations | A project holds several conversations (`chats.mjs`: `chats[]`, `chatId`, `messages`). Team, memory and files belong to the project. | A conversation can already live in any project. Moving one is a data move, not a new model. |
| Refusal | `ASK_ANYTHING_BLOCKER` in `main/manager-role.ts`, used in `chat-service.ts`: in Ask anything, when the person has a team in *any* project, specialist work (code, analysis, review, research) is refused with "ask in a project". | This is the refusal Philip wants gone. Its cause is that the strict Manager role is decided across all projects (`hasAgentTeam(projects)`), not for the conversation at hand. |
| Projects and folders | Universal Workspace (`main/workspace/*`, Edwin): every project has an app folder (`userData/projects/<id>/workspace`) that always exists, and optional places (local, GitHub, remote, Cloud, network). Registry on this computer only. | A conversation that needs files does not need a folder chosen first: the app folder is there. Privacy holds because nothing leaves the computer until the person links a place or shares. |
| Lead and routing | `lead.ts` `chooseLead`, `intelligent-routing.ts` `assessTask`, `IntelligentRouter.choose`, `isQuick`, the hybrid cheap judge for uncertain cases. The Lead plans; a simpler message goes to the cheapest sufficient model. | The "simplest sufficient" step already exists for a single reply. Escalation to tools and a team is the missing part. |
| Plans | The Manager writes `<orqestra-plan-request>`, the window asks the Planner, the plan card shows **Start**. `project.autoStart` (per project, off by default) starts it without a click (`App.jsx` ~711). Shared projects auto-start only when coordination found no overlap. | Auto-start exists and is tested. Turning it on by default is small; the risk is in what happens after the start (below). |
| Deterministic coordination | Edwin's `team/orchestration.ts`: `blockerDisposition` (routine, person or Manager), `failureAction`, `mayAttempt`, `DecisionLog`; the Manager is asked once per unresolved blocker. Question cards from agents (phase 6). | This is where automatic recovery belongs. No new coordinator is needed. |
| Recovery | Backups per agent (`backup.ts`), retries, `recovery.ts`, re-planning by a button ("Ask the Manager to fix it", `replanMessage`). | The padel test showed the gaps: a plan the team could not do, and a re-plan that dropped the front end, admin view and README. |
| Stop and approvals | Run stop (`team-ipc.ts`), access approvals (`main/access/*`), hard run budget (reservation and server cap), command classification (`tool-engine/permissions.ts`). | All stop conditions Philip lists already have a mechanism. "Pause" does not exist yet. |
| Multiplayer | Shared projects, Live Sync, Manager Bridge, reservations with lease, shared tasks (manager phase 8, virtual-folder phase 7). | Sharing a conversation means turning it into a shared project through the existing invitation flow. |

Edwin's branch `universal-workspace-fas-4-6` is fully merged into `main` (0 commits ahead), so this plan builds on
`main` as it is.

## 2. The model: a conversation that grows

**Recommendation: the project stays the one unit of work. A conversation that needs more than answers becomes a
project in place.** No new "workspace" entity and no change to how projects are stored.

- **Light conversation.** A new chat starts light: private, on this computer, a Manager and nothing else visible. It
  is what "Ask anything" conversations are today. Simple and advanced questions, uploads, visual answers (charts,
  3D, math) and analysis are all answered here, never refused.
- **Promotion, by itself.** The first time the conversation needs something that belongs to a project, Orqestra turns
  it into a project in place: same conversation, same history, same attachments. Triggers (all decided by code):
  - files must be written (direct work or a team run);
  - the team is needed (a plan is made);
  - the person adds a folder or a GitHub repository, invites someone, or names the conversation as a project.

  The person sees one short line in the chat ("This conversation is now a project: files are kept in its own
  private folder") and the conversation moves from the chat list to the project list. They click nothing.
- **Private by default.** A promoted project is local and private exactly like a new project today. Sharing, Cloud
  sync, GitHub actions, commands and file access keep their existing permissions and approvals.

Why not one new combined entity: it would mean migrating every stored project and conversation, every main-process
store keyed by project id (attachments, access, change ledger, decisions, team checkpoints, registry, canvas, docs)
and the Live Sync protocol, for no gain the person can see. Promotion touches only the conversation that grows.

### What promotion does, technically

1. The window creates a project (new id, name from the conversation title, `kind` unchanged) with the default team
   behaviour it gets today, and moves the conversation's `messages`, title and pins into it. The conversation keeps
   its id.
2. A new main-process call `workspace:adopt(fromProjectId, chatId, toProjectId)` moves what the main process keeps for
   that conversation: attachments, the routing Lead, saved decisions and memory facts the conversation added. It is one
   function with a test per store, and it copies before it deletes, so a crash leaves both copies, never none.
3. The registry gives the new project its app folder (Universal Workspace, already automatic).
4. A reply that is streaming finishes first; promotion waits for it (the window already blocks switching chats while
   a reply runs).

Existing Ask anything conversations stay where they are and are promoted the same way when they grow. Nothing is
migrated in advance.

### The refusal goes

`ASK_ANYTHING_BLOCKER` is removed. The strict Manager role is decided for the conversation at hand: a light
conversation has no team, so its Manager answers with the model the router picks, including code, analysis, review and
research. When the work needs files or a team, the conversation is promoted and the strict role applies there, as
today.

## 3. Automatic escalation: the simplest sufficient step first

Each message goes up a ladder, decided by code from facts already computed. AI judgement is used only where it is
today (the cheap judge for uncertain assessments, the Manager for decision points).

| Step | When (deterministic signal) | What happens | Exists |
|---|---|---|---|
| 1. Quick answer | `isQuick`, low `requiredQuality` | Cheapest sufficient model | yes |
| 2. Strong answer | `assessTask` needs strong reasoning | Router picks a reasoning model and effort | yes |
| 3. Visual answer | chart, graph, 3D, math asked for | Visual blocks drawn in the chat | yes |
| 4. Tools and files | `isSpecialistWork` plus a write or run request, or attachments to work on | Promotion, then direct work by a qualified agent in the app folder, within the access settings | partly (direct work exists, needs a project) |
| 5. Team | Several deliverables, `wantsTeam`, or the Manager writes a plan request | Promotion if needed, team set up from connected tools (`autoTeam`), plan made and **started at once** | partly (start needs a click) |
| 6. Sub-agents and review | Inside a run, as today | Runner, sub-agents (depth 2, at most 12), independent reviewer | yes |

Rules:

- A step is never skipped downward by a guess: the ladder goes up only when a signal says so, and a reply at a lower
  step can still end with the Manager asking for the team (the plan request), which moves it up.
- A step that needs a permission the person has not given stops and asks (see 4.2). It does not grant itself anything.
- A step is never used when it is over budget; the person is asked first.

## 4. Work starts by itself

### 4.1 Auto-start by default

- **New default: plans start at once.** The plan card stays, as information: tasks, agents and models, live status,
  with **Pause** and **Stop** on it. There is no Start button unless manual approval is on.
- **Option: "Confirm plans before they start"** in Settings → AI (off by default), with the existing per-project
  checkbox kept as an override. Stored values: a project whose `autoStart` was never set follows the new default; one
  that was explicitly set keeps its setting.
- **Shared projects:** auto-start as today when coordination finds no overlap. An overlap with a teammate's work is a
  real conflict and stays a stop-and-ask.
- **Cost guard:** before an automatic start the run's budget reservation is made as today. When the estimate is above
  the project's budget or the remaining credits (Commercial), or above a run limit the person set, the plan waits
  with one question: "This needs about X. Start?". Dev subscription runs count against the existing usage limits.

### 4.2 When Orqestra stops and asks (the only cases)

| Case | Mechanism (existing) |
|---|---|
| Essential information is missing and an assumption is not reasonable | Manager or agent question card (phase 6). Prompts change to: make reasonable assumptions, state them in the reply, ask only when the work would otherwise be wrong. |
| A new permission is needed | Access approvals (folder, write, commands, network, push), the GitHub broker's autonomy levels (GitHub plan) |
| Sensitive or irreversible action | Command classification `never`/`push`, merge to main, repo creation, visibility, deletion: always approval |
| An approved budget is reached | Run reservation and server cap stop the run; the card offers "Continue with X more" |
| A teammate's work overlaps (shared project) | Coordination register |

Everything else is handled without the person: retries, a backup model or agent, re-planning, review loops.

### 4.3 Pause, stop and follow

- **Stop** exists. **Pause** is new: the runner starts no new task, running tasks finish their current step and are
  checkpointed (`checkpoint.ts`), and **Resume** continues from the checkpoint. Deterministic, no model call.
- The tree and the plan card already follow the run live; Pause and Stop sit on the card and on the running tree node.

### 4.4 Autonomous recovery that keeps every requirement

This depends on the padel fixes (branch `claude/padel-fixes`), which are the foundation for unattended runs:

1. **Plans the team can do.** Done on the branch: database tasks no longer need a capability no role has, and a plan is
   fitted to the team before start (`fitPlanToTeam`), with a visible notice.
2. **Requirements are kept.** The original request is broken into a requirement list when the plan is made (the
   deliverables and acceptance points the plan already names). A re-plan must cover every requirement not yet met;
   code checks the new plan and adds back any it dropped, with a note. A run that ends with requirements unmet is
   reported as **partly done**, listing what is missing, never as done.
3. **Automatic re-planning.** When a run ends with failed or blocked tasks that `orchestration.ts` classifies as
   recoverable (a missing file, a failed test, a provider error, an agent that could not do the task), the window sends
   the re-plan by itself, once per blocker fingerprint (`DecisionLog` already prevents asking twice), with another model
   or agent where the router has one. Limits: at most 2 automatic re-plans per run and never past the run's budget.
   After that the person gets one card with what was tried.

## 5. The interface (current design kept)

- **Sidebar:** unchanged look. "New chat" makes a light conversation. Conversations are listed under chats; a promoted
  one moves to the projects list with its name. No mode switch anywhere.
- **Tree and project panel:** always reachable. For a light conversation the panel stays folded to the existing "Show
  Tree" edge button (the Manager alone), so a simple question uses the full width. It opens by itself when the
  conversation is promoted to team work; the person can fold it again. The three views (Circle, Row, classic) stay.
- **Start page:** the hero (logo, greeting, input) is the start of every new conversation, as today.
- **Plan card:** Start is removed by default; Pause, Stop and the live status are added. The "Start automatically"
  checkbox becomes "Confirm before start" (inverted) in projects where the person wants it.

## 6. Collaboration, GitHub and multiplayer from the conversation

- **Invite someone** in a conversation: promotion, then the existing Share/Access flow (Cloud workspace, invitation,
  Accept & Join). The project is private until then.
- **Connect a GitHub repository:** promotion, then a GitHub place in the registry. Agent actions on GitHub go through the
  broker and autonomy levels in the GitHub plan (`docs/github-agents-plan.md`, to be written), never through the
  person's credentials in an agent's environment.
- **Multiplayer coordination** (reservations, Manager Bridge, Live Sync, shared tasks) works unchanged, because a promoted
  conversation is a normal project.

## 7. Order of work

Each step is a separate PR with tests and is useful on its own. None is merged before 0.2.2 is published.

| # | Step | Size | Depends on |
|---|---|---|---|
| 0 | Padel fixes: plan fitted to team (done), requirements kept on re-plan, partial runs reported as partial, automatic bounded re-plan | M | — |
| 1 | Auto-start by default, "Confirm plans before they start" setting, cost guard before an automatic start | S | 0 |
| 2 | Pause and resume in the runner, Pause/Stop on the plan card and tree | M | — |
| 3 | Remove the Ask anything refusal: strict role per conversation, light conversations answer specialist work | S | — |
| 4 | Promotion in place (`workspace:adopt`, window move, sidebar), triggered by files, team, folder, repo, invite | L | 3 |
| 5 | Escalation steps 4–5 from a light conversation (direct work and team runs after promotion), panel opens by itself | M | 1, 4 |
| 6 | Prompts: reasonable assumptions instead of questions; the four stop cases only | S | 1 |
| 7 | Real verification in Dev and Commercial (section 8) | M | all |

## 8. Verification

- **Automatic tests:** a test per promotion store (copy before delete, crash in between), the escalation ladder signals,
  auto-start and the confirm option (including stored `autoStart` values), pause and resume, requirement carry-over, the
  re-plan limit, and that every existing project and conversation loads unchanged (old stored data as fixtures).
- **Electron e2e** (`tools/e2e`): one conversation from a question to a promoted project with a team run, with a mock
  provider in CI.
- **Real models, Dev:** on Philip's or Edwin's computer with Claude Code and Codex subscriptions (track C style): a
  quick question, a math/3D question, a code analysis in a light conversation, and the padel booking task started by
  one message with no click, run to a reviewed, passing result.
- **Real models, Commercial:** through the Orqestra AI gateway with the existing caps. Test account A has about
  0.07 USD left this month, which is not enough. **This needs Philip's approval of extra AI budget**; an estimate
  follows before any run.
- **Existing data:** a copy of a real `localStorage` and userData (Philip's, shared by him) is loaded by the new build to
  check that projects, conversations, history, permissions and shared projects are intact.

## 9. Decisions for Philip

1. Promotion in place (recommended) rather than a new combined entity.
2. Auto-start by default also in shared projects (recommended, with the overlap stop kept).
3. Limits for automatic recovery: at most 2 automatic re-plans per run, within the run budget (recommended).
4. Extra AI budget for the Commercial verification (an estimate will be given first).
5. Whether "Ask anything" keeps its name in the sidebar or becomes just "Chats".

## 10. What is not tested or not known yet

- Nothing in this plan is implemented except step 0's first part (on `claude/padel-fixes`).
- The padel run's logs are on Philip's computer and have not been read; the model-choice question (one model for four
  agents) is still a hypothesis.
- How much promotion costs in the window's render path with many projects has not been measured.
