# GitHub for agents: plan

Status: plan, for review by Philip and Edwin. Nothing here is built yet beyond what section 1 lists. It follows the
unified conversation plan (`docs/unified-conversation-plan.md`, §6) and the GitHub instructions Philip gave on
6 December 2026: connect GitHub in Settings, create and link repositories after approval, let agents do git work
autonomously through a broker with autonomy levels, make it work with multiplayer, show GitHub work in the tree, and
support both Dev and Commercial. A real end-to-end test against a private test repository closes it.

## 1. What exists today

| Piece | Where | What it does |
|---|---|---|
| `gh` client | `main/github/github.ts` | Finds `gh`, reads `gh auth status`, lists the person's repositories, clones one into a project, starts a release workflow on the person's click. Orqestra never reads a token (`gh auth token` is never called). |
| GitHub locations | `main/workspace/*` | A project can have a `github` location (linked or not) in the Universal Workspace registry; the team runner can read it through virtual resources and computer access. |
| From GitHub | `ui/GithubSetup.jsx`, `access-ipc.ts` (`github:*`) | New project from a repository: list, clone, set up the folder. |
| Teams | `main/teams/*` | Shared projects record a repository for the team; reservations and the task register coordinate who writes which files. |

What is missing: a way for agents to commit, branch, push and open pull requests without holding a credential; rules
for how far they may go; and showing that work.

## 2. Design: a broker, not a token

Agents never get a GitHub credential and never run `git push` or `gh` themselves. They ask the **GitHub broker** in the
main process, which checks the request against the project's autonomy level and its rules, runs it with the person's
own `gh`/git sign-in, and records it.

```
agent (Tool Engine / CLI tool)  --request-->  broker (main process)  --gh / git-->  GitHub
                                   ^ typed:      checks level, branch,
                                   commit,       paths, secrets, size;
                                   open_pr, …    logs; asks the person
                                                 when the level says so
```

Requests are typed, not shell strings: `status`, `branch(name)`, `commit(paths, message)`, `push(branch)`,
`open_pr(branch, title, body)`, `comment_pr(number, body)`, `read_pr(number)`, `read_checks(number)`. No `merge`,
`release`, `delete_branch`, force push, history rewrite, settings, secrets or collaborator changes exist in the
broker at all; those stay with a person on github.com.

### 2.1 Autonomy levels (per project, set in Settings → GitHub; default 1)

| Level | Name | Agents may, without asking |
|---|---|---|
| 0 | Off | Nothing; the repository is read-only for agents. |
| 1 | Ask first | Commit on a work branch. Pushing and opening a pull request ask the person once per run (one card in the chat). |
| 2 | Pull requests | Commit, push work branches and open or update pull requests; the person merges. |
| 3 | Trusted | Level 2, plus replying to review comments and re-running checks on their own pull requests. Never merges. |

Merging, releases and anything on the default branch always need the person. Dev and Commercial use the same levels;
Commercial starts at 1 and cannot go above 2 until Philip decides otherwise.

### 2.2 Security rules (all enforced in code, with a test each)

1. **No credential reaches an agent or a model.** The broker runs `gh`/git with the person's sign-in; agent
   environments are stripped of `GH_TOKEN`, `GITHUB_TOKEN` and git credential helpers, as the sandbox already does
   for API keys. No token is ever logged or put in a prompt.
2. **Only the linked repository.** The broker acts only on the repository linked to the project (owner/name checked
   against `git remote get-url origin` and the registry); a request naming another repository is refused.
3. **Work branches only.** Agents write only to branches named `orqestra/<run id>/<slug>`. The default branch and
   protected branches are refused before any command runs.
4. **No force, no rewrite.** `--force`, `--force-with-lease`, `reset`, `rebase` and `amend` are not in the broker.
5. **Secret check before every commit.** Staged changes are scanned (known key formats, `.env` files, private keys);
   a hit refuses the commit and names the file, never the value.
6. **Size and path limits.** At most 200 files and 5 MB per commit; nothing outside the project folder; no symbolic
   links out of it; no changes under `.github/workflows` without the person (workflows run with repository secrets).
7. **Approvals are the person's.** The broker never approves a pull request, a deployment or a release, and never
   posts "approve" in an issue.
8. **Everything is logged.** Each request, its decision and the resulting commit or pull request URL go to the run's
   log and the project's activity, visible in the tree.

## 3. In the app

- **Settings → GitHub:** connect (sign in with `gh auth login` in the browser, as today), see the account, choose the
  autonomy level per project, and "Create repository" (private by default, only after the person confirms the name
  and visibility; Orqestra never creates one on its own).
- **Linking:** a project links an existing repository or one created above; the link is stored in the workspace
  registry. A shared project records the repository for the team; each teammate uses their own sign-in.
- **The tree:** a run's branches, commits and pull requests appear as boxes under the agent that made them, with
  their check status; a click opens the pull request on github.com.
- **The chat:** Lead says it in plain words ("I opened a pull request with the booking API; checks are running"). At
  level 1, one quiet card asks to push and open the pull request.

## 4. Multiplayer

- Each teammate's agents push to their own work branches; the Teams reservation of files still decides who writes
  what, and the task register records the branch and pull request of each task.
- Two teammates never push to the same branch: the branch name carries the run id.
- A pull request is visible to the whole shared project in the tree; only its author's team updates it.

## 5. Order of work

1. Broker core with the typed requests and every rule in 2.2, against a fake `gh` (`fake-gh.mjs` exists) — unit tests.
2. Tool Engine and team runner: the agents' git tools call the broker; CLI agents (Claude Code, Codex) get the same
   through a small command the broker exposes, with their own git credentials removed from their environment.
3. Settings → GitHub (level per project, create repository with confirmation).
4. Tree boxes and activity entries for branches, commits and pull requests.
5. Multiplayer: branch and pull request in the task register.
6. Real end-to-end test (below).

## 6. Verification

- Unit tests for every rule in 2.2 (each refusal), each level, and the log.
- Electron e2e with the fake `gh`: a run at level 2 ends with a pull request box in the tree.
- **Real test:** a private test repository under Philip's account (created by Philip, or by the app after his
  approval), level 2, the padel task: the team commits on a work branch, opens a pull request, checks run; Philip
  merges by hand. Run once in Dev (Philip's or Edwin's computer, subscriptions) and once in Commercial (Orqestra AI,
  within the existing caps). Nothing is merged or released by the test itself.

## 7. Needs a decision

- Philip: the default level per flavor (proposed: 1 in both, Commercial capped at 2).
- Philip: a private test repository for the real test, and which account owns it.
- Edwin: how CLI agents should reach the broker on Windows (named pipe or a local command).
