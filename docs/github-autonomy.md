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

## Rules the broker enforces

- The checkout's `origin` must be the linked repository (`owner/name` on github.com).
- The work happens in a separate `git worktree` under `userData/github-worktrees`, so the person's checkout,
  its current branch and its uncommitted files are never touched.
- Refused paths: `.github/workflows/**`, `.git/**`, secret files (`.env`, keys, credentials) and any path that is not a
  plain relative path inside the run folder. At most 200 files and 5 MB per commit.
- Before a commit, the staged diff is scanned for common key formats (Anthropic, OpenAI, GitHub, AWS, private keys).
  A hit unstages everything and reports the file and the kind of key, never the value.
- Every step (branch, commit, push, open_pr) is logged with its decision.
- `gh` and `git` run with the person's own sign-in (`gh auth`). The app never reads or stores a token.

## Not yet tested

- A real push and pull request against github.com. The tests use a real git repository with a bare remote and a fake `gh`.
  A real test needs a private test repository, which is created only after Philip approves it.

## CLI integration (coordinate with Edwin)

The broker is a plain class in the main process. To let a command-line client (for example `orqestra say`)
publish the same way, the proposal is:

1. The CLI never runs `git push` or `gh pr create` itself. It asks the desktop app's broker over a local channel:
   a named pipe on Windows (`\\.\pipe\orqestra-<user>`) or a Unix socket in `userData` elsewhere. The channel accepts only
   `{ projectId, runId, action: "approve" }` from the same user.
2. The level and the approved repository stay in the desktop app's `github-autonomy.json`. The CLI only reads them.
3. If the desktop app is not running, the CLI shows the branch name and tells the person to open the app to publish it.

None of this is built yet. It waits for Edwin's view on the channel and the message format.
