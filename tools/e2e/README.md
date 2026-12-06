# Two-user end-to-end test

Two instances of the real desktop app work together like two people on two computers. Each instance has its own
operating-system user, HOME, D-Bus session, unlocked keyring and `--user-data-dir`, and is signed in to its own test
account. Playwright's Electron support drives the windows; the steps hand off to each other through files in a shared
folder. User B's network is cut with an `iptables` rule that matches only B's user.

The GitHub workflow [e2e-dev.yml](../../.github/workflows/e2e-dev.yml) runs it against Orqestra Dev; setup is in
[docs/e2e-dev-setup.md](../../docs/e2e-dev-setup.md). It makes no AI calls.

## Files

| File | What it does |
|---|---|
| `run.sh <phase>` | Runs a phase with both instances (as root): `prepare`, `launch` (no accounts), `seed`, `pair`, `scenario` |
| `instance.sh` | One instance: HOME, D-Bus, keyring, virtual screen, then `drive.cjs` |
| `drive.cjs` | Launches the app and runs a step script; prints `CHECK PASS/FAIL` lines; email addresses never reach a log |
| `lib.cjs` | Hand-offs, the workspace folder from the app's link file, UI helpers |
| `steps/launch.cjs` | Without accounts: the window opens and the keyring works (also run on pull requests) |
| `steps/seed.cjs` | Password sign-in stored the way the app stores a session (the app itself signs in with an emailed code); gives the account a username if it has none |
| `steps/pair-*.cjs` | Friends (skipped when already), a new shared project with a Cloud workspace, invitation and joining |
| `steps/scenario-*.cjs` | Team chat, checklist, file sync, simultaneous edits, network cut and recovery |
| `separation.mjs` | A session from one environment is refused by the other environment's backend and Live Sync server |
| `report.mjs` | One table of all checks; a check that did not run counts as failed |
| `setup-e2e-dev.ps1` | Philip's one-time setup of the `e2e-dev` environment |

## Running it elsewhere

```bash
export E2E_DIR=/opt/orq-e2e E2E_APP="$PWD/apps/desktop" E2E_ELECTRON="$PWD/node_modules/electron/dist/electron"
export E2E_USER_A=orq-e2e-a E2E_USER_B=orq-e2e-b
# $E2E_DIR/creds/a.json and b.json: {"email": "...", "password": "...", "username": "..."}
sudo -E tools/e2e/run.sh prepare && sudo -E tools/e2e/run.sh seed && sudo -E tools/e2e/run.sh pair && sudo -E tools/e2e/run.sh scenario
node tools/e2e/report.mjs "$E2E_DIR" seed pair scenario
```

The backend is the one the built app uses (`apps/desktop/teams-config.json`). Behind a TLS-inspecting proxy, set
`E2E_PROXY` (the proxy address), `E2E_CA` (its CA bundle, imported into each instance's NSS store) and `E2E_CUT`
(an `iptables` match for B's traffic, for example `-p tcp -d 127.0.0.1 --dport <proxy port>`).
