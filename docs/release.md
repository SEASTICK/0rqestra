# Releasing 0rqestra

The model is the one used for Trader_go and Vinstly Desktop. 0rqestra is built for Windows
(x64) and macOS (universal: Apple Silicon and Intel), and both are listed in the same
`latest.json`.

**From the app:** in the 0rqestra project, **Publish release** on the Environment row starts the same workflow with
`gh`. When an approver (SEASTICK or edwinfighter42-star) starts it there and confirms, that counts as the approval
(`approved_by_starter`), so no approval issue is opened. Started any other way, or by someone else, the issue is still
required.

**One run, both apps, one version (from 0.1.55).** By default (`channel = both`) one run builds Orqestra Dev and the
customer app Orqestra from the same commit with the same version number, and publishes both after one approval. The
two apps stay separate in everything else: app id, install folder, data folder, backend and update feed (see the table
below). One app alone can still be released with `channel = stable` (Orqestra Dev) or `channel = commercial` (the
customer app), for example to fix only one of them.

**Nothing is published on push.** Everything is started by hand on GitHub:
**Actions → Publish 0rqestra release → Run workflow**. The workflow must be on `main` to be
started.

Status (2026-11-17):
- The release scripts and the app's update logic are covered by unit tests.
- The `stable` workflow has run: v0.1.0 and v0.1.1 are published, and the stable
  `latest.json` is live.
- The `test` channel has **not** been published yet (`/test/latest.json` does not exist).
- A Windows upgrade from version A to a newer version B was observed locally, using the
  same installer and update code with a local HTTPS feed and a throwaway signing key (not GitHub):
  background download with progress, signature check, refusal while a run was active, "Restart
  now", silent install, automatic restart, and saved projects and settings kept. A mis-signed
  file was refused and deleted. The same upgrade through GitHub's `test` channel has not been run.
- macOS: not verified (deferred).

## Where things are published

- **Installers and update files** (`.exe`, `.dmg`, `.zip`, `.sig`) are attached to this repository's
  GitHub releases: `vX.Y.Z` for stable, `test-vX.Y.Z` for test. They cannot live on the Pages
  branch, because a Git branch rejects files over 100 MB and the installers are larger.
- **`latest.json` and `downloads.html`**, the small files the installed apps and the download page
  read, are published to the `gh-pages` branch of `SEASTICK/0rqestra-realeases` (under `/test` for
  the test channel). They are written last, after every file they name answers.
- The `.exe`/`.dmg` links on the download page point to the release files in this repository.

## Channels

| Channel | What it does |
|---|---|
| `test` | Builds and publishes `/test/latest.json` on the update site. Creates a pre-release `test-vX.Y.Z` under Releases (not "Latest") and no `v` tag. Skips the approval. The test app is called **0rqestra Updater Test** and has its own package name and app id, so it installs to its own folder, keeps its own projects and settings, and only follows the test channel. |
| `both` (default) | Builds `stable` and `commercial` from the same commit with the same version, **pauses for one approval**, then publishes both, one after the other: Orqestra Dev as `stable` below, the customer app as `commercial`. The approval issue is "Godkänn vX.Y.Z av Orqestra Dev och Orqestra". Nothing is published before the approval. If publishing the first app fails, the second is not started. |
| `stable` | Orqestra Dev only. Builds, **pauses for approval**, publishes at the root of the update site, and creates a regular release tagged `vX.Y.Z`, shown as "Latest" on the repository page. Everyone who has the app receives the update. |
| `commercial` | The customer app only. Builds and publishes `/commercial/latest.json` and a pre-release `commercial-vX.Y.Z` (never "Latest"). Skips the approval. |

Each app's build is its own job and its own artifact (`desktop-windows-x64-stable`, `desktop-windows-x64-commercial`,
`desktop-macos-universal-…`). Before anything is published, the run refuses a version older than the one the app's feed
already offers, so a run that finishes late cannot move installed apps back.

## Two apps from one code base: Orqestra Dev and Orqestra

Decided by Philip (2026-12-03): one repository, two apps that can be installed and open at the same time.

| | Orqestra Dev | Orqestra (customer app) |
|---|---|---|
| Built by | `stable` (and `test`) | `commercial` |
| App id | `dev.orqestra.desktop` (unchanged) | `app.orqestra.desktop` |
| Install folder (Windows) | `%LOCALAPPDATA%\Programs\@0rqestradesktop` (from the package name) | `%LOCALAPPDATA%\Programs\@0rqestradesktop-commercial` |
| Program (Windows) | `0rqestra.exe` | `Orqestra.exe` |
| Shortcuts and uninstall entry (Windows) | "Orqestra Dev" (from 0.1.50; earlier "0rqestra") | "Orqestra" |
| Data folder | the one the app always had (`%APPDATA%\@0rqestra\desktop`), so projects, settings and sign-ins stay | its own (`%APPDATA%\@0rqestra\desktop-commercial`) |
| Updates | root of the update site (`/test` for test) | `/commercial` |
| `app-flavor.json` | `dev` (what the repository ships) | `commercial` (written by `prepare-release.mjs`) |
| Backend | `teams-config.json` | its own Supabase project, from the repository variables `COMMERCIAL_SUPABASE_URL` and `COMMERCIAL_SUPABASE_PUBLISHABLE_KEY`, or else `tools/releasing/commercial-backend.json` (now orqestra-commercial). **Never Dev's**: without them, or with Dev's project, the build stops, and the installed app refuses Dev's project from any setting |
| In the window | "Orqestra" with an orange **Dev** mark | "Orqestra" |

