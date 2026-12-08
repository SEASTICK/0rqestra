# GitHub: how the team publishes its work

When a project is linked to a GitHub repository (Workspace → a `github` location with a local checkout), a
finished team run can be published there. The main process does all of it through one broker
(`apps/desktop/src/main/github/broker.ts`). Agents never get a git or `gh` command of their own.

## Levels (per project, stored on this computer in `github-autonomy.json`)

| Level | Name | What happens after a run that finished with every part done |
|---|---|---|
| 0 | Off | Nothing. The team never writes to GitHub. |
| 1 | Ask first (default) | The files are committed on the run's own branch `orqestra/<runId>/<goal-slug>`. The chat asks once; on yes, the branch is pushed and a pull request opens. |
| 2 | Open pull requests | Same as level 1, without the question. Only for the repository the person approved in the confirmation. For any other repository the level is 1. |

Nothing is ever merged, force-pushed, or pushed to the default branch. The person reviews and merges every
pull request.

## A new repository from the chat

When the person writes something like "Build a booking platform and create a GitHub repo for me", the app reads
the request without an AI call (`ui/github-intent.mjs`). It then shows a card in the chat with a suggested name.
The card's name comes from what is being built, else from the project's name.

- Nothing is created until the person clicks **Create private repository**. Agents cannot create one.
- The repository is always private, on the account signed in to GitHub CLI, with a README. The README gives it a
  first commit for the work branches.
- The app clones it into the folder for repositories and grants it to the project with changes allowed. It is
  linked as the project's repository.
- The Manager is told that the card exists, so it plans the work as usual. Once the repository exists, the Manager
  is told it was created.
- The team starts at once. When a run finishes, its work goes to the repository by the project's level.

## Rules the broker enforces

- Every fetch URL and every push URL of `origin` must be the linked repository (`owner/name` on github.com).
  The URLs are read as git resolves them (`pushurl`, `insteadOf`, `pushInsteadOf`), and checked again right
  before the push. A push may use only https or ssh, and no hooks run.
- The work happens in a separate `git worktree` under `userData/github-worktrees`, so the person's checkout,
  its current branch and its uncommitted files are never touched.
- Refused paths: `.github/workflows/**`, `.git/**`, secret files (`.env`, keys, credentials) and any path that is not a
  plain relative path inside the run folder. At most 200 files and 5 MB per commit.
- No file is written through a link in any folder between the work tree and the file. A file standing where a
  folder should be is refused too.
- Two secret scans run before a commit: one over every byte of each file (binary and UTF-16 included), and one
  over what git staged (`git diff --cached --text`). A hit, a failed scan or a cut-off scan stops the commit and
  unstages everything. The refusal names the file and the kind of key, never the value.
- Compressed files (zip, tar, gz, docx and the like) are refused, because their contents cannot be scanned.
- If anything other than the run's files is staged, the commit is stopped.
- Every step (branch, commit, push, open_pr) is logged with its decision.
- `gh` and `git` run with the person's own sign-in (`gh auth`). The app never reads or stores a token.

## Agents cannot go around the broker

| Path | What stops it |
|---|---|
| `run_command` (Orqestra AI) | Commands that push, open or change pull requests, create repositories, change remotes or credentials, or call `api.github.com` are always refused, never offered for approval (`github/agent-guard.ts`). |
| Every agent command | Runs without the person's GitHub sign-in: credential helpers cleared, ssh without keys or agent, an empty gh config, no prompts. In the sandbox, also an empty home folder and no network unless approved. |
| Orqestra AI's `git` and `github` tools | `git` cannot push. `github` only reads pull requests, checks and issues. |
| Claude Code, "work directly" with commands | Deny rules for push, gh writes, `git remote` and `git config`, and for reading gh, git credential and ssh files. It runs without the GitHub sign-in in its environment, and it is told to commit only. |
| Codex, "work directly" | Works with no network, so it can commit but not push. |

Known limit: Claude Code's "work directly" mode has no operating-system sandbox. A determined agent could still
find another way to reach GitHub there, for example a script that reads a token the deny rules do not name. Only
the GitHub sign-in being out of its environment, and the deny rules, stand in the way. Orqestra AI in the sandbox
and Codex are protected by the operating system as well.

## Not yet tested

- A real push, a real pull request and a real `gh repo create` against github.com. The tests use real git
  repositories with a bare remote standing in for GitHub, and a fake `gh`. The proposed test repository is
  `SEASTICK/orqestra-agent-test` (private). It is created only after Philip approves it.

## CLI integration (coordinate with Edwin)

The broker is a plain class in the main process. To let a command-line client (for example `orqestra say`)
publish the same way, the proposal is:

1. The CLI never runs `git push` or `gh pr create` itself. It asks the desktop app's broker over a local channel:
   a named pipe on Windows (`\\.\pipe\orqestra-<user>`) or a Unix socket in `userData` elsewhere. The channel accepts only
   `{ projectId, runId, action: "approve" }` from the same user.
2. The level and the approved repository stay in the desktop app's `github-autonomy.json`. The CLI only reads them.
3. If the desktop app is not running, the CLI shows the branch name and tells the person to open the app to publish it.

None of this is built yet. It waits for Edwin's view on the channel and the message format.
