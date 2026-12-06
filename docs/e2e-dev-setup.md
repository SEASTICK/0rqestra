# Two-user test against Orqestra Dev: setup

Track B of [e2e-two-user-plan.md](e2e-two-user-plan.md). Done once, about five minutes, on Philip's computer. After
that the test runs on GitHub's machines whenever it is started, with no AI calls and nothing that costs money.

## 1. Two test users in Orqestra Dev (Supabase dashboard)

In the Supabase dashboard, open the Orqestra Dev project (`wlwspolislzdkdqukdfd`), then **Authentication → Users →
Add user → Create new user**:

- **Email:** an address you can read, for example your own address with `+orq-e2e-a` before the `@`.
- **Password:** a new, long password (from your password manager). It is typed only into the dashboard and, in step 2,
  into the setup script.
- Tick **Auto Confirm User**.

Do the same for the second user (`+orq-e2e-b`). Nothing else in Dev changes: no tables, settings or migrations. The
test gives each account a username (`orq_e2e_a`, `orq_e2e_b`) the first time it runs, the same way the app does.

## 2. Run the setup script (PowerShell, in the repository folder)

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\e2e\setup-e2e-dev.ps1
```

It asks for the two email addresses and passwords (passwords are typed hidden), checks that both accounts can sign in
to Orqestra Dev, creates the GitHub environment `e2e-dev` (free), stores the four values as its secrets (straight to
GitHub, never on screen or in a file), and starts the test. It needs `gh` signed in as an admin of the repository.

## 3. The result

The test takes about 25 minutes. The result is the table at the bottom of the run's summary under
**Actions → Two-user test (Orqestra Dev)**; the logs are attached to the run for seven days (screenshots are not,
because the repository is public). Claude and Codex can read the result there.

To run it again later: **Actions → Two-user test (Orqestra Dev) → Run workflow**, and choose the branch to test.

## What a run leaves behind

Each run makes a shared project "E2E <date and time>" owned by test account A, with B as a member, a few small text
files in its Cloud workspace on the Dev Live Sync server, a few team chat messages and one checklist item. These are
ordinary data of the two test accounts. A and B stay friends between runs.

## What the test checks

| Phase | Checks |
|---|---|
| Launch | Both app instances open their window as two separate users, and Electron can use the system keyring |
| Separation | A Dev session works on the Dev Live Sync server, and is refused by the commercial backend and the commercial Live Sync server |
| Sign-in | Both accounts sign in and their sessions are stored encrypted with the system keyring |
| Pairing | Friends, a new shared project with a Cloud workspace, invitation, "Accept & Join Project" |
| Together | Live Sync connected on both after a restart; team chat both ways; a checklist item for B that B starts and A sees in progress; file sync both ways; different files at the same time; the same file at the same time without a silent overwrite; B's network cut: B shows "Reconnecting…", A sees B offline, then both recover, B gets the missed chat message once and the file written meanwhile |

How the test is built is in [tools/e2e/README.md](../tools/e2e/README.md).