The install folder, program and data folder come from the package name and the product name, so Orqestra Dev keeps
them ("0rqestra"): changing those would move its data. Only the shortcuts, the uninstall entry and the window say
Orqestra Dev; the installer renames the old "0rqestra" shortcuts when it updates.

**Check it on Windows:** the workflow **Windows install check** (Actions → Run workflow) installs real installers on a
clean Windows machine: Orqestra Dev, then the customer app next to it, then an update of each. After every step it
checks the install folders, uninstall entries, programs, shortcuts, data folders, backends and update feeds, starts both
apps at once and reads each window's name and Dev mark, and checks that a file in Orqestra Dev's data folder is still
there. Each input is a release tag, or `run:<id>` for the installer a release run built before it is published.

**Build the customer app:** first set the repository variables `COMMERCIAL_SUPABASE_URL` and
`COMMERCIAL_SUPABASE_PUBLISHABLE_KEY` to the customer app's own Supabase project (Settings → Secrets and variables →
Actions → Variables); until then a commercial build stops at "Prepare". The normal release (`channel = both`) then builds it together with
Orqestra Dev. `channel = commercial` builds it alone; no approval is asked then (it is a pre-release tagged
`commercial-vX.Y.Z`, never "Latest"). Download its `.exe` from that pre-release and install it next to Dev.

Versions 0.1.48 to 0.1.54 of the customer app were released on their own, so Orqestra Dev and the customer app had
different numbers until then. Orqestra Dev 0.1.54 was built from the same commit as the customer app 0.1.54 (7b73a7b).

## How to release

1. **Prepare the version.** Leave the *version* field blank in Run workflow to get the previous
   version +1 (patch). Stable, test and commercial releases all count, so numbers only go up and both apps get the
   same next number. Write a number
   yourself only to change the minor or major version (for example `0.2.0`). Write
   `apps/desktop/RELEASE_NOTES.md` for your own notes; otherwise the latest commit messages are
   used.
2. **Run `test` first.** Run workflow with `channel = test`. Wait until `version`,
   `build-windows`, `build-macos`, and `publish` are green, and `approve` is **skipped** (grey).
3. **Check the test.**
   - `https://seastick.github.io/0rqestra-realeases/test/latest.json` exists and contains
     `windows-x86_64`, `darwin-aarch64`, and `darwin-x86_64`.
   - The pre-release `test-vX.Y.Z` is under Releases. Download the `.exe` or `.dmg`, install,
     start.
   - Run `test` again with a higher version. Start the installed test app, choose
     **Check for updates** (the profile menu at the bottom left; on macOS also the app menu), and confirm that it
     installs, restarts, and shows the new version.
4. **Release both apps** (only after step 3 worked). Run workflow with `channel = both` (the default).
5. **Approve.** After both apps are built, an issue **"Godkänn vX.Y.Z av Orqestra Dev och Orqestra"** is
   created (with `channel = stable` alone: "Godkänn uppdatering vX.Y.Z till användarna"), assigned to whoever started
   the run (or both approvers if someone else started it).
   Answer with a comment:
   - `approve` publishes.
   - `deny` cancels. The run turns red and nothing is published.

   Only `SEASTICK` and `edwinfighter42-star` count. The first decision applies. The job waits at
   most 300 minutes and closes the issue if the run is cancelled.
6. **Check.** `https://seastick.github.io/0rqestra-realeases/latest.json` and `/commercial/latest.json` show the new
   version, and the releases `vX.Y.Z` and `commercial-vX.Y.Z` exist. Then run **Windows in-app update check** with the
   previous versions as `dev_old` and `com_old`: each app must update itself to the new version.

Tags that start the workflow must be `v*` only; a pushed tag builds both apps. The version calculation reads tags of
the form `vX.Y.Z`, `test-vX.Y.Z` and `commercial-vX.Y.Z`.

First-time download: `https://seastick.github.io/0rqestra-realeases/downloads.html`, or the
"Latest" release on the repository page.

## One-time setup (done by a person, never by Claude)

1. **Public repository** `SEASTICK/0rqestra-realeases` (created, spelling as created). The branch
   `gh-pages` exists. Still to do by hand: Settings → Pages → *Deploy from a branch* → `gh-pages`
   → `/ (root)`. The repository holds only `latest.json` and the download page, never the source code or the installers.
2. **Deploy key:** create a key pair
   (`ssh-keygen -t ed25519 -f 0rqestra-deploy-key -N ""`). Add the **public** key as a deploy
   key with **write access** in `0rqestra-realeases`.
