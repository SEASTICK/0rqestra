# The Orqestra Tool Engine

The Tool Engine lets an API model work in a project folder the way Claude Code and Codex do with their own tools:
reading, searching, writing and editing files, running commands and tests, using git and GitHub, reading web pages,
splitting the work among several agents, getting it reviewed, and iterating until it is done or a limit is reached.
It is what makes **Orqestra AI** (the customer app's built-in AI, docs/orqestra-ai.md) and a person's **own API
connection** able to build things, without a Claude Code or Codex subscription.

**Status (2026-12-04): built and tested with a scripted fake AI and real temporary folders. Not tried with a real
model.** Orqestra Dev is unchanged: Claude Code and Codex still do their own direct work.

Code: `apps/desktop/src/main/tool-engine/`.

| File | What it does |
|---|---|
| `standard.ts` | Orqestra's own tool standard: tools, tool calls, messages and usage, and how they map to OpenAI Chat Completions and Anthropic Messages. Another provider joins by adding one client. |
| `clients.ts` | The clients: Chat Completions (OpenAI, Orqestra AI's gateway, every OpenAI-compatible connection) and Anthropic's Messages API (a connection to api.anthropic.com). |
| `guard.ts` | The folder guard. |
| `areas.ts` | Areas and versions, so agents working at the same time never overwrite each other. |
| `permissions.ts` | What agents may do, which commands need the person's approval, and running commands without keys. |
| `tools.ts` | The tools. |
| `router.ts` | The model and reasoning level per agent. |
| `budget.ts` | The run's limits, and usage per agent and task. |
| `engine.ts` | The lead agent, subtasks, reviews and the loop. |
| `direct.ts` | Work directly in the chat with the engine. |
| `approvals.ts` | Who answers approval questions (a dialog in the window, main.ts). |

## When it is used

In a project chat with **Work directly** on:

- the person picked Orqestra AI or one of their own API connections, or
- the person chose **Auto** and neither Claude Code nor Codex can work directly, and Orqestra AI is on.

Claude Code and Codex keep doing direct work with their own tools when they are connected. The chat shows the
engine's steps the same way ("Wrote `src/app.js` · Builder 1"), and the app adds the list of changed files at the end.

## A run

1. **The lead** (on the cheapest model expected to be good enough for the task, or the model the person chose; see
   [routing.md](routing.md)) looks at the folder and plans.
2. For a small change it works itself. For larger work it **delegates** subtasks, each with clear instructions and
   its own files or folders (its *area*). Independent subtasks run at the same time (at most 4 agents at once). The
   number of agents follows the task's size (2, 5 or up to 12), and the last place is kept for a reviewer.
3. It waits for the subtasks, puts the parts together, **runs the tests** and fixes what fails.
4. It asks for a **review**: a reviewer on another model than the lead reads the files, runs the tests and approves
   or lists the problems. The lead fixes them and can ask again.
5. It ends with **finish**: what was done, what was checked and how, and what is not done or not checked.

## Tools

| Tool | Needs | Notes |
|---|---|---|
| `list_files`, `read_file`, `search_files` | — | Inside the folder; skips `node_modules`, `.git`, build output and secrets. |
| `write_file`, `edit_file` | write | Only in the agent's area; an existing file only after reading it, and only if nobody changed it since. |
| `delete_file` | write | A file the agent created in this run at once; any other file after the person approves. |
| `run_command`, `run_tests` | Run commands | In the folder, without keys in the environment, with a time limit. `run_tests` finds the usual test command and sums up the result. |
| `install_dependencies` | Run commands | Always asks the person. |
| `git` | — (writes: write) | status, diff, log, init, add, commit, create_branch (lead only), push (asks the person). Run without a shell. |
| `github` | Run commands | View a pull request, its checks or an issue; creating a pull request asks the person. Through the person's own `gh` sign-in. |
| `browse` | Browser | Reads a page as text. Documentation sites on a short list are read at once; any other site, and anything on this computer or the local network, asks the person. Redirects are checked one by one. |
| `delegate`, `wait_for_agents`, `request_review` | lead only | Subtasks and reviews. |
| `finish` | — | Ends the agent's work. |

## Safety

- **Only the project folder.** Every path is relative to the folder. `..`, absolute paths outside it and links that
  lead out are refused; nothing is ever written through a link; the folder itself may not be a link.
- **No secrets.** `.env` files (not `.env.example`), keys, certificates, `.npmrc`, `.netrc`, credentials files and
  folders like `.ssh` and `.aws` are never read or written. `.git` is changed only through the git tool.
- **Commands** run only with **Run commands** on, and **in a sandbox** (`isolation.ts`):
  - macOS: `sandbox-exec`. Writes only in the project folder and the command's own home folder (its temporary folder
    is in there too); nothing in the home folder can be read except the project and installed developer tools (nvm,
    volta, pyenv, cargo, ..., and program folders on PATH that are in the home folder, never `.ssh`, `.config` and the
    like). Only the fact that a folder exists can be seen, not what is in it. No network.
  - Linux: bubblewrap. The same, plus its own processes and network: the home folder is replaced by an empty one with
    only the developer tools put back read-only, `/tmp` is empty, and other processes are not visible.
  - Windows (or where neither works): Docker, if Docker Desktop is installed, running Linux containers: a locked
    container (no capabilities, no new privileges, at most 2 GB and 512 processes) that sees only the project folder.
  - Every command gets its own empty home folder, and environment variables that look like keys are removed.
  - **Network only after approval.** Installing packages, pushing or publishing, and commands that use the network
    each need the person's approval in a dialog (default no), and only those get network access in the sandbox.
    Some commands are never run (sudo, `rm -rf /`, piping a download into a shell, printing the environment).
  - **The customer app runs no command without a sandbox.** Agents are told why, and can still read and write files.
    Orqestra Dev uses the sandbox when there is one and otherwise runs commands as before (as the person).
  - git and gh (fixed programs with fixed arguments) are not run in the sandbox: pushing needs the person's own sign-in.
- **No approver means no.** Without a window, or in tests, every approval is refused.
- **What the sandbox does not cover:** system folders can still be read (not written) on macOS and Linux, and on macOS
  other temporary folders can be read too (not written). `sandbox-exec` is deprecated by Apple, though it still works. On Windows
  without Docker there is no sandbox yet, so the customer app runs no commands there. A built-in Windows sandbox
  (AppContainer, or a small Linux VM through WSL) is the next step for Windows customers.

## Agents working at the same time

- **Areas.** Each subtask gets files or folders of its own. Two agents working at the same time may not have
  overlapping areas, and while a subtask works, nobody else (the lead included) writes in its area.
- **Versions.** An existing file is changed only by an agent that read it, and only if its content is still what
  the agent read (by hash). A change made meanwhile by another agent, or by the person, is never lost: the agent is
  told to read the file again.
- Writes go to a temporary file first and are then renamed into place.

## Models

The router (`router.ts`, on the shared router in `intelligent-routing.ts`) chooses per agent among the models that
**can use tools**: Orqestra AI lists what each model can do, the reasoning levels it takes and what it costs
(`GET /models`, `orqestra`). Each agent gets the cheapest model and level expected to be good enough. The level is
sent as chosen (medium stays medium). The reviewer goes on another model than the agents that wrote the work. After a
test fails following a change, the agent escalates to more reasoning or another model, the cheapest that is good
enough. Encrypted reasoning goes back only to the model that wrote it. Details and real test results:
[routing.md](routing.md). For a person's own connection, its listed models are used, and the person's chosen model
leads.

## Limits and cost

Each run has limits (`budget.ts`, `DEFAULT_LIMITS`): 200 model turns, 6 million tokens, 60 minutes, and for Orqestra AI
**2 USD** of credits. When one is reached, every agent stops after its current step and the chat says where it was.
The person's own monthly cap and a shared project budget still apply on the server (docs/orqestra-ai.md).

The money and token limits are **real caps, also with agents working at the same time**:

- **In the app:** before each model turn, the turn's most is reserved: the input (estimated on the high side, about
  three characters a token) and the largest output it may ask for, at the model's listed price. Turns still running
  count as spent. The turn's output is cut to what is left; with less than 1,000 tokens' worth left, the agent stops
  at the limit. A turn that reports no usage counts as if it used all it reserved.
