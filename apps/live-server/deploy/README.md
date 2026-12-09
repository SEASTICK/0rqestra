# Live Event Server on the droplet: Dev and Commercial

One DigitalOcean droplet (Edwin's, 201.79.3.175) runs two completely separate Live Sync servers. No new
droplet, domain or paid service is needed: the commercial host name is a free sslip.io name.

| | Dev (Orqestra Dev) | Commercial (Orqestra) |
|---|---|---|
| Container / systemd unit | `orqestra-live` / `orqestra-live.service` | `orqestra-live-commercial` / `orqestra-live-commercial.service` |
| Local port (start-test port) | 127.0.0.1:8787 (8788) | 127.0.0.1:8789 (8790) |
| Config folder | `/etc/orqestra-live` | `/etc/orqestra-live-commercial` |
| Image repository | `orqestra-live:gh-<commit>-<build time>` | `orqestra-live-commercial:gh-<commit>-<build time>` |
| Supabase project | `wlwspolislzdkdqukdfd` (Dev) | `pcvfhmoedimxzpvsybkh` (Commercial) |
| `LIVE_ENVIRONMENT` | `dev` (or unset) | `commercial` |
| Public address | `wss://201-79-3-175.sslip.io/v1/live` | `wss://commercial.201-79-3-175.sslip.io/v1/live` |
| Caddy site | the main site in `/etc/caddy/Caddyfile` | `/etc/caddy/orqestra-live-commercial.caddy` (imported) |
| Deploy user / GitHub environment | `orqdeploy-dev` / `live-dev` | `orqdeploy-commercial` / `live-commercial` |
| Deployed by | every push to main that changes `apps/live-server/**` | only by hand (Run workflow, target commercial) |

Dev keeps Edwin's names, ports, env file and Caddy site exactly as they were.

## How each app finds its own server

- **Release configuration.** Orqestra Dev's packaged app reads `liveUrl` from its bundled teams config
  (Dev's server). The commercial app's bundled backend file gets `liveUrl` from
  `tools/releasing/commercial-backend.json` (or the `COMMERCIAL_LIVE_URL` variable); `prepare-release.mjs`
  refuses a commercial address on Dev's host, anything but `wss://`, credentials, queries and odd paths.
- **No stale address after an update.** An installed app ignores a `liveUrl` in the user's own
  `teams-config.json` and removes that key (only that key) on start, so an old or hand-edited address
  cannot outlive an update. `ORQESTRA_LIVE_URL` still overrides for development.
- **The server names its environment.** `ready` and `/healthz` carry `environment`. The app disconnects
  (and does not retry) when a server names another environment, and the commercial app also refuses a
  server that names none.
- **Accounts do not cross.** Each server checks a session against its own Supabase project only, and
  refuses a token whose issuer is another project before asking Supabase. A Dev account therefore gets
  close code 4001 from the commercial server, and the other way round (`src/environments.test.ts`).

## The deploy path and what a deploy key can do

```
GitHub Actions (environment live-<env>, its own key)
  └─ ssh orqdeploy-<env>@droplet "deploy gh-<commit>"  < bundle.tar.gz
       sshd: ForceCommand /usr/local/bin/orqestra-live-ssh <env>   (no shell, tty, forwarding, sftp)
         └─ sudo -n /usr/local/sbin/orqestra-live-deploy deploy <env> gh-<commit>   (sudoers: own env only)
              ├─ size limits, file list and type checks; unpack as nobody; tree handed to root
              ├─ docker build with the trusted Dockerfile in /usr/local/share/orqestra-live
              ├─ start test on the start-test port: /healthz must say ok, name <env> and list agent.model
              └─ switch image file, restart the unit, check again; on any failure restore the exact state
                 from before (on a first deploy: no active image, unit stopped and disabled)
```

The previous design gave a root SSH key a forced command that unpacked the upload and ran the upload's
own `deploy.sh` as root: anyone holding that key could run any command as root. Now:

- The key belongs to an unprivileged user per environment. sshd forces the command for that user
  (`orqestra-deploy-sshd.conf`, and again in `authorized_keys` with `restrict`), so there is no shell,
  terminal, port or agent forwarding, sftp or user rc file. `authorized_keys` is owned by root.
- The forced command accepts exactly `deploy gh-<commit>`, `rollback` and `status`. The environment
  comes from the forced command, not from the client, and the Unix user must match it.
- sudo allows each user only the trusted tool with its own environment as the argument.
- Nothing from the upload runs on the host. The tool and the Dockerfile it builds with are installed
  by an administrator from reviewed main; the upload only supplies the TypeScript sources.
- The tool never writes the env files: it refuses to deploy when the env file points at the other
  environment's Supabase project, names the wrong `LIVE_ENVIRONMENT`, or holds a secret key.
- One deploy per environment at a time (`flock`), and dev and commercial never block each other.

**What a deploy key can still do** (said plainly): it decides which server code the container of its
own environment runs, so a stolen dev key can replace the dev server with other code, and a stolen
commercial key the commercial one. That code runs as an unprivileged user in a read-only container
without capabilities, bound to 127.0.0.1, with the public Supabase values only. A key can also roll
its environment back to the previous image. It cannot reach the other environment, run anything on
the host, read the env files or change the system. The root tool itself is the remaining attack
surface (it parses the archive and calls docker); it is small, has sandbox tests and was run end to
end through real sshd and sudo (see the PR). `docker build` uses the network for npm and runs under
the Docker daemon, which is root; the build steps themselves are fixed by the trusted Dockerfile.

## One-time setup (droplet owner)

The step-by-step handover for Philip and Claude in Chrome, with the exact commands, is [docs/live-server-handover.md](../../../docs/live-server-handover.md).

All on the droplet as root, from a clone or bundle of **reviewed main** (never from a CI upload).

1. Make two deploy keys **on your own computer** (never on the droplet, never in git):
   ```sh
   ssh-keygen -t ed25519 -N '' -C live-deploy-dev -f live-deploy-dev
   ssh-keygen -t ed25519 -N '' -C live-deploy-commercial -f live-deploy-commercial
   ```
2. Install everything (idempotent; dev is not restarted):
   ```sh
   COMMERCIAL_HOST=commercial.201-79-3-175.sslip.io \
   DEV_DEPLOY_PUBKEY="$(cat live-deploy-dev.pub)" \
   COMMERCIAL_DEPLOY_PUBKEY="$(cat live-deploy-commercial.pub)" \
     bash apps/live-server/deploy/setup-environments.sh
   ```
   It validates sudoers with `visudo -c`, sshd with `sshd -t` and Caddy with `caddy validate` before
   each reload, and restores the old file when a check fails.
3. Leave an existing root key line with the forced command `/usr/local/bin/orqestra-live-deploy` in
   `/root/.ssh/authorized_keys` until it has been agreed with its owner (Edwin). The setup already
   replaced that command with a shim that refuses every deploy. If the line lacks `restrict`, it can
   still forward ports as root; that is a known residual risk until the line is changed.
4. In GitHub (Settings → Environments) create `live-dev` and `live-commercial`, each with deployment
   branches limited to `main`, and give `live-commercial` a required reviewer. Check that protection
   before any key is added (see the handover, section A). Then add to each the
   **environment** secrets `LIVE_ENV_DEPLOY_KEY` (the private key file's content for that environment)
   and `LIVE_ENV_KNOWN_HOSTS` (`ssh-keyscan -t ed25519 201.79.3.175`, checked against the droplet's own
   `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`). Then delete the private key files.
5. Deploy dev (a push to main, or Run workflow → dev → deploy), then commercial (Run workflow →
   commercial → deploy). Check `https://201-79-3-175.sslip.io/healthz` (`"environment":"dev"`) and
   `https://commercial.201-79-3-175.sslip.io/healthz` (`"environment":"commercial"`).

## Update and restore, per environment

How the tool behaves around failures:

- **Every build gets its own tag** (`gh-<commit>-<build time>`). Deploying the same commit again builds a
  new image under a new tag, so the image a rollback returns to is never replaced, and a failed
  redeploy changes neither the running image nor the rollback target.
- **Health checks.** A new image must answer `/healthz` with `"ok":true`, its own environment and the
  `agent.model` feature, both in the start test and after the switch. A rollback or a restore only needs
  `ok` and the environment; for dev, images from before the environment field are accepted, so Edwin's
  older images can still be restored.
- **Failed switch.** If `systemctl restart` fails or the switched service does not answer, the tool
  writes back the image files exactly as they were and restarts the old image. On an environment's
  **first deploy** there is nothing to go back to: it removes the image file, then stops and disables
  the unit, so no half-configured service is left behind.
- **Failed rollback.** If the rollback target does not start, the image that was running is put back.
- **No previous image yet.** `rollback` refuses with "no previous image" and changes nothing.


- **Update:** dev on push to main; commercial with Run workflow (target commercial, action deploy). The
  new image is start-tested first, and the running server is only switched when it answers.
- **Restore:** Run workflow with action `rollback` and the target, or on the droplet
  `sudo /usr/local/sbin/orqestra-live-deploy rollback commercial` (or `dev`). It swaps the image with the
  previous one, so running it again goes forward. The other environment is not touched.
- **Status:** action `status`, or `sudo /usr/local/sbin/orqestra-live-deploy status <env>`.
- **Stop one environment:** `systemctl stop orqestra-live-commercial` (apps of that flavour show
  "Reconnecting…"; everything else keeps working).

`deploy.sh` (admin use from an unpacked bundle) hands over to the trusted tool once it is installed
(`LIVE_ENV=commercial sh apps/live-server/deploy/deploy.sh gh-<commit>`). `test-instance.sh` is the
separate phase 8 test instance and is unchanged.

## Tests

`src/deploy-tools.test.ts` runs the tool and the forced command in a sandbox (stand-ins for docker,
systemctl and curl): both environments deployed and rolled back independently, wrong Supabase project
or secret key in an env file, bad tags, links, unknown paths, `..`, oversized and broken uploads, failed
start tests, a server claiming the wrong environment or lacking agent.model, automatic restore after a failed
switch or a failed `systemctl restart`, the first commercial deploy (success, failed start test, failed switch),
a failed rollback, rollback to an old dev image, the same commit deployed twice, pruning,
and the sudoers rule. It needs Linux (bash, flock, GNU tar) and is skipped on macOS and Windows; the
workflow runs it on Ubuntu for every pull request that touches the server.