3. **Update signing key:** `node tools/releasing/generate-update-key.mjs 0rqestra-updater.key`
   (set `UPDATE_SIGNING_PRIVATE_KEY_PASSWORD` first to protect it with a password). Do not reuse
   the Trader_go or Vinstly key. Put the **public** key it prints in
   `apps/desktop/update-config.json` as `publicKey`, and commit that.
4. **Secrets** in this repository (Settings → Secrets and variables → Actions):
   - `RELEASES_DEPLOY_KEY`: the contents of the **private** deploy key.
   - `UPDATE_SIGNING_PRIVATE_KEY`: the contents of `0rqestra-updater.key`.
   - `UPDATE_SIGNING_PRIVATE_KEY_PASSWORD`: the password, if you set one.
5. Keep private keys outside Git. If the signing key is lost, existing installations cannot be
   updated and must be reinstalled.

Until step 3 is done, `publicKey` is empty: the workflow stops in the `version` job, and a
locally built app has updates switched off.

If the releases repository gets another name, change `RELEASES_REPO` and `RELEASES_PAGES_URL` in
`.github/workflows/desktop-release.yml` and `feedUrl` in `apps/desktop/update-config.json`.

## How the app updates itself

- After an update, the first start shows "Updated to vX" (from the previous version) instead of the
  normal start screen. It is shown once and can be skipped with a click, Esc or Enter. The first
  update from 0.1.4 or older cannot show it, since those versions did not record which
  version was started last.
- "Check for updates" is in the profile menu at the bottom left and under Settings → Updates.
- It checks at startup, every 30 minutes, and when the window gets focus (at most every 10
  minutes). Only a packaged app checks; a development run and the smoke check never do.
- **Automatic updates** (Settings → Updates) is a switch, on by default. Off stops those checks; **Check for
  updates** still works. The choice is kept in `update-settings.json` in the app's data folder, and a missing or
  damaged file counts as on. "Check for updates" opens its dialog over Settings; Close and Esc return to
  Settings → Updates.
- Each app reads only its own feed: Orqestra Dev the root (`stable`) or `/test`, the customer app `/commercial`
  (channel `commercial`). The app refuses an `update-config.json` whose channel and feed do not match, and then
  says under Settings → Updates that it cannot update itself.
- **Customer app 0.1.48 to 0.1.51 cannot update themselves.** The app did not accept the `commercial` channel
  then, so the updater never started ("Installed app only"). Install the newest customer app once by hand, over
  the old one: data and settings are kept. From 0.1.52 on it updates itself.
- A strictly newer version is downloaded in the background right away and verified against the
  public key built into the app. Only then does the app ask: **Restart now** or **Later**.
  "Later" stays quiet about that version for a day, and asks again after that day; **Check for
  updates** (the profile menu at the bottom left) always shows it.
- The window shows the version, the release notes ("What's new?"), the download progress, and
  errors with what to do next. The taskbar button shows the download progress too.
- If an even newer version is published while one is waiting to be installed, the newer one
  replaces it.
- A file that cannot be verified is deleted and never installed. Without a network nothing is
  shown unless you asked by hand; a background error never hides an update that is already
  downloaded.
- Before installing, the window saves the projects. Installing is refused while a run is active,
  and the message says which project and what has to finish or stop first. If saving cannot be
  confirmed, nothing is installed.
- `latest.json` is read only from the app's own update address, and update files are fetched only
  over HTTPS from this repository's release downloads (`downloadBase` in
  `apps/desktop/update-config.json`). Anything else in a manifest is refused.
- The signature covers the version number and the file's SHA-512 (Ed25519). An older signed file
  cannot be republished as a newer version.
- Windows: the NSIS installer runs silently; a detached helper waits for it and then starts the
  app again (the installer's own restart did not start the app in local testing). macOS: the new app bundle
  replaces the installed one and the app restarts; if the swap fails the previous bundle is put
  back.
- The update downloads the whole installer. There is no delta update.
- **Test an update from inside the installed apps** with Actions → Windows in-app update check (Run workflow).
  It installs an older Orqestra Dev and customer app, waits for each app's own check at start to offer its feed's
  version, clicks Restart now in the window, and checks the new version, the channel and feed, the data, theme
  and projects, and that the other app is untouched. It also checks Settings → Updates and a failed check with the
  feed host blocked. The feeds must already offer a newer version than the one installed first. Nothing is
  published and no AI is used. Windows install check (`windows-install-check.yml`) instead runs the installers
  directly.

## Good to know

- The Windows installer is **not code signed**, so SmartScreen may show "unknown publisher"
  (More info → Run anyway). Updates are still verified with the app's own signature.
- The macOS app is **ad hoc signed** (no Apple Developer account). Gatekeeper asks the first time
  a downloaded dmg is opened (right-click → Open). Updates the app fetches itself are not
  affected. Apple signing and notarization are not wired up yet.
- The app must be in a folder the user can write to (normally Applications) for macOS updates.
- The update site is public, so anyone can download the installers.
- The signing key is used only in the `publish` job, after the approval, on a Linux runner.
- macOS and Windows minutes cost more than Linux minutes in private repositories. Collect
  changes and run one release, not one per change.
- Test the approval script locally: `bash .github/scripts/test_wait_for_approval.sh`.