- **On the server (Orqestra AI):** every request of the run carries the run's id and cap (`metadata.run_id`,
  `metadata.run_budget_micros`). The gateway refuses a request with `run_budget` when what the run has held and been
  charged, plus this request's hold, would go over the cap. That check runs under the person's account lock, like
  every other reservation, so it is exact even for requests sent at the same moment
  (migration `20261205090000_ai_gateway_run_cap.sql`).

Every model turn is recorded per agent and task: through Orqestra AI the gateway stores it with `metadata.agent` and
`metadata.task`, and the app counts turns, tokens and the charged amount. The chat's answer ends with **who worked on
it** and what each agent cost. A turn that reported no usage marks the totals as incomplete; usage the gateway had to
estimate is marked as estimated.

## Tested

`tool-engine.test.ts` (19) and `orqestra-ai-direct.test.ts` (3), with a scripted fake AI and real temporary folders:

- the guard (paths outside, links, secrets), areas and versions, command classes and the environment without keys;
- the router, both tool formats, both clients, and error kinds (budget, sign-in, server error);
- a full run: the lead writes a file, starts two subtasks at the same time in separate areas (an overlapping third is
  refused, a write outside an area is refused), waits, installs after approval, runs the tests, gets a review on
  another model (the reviewer cannot write), and finishes, with usage counted per agent and task;
- refusals: no approval, Run commands off, a command that is never run; the run's budget; a provider refusal; Stop;
- Orqestra AI's adapter working directly through a fake gateway, and a person's own connection with its own key.

**Not tried:** a real model, a real gateway, and a large real project. CI runs the tests on Linux, macOS and Windows.

## The real end-to-end test (prepared, not run)

`apps/desktop/scripts/e2e-orqestra-ai.mjs` is the test of the whole thing as a customer sees it: a fresh test user with
no AI accounts of their own signs in, and Orqestra AI builds a small to-do app with tests from an empty folder, with
several agents. The request names the interface of the logic module (`src/todos.js` with `addTodo`, `toggleTodo`,
`removeTodo` and `remaining`).

The script then checks the result itself, on a separate copy and in the sandbox:

- the files are there, and the page uses the module;
- the agents' own tests pass (`npm test`);
- **Orqestra's acceptance tests pass** (`scripts/e2e/todos.acceptance.test.mjs`, 7 tests). The agents never see them:
  they are not in the folder during the run, and are copied into a separate copy only afterwards, so the agents
  cannot change them or write code just for them;
- more than one agent worked, and the run completed.

It prints the cost per agent and every approval question. Commands run as in the customer app: in a sandbox or not at
all. Installing packages is approved; everything else that would ask the person is refused.

It makes real, paid calls, so it never runs in CI. It needs a TEST Supabase project with the migrations and the
gateway deployed with provider keys, and a test user with a confirmed email; every value comes from environment
variables (see the top of the file). It sets the test user's own monthly cap first (`ORQESTRA_E2E_MAX_USD`, at most
5 USD) and refuses to run without `ORQESTRA_E2E_CONFIRM=yes`.

`ORQESTRA_E2E_CHECK_ONLY=<folder>` runs only the checks, without AI. Tried that way on a hand-written solution: all
checks pass; with one function changed to modify the list it is given, its own test still passes but the acceptance
tests fail (6 of 7), as they should.
