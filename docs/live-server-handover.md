# Handover: setting up Live Sync for Dev and Commercial

The checklist for Philip and Claude in Chrome after PR #70 is merged. Background and the security model:
[apps/live-server/deploy/README.md](../apps/live-server/deploy/README.md). Report results back to Claude Code
step by step.

Rules throughout:

- **Keys:** no private key or secret in chat, git, logs or screenshots. Public keys and host keys are fine.
- **Cost:** no new paid resources. Same droplet; the commercial host is a free sslip.io name.
- **Databases:** no Supabase changes. Section E only reads. No migration until the fingerprints are
  analysed and Philip has approved the final plan.
- **Dev server:** Edwin's container `orqestra-live` is not touched by the setup. It is rebuilt only by
  the first Dev deploy in section D.

## A. Protect the environments first, then the keys (on Philip's own computer)

Needs `gh` signed in as SEASTICK. Do the steps in this order: the environments are locked to `main`, and
commercial requires approval, **before** any private key is stored in them.

**On Windows (recommended):** one script does A1–A3 and B5 in the right order. From a clone of the repository,
in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\live-server\setup-github-environments.ps1
```

In this order, stopping at the first problem, and nothing before the last step creates a key:

1. `gh` is signed in as SEASTICK with admin rights on the repository.
2. Both environments are configured and read back. It stops if deploys are not limited to exactly `main`, or
   `live-commercial` lacks SEASTICK as required reviewer (for example because the GitHub plan does not support it).
3. A temporary folder is restricted with `icacls` to the current user, and the result is checked with `Get-Acl`
   (no inherited rules; besides the user only SYSTEM and Administrators, the same rule OpenSSH for Windows uses
   for private key files).
4. The droplet's host key is read and must have the fingerprint `SHA256:LdkTY/jY6xHkoRldI7tUR+5CYTUzy8PBvsirzfjAUMY`
   (checked on the droplet by Claude in Chrome). Only then is it stored as `LIVE_ENV_KNOWN_HOSTS`.
5. Deploy keys. Each private key goes straight from file to the environment secret and is deleted. Each public
   key is saved in `%LOCALAPPDATA%\Orqestra\live-deploy-keys` (first as "pending", then for good once GitHub has
   the private key), so a failure later never loses it. Running the script again reuses keys it stored before
   (checked against the secret's timestamp) and only creates the missing ones. It stops instead of replacing a
   key it did not store, a key changed since, or a key whose run was cut off; `-ReplaceKeys` replaces both.
6. It prints only the two public keys.

Needs `gh` and the Windows OpenSSH client. The workflow `live-server-script-check.yml` tests the script on a
Windows runner under Windows PowerShell 5.1 and PowerShell 7, with fake `gh`, `ssh` and `ssh-keygen`
(`tools/live-server/test/`): no credentials, no calls to GitHub's API, no environment changes.

Until section B is done on the droplet, a deploy (also the automatic one after a push to `main` that changes
`apps/live-server/`) fails at the SSH step. That is harmless; nothing on the droplet changes.

The same steps by hand, on any system:

**A1. Create the environments with protection.** Both may only deploy from `main`; `live-commercial`
also waits for Philip's approval.

```bash
me="$(gh api user --jq .id)"
gh api -X PUT repos/SEASTICK/0rqestra/environments/live-dev --input - <<JSON
{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON
gh api -X PUT repos/SEASTICK/0rqestra/environments/live-commercial --input - <<JSON
{"reviewers": [{"type": "User", "id": $me}], "prevent_self_review": false,
 "deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON
for env in live-dev live-commercial; do
  gh api -X POST "repos/SEASTICK/0rqestra/environments/$env/deployment-branch-policies" -f name=main -f type=branch
done
```

`live-dev` may already exist: GitHub creates it, unprotected and without secrets, the first time the
workflow runs on main. The `PUT` above then adds the protection. `prevent_self_review` is false because Philip both starts and approves commercial deploys; with it on,
nobody could approve them.

**A2. Check the protection.** Do not continue until both show `main` only, and commercial shows Philip as
required reviewer:

```bash
for env in live-dev live-commercial; do
  echo "== $env"
  gh api "repos/SEASTICK/0rqestra/environments/$env" \
    --jq '{branch_policy: .deployment_branch_policy, rules: [.protection_rules[] | {type, reviewers: [.reviewers[]?.reviewer.login]}]}'
  gh api "repos/SEASTICK/0rqestra/environments/$env/deployment-branch-policies" --jq '[.branch_policies[].name]'
done
```

Expected: `custom_branch_policies: true` and `["main"]` for both, and for `live-commercial` a
`required_reviewers` rule with `SEASTICK`.

**A3. Keys.** The private keys go from file to GitHub and are never printed.

```bash
cd "$(mktemp -d)"
ssh-keygen -q -t ed25519 -N '' -C live-deploy-dev -f live-deploy-dev
ssh-keygen -q -t ed25519 -N '' -C live-deploy-commercial -f live-deploy-commercial
gh secret set LIVE_ENV_DEPLOY_KEY --env live-dev < live-deploy-dev
gh secret set LIVE_ENV_DEPLOY_KEY --env live-commercial < live-deploy-commercial
rm -f live-deploy-dev live-deploy-commercial
cat live-deploy-dev.pub live-deploy-commercial.pub
```

1. Give the two `.pub` lines (public) to Claude in Chrome for section B.
2. Never add these secrets at repository level.

## B. On the droplet, as root (DigitalOcean console or SSH to 201.79.3.175)

1. Get reviewed main. If the repository is private, upload a bundle made with
   `sh apps/live-server/deploy/bundle.sh` instead.
   ```bash
   git clone --depth 1 https://github.com/SEASTICK/0rqestra /root/orq-main && cd /root/orq-main
   ```
2. Install. This is idempotent and does not restart dev.
   ```bash
   COMMERCIAL_HOST=commercial.201-79-3-175.sslip.io \
   DEV_DEPLOY_PUBKEY="<line from live-deploy-dev.pub>" \
   COMMERCIAL_DEPLOY_PUBKEY="<line from live-deploy-commercial.pub>" \
     bash apps/live-server/deploy/setup-environments.sh
   ```
   Expect the sections trusted tools, sudoers, deploy users, sshd, commercial server, caddy and check,
   and dev answering on 8787 with "(unchanged)". A failed `visudo`, `sshd -t` or `caddy validate` check
   restores the old file and stops.
3. **Keep Edwin's existing root key line** in `/root/.ssh/authorized_keys` until Philip has talked with
   Edwin. Do not delete or edit it. The setup has already replaced the command it forces,
   `/usr/local/bin/orqestra-live-deploy`, with a shim that refuses every deploy (the old file is kept as
   `orqestra-live-deploy.before-<time>`). Only report which options the line has, without the key itself:
   ```bash
   grep -n 'orqestra-live-deploy' /root/.ssh/authorized_keys | sed -E 's/(ssh-[a-z0-9-]+|ecdsa-[a-z0-9-]+) [A-Za-z0-9+\/=]+.*/\1 <key omitted>/'
   ```
   If the line lacks `restrict` (or `no-port-forwarding,no-pty`), that key can still open an SSH session
   as root that runs only the refusing shim but may forward ports. That is the residual risk until the
   line is changed together with Edwin.
4. Check:
   - `sshd -T -C user=orqdeploy-dev,host=x,addr=1.2.3.4 | grep forcecommand` shows `/usr/local/bin/orqestra-live-ssh dev`.
   - The same for `user=root` shows `none`.
   - `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` passes.
   - `free -m` shows about 450 MB or more available. The commercial container may use up to 384 MB.
5. Host key. Run on the droplet:
   ```bash
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   ```
   Then on Philip's computer, compare the fingerprint with the one above and only then save it:
   ```bash
   ssh-keyscan -t ed25519 201.79.3.175 > known_hosts_live && ssh-keygen -lf known_hosts_live
   gh secret set LIVE_ENV_KNOWN_HOSTS --env live-dev < known_hosts_live
   gh secret set LIVE_ENV_KNOWN_HOSTS --env live-commercial < known_hosts_live
   ```

## C. Optional: protect main

Import `.github/rulesets/main-protection.json` in Settings → Rules → Rulesets, as described in
[repo-protection.md](repo-protection.md).

## Status, 6 December 2026

Sections A, B and D are done. Both servers run on the droplet through the restricted deploy path.

- A: `setup-github-environments.ps1` on Philip's Windows computer. `live-dev` and `live-commercial` deploy only from
  `main`; commercial waits for SEASTICK. Host key `SHA256:LdkTY/jY6xHkoRldI7tUR+5CYTUzy8PBvsirzfjAUMY` and both
  deploy keys are stored (deploy key fingerprints on the droplet: dev `SHA256:6sIVC3Lj…`, commercial `SHA256:RUzDzrsf…`).
- B: `setup-environments.sh` from `19629cb` by Claude in Chrome. Edwin's line is untouched and has `restrict`.
  Forced commands: dev and commercial users get `orqestra-live-ssh <env>`, root none. B5 was not needed (the
  script stores the host key).
- D: dev deployed (`gh-6cd4a48708c1`, previous `fas7-acde333`), commercial deployed twice and rolled back to the
  first commercial image. Every step answered `/healthz` with `ok`, the right environment and `agent.model`.

Lessons:

- Windows `ssh-keyscan` (OpenSSH 9.5) cannot read the host key (`unsupported KEX method sntrup761…`); the script
  uses `ssh` instead.
- Caddy's main site address is `{$LIVE_HOST}` from `/etc/default/caddy`; `caddy-validate.sh` validates with the
  unit's environment, as `systemctl reload caddy` does.
- The droplet builds with the installed trusted Dockerfile, never the uploaded one. After a change to
  `apps/live-server/deploy/trusted.Dockerfile`, root installs it from reviewed main
  (`install -o root -g root -m 644 apps/live-server/deploy/trusted.Dockerfile /usr/local/share/orqestra-live/Dockerfile`,
  or by running `setup-environments.sh` again) before the next deploy. CI now builds and start-tests that image.
- A push to `main` that changes `apps/live-server/` deploys dev automatically.

## D. First deploys and checks

1. Actions → Deploy Live Event Server → Run workflow, with target **dev** and action **deploy**. The job
   checks that `https://201-79-3-175.sslip.io/healthz` says `"ok":true` and `"environment":"dev"` and
   lists `agent.model`.
2. Run the workflow with target **commercial** and action **deploy**, and approve it. This is the first
   deploy of commercial. If it fails, the tool leaves no active image and the commercial service stopped,
   and dev is not affected.
3. Open `https://commercial.201-79-3-175.sslip.io/healthz`. It should show `"environment":"commercial"`.
   The first request may take a few seconds while Caddy gets the certificate.
4. Rollback drill: run target commercial with action **rollback**. It is refused with "no previous image"
   until commercial has been deployed twice; that is expected. Deploy commercial again, roll back, and
   check that dev's `/healthz` did not change.
5. Report back to Claude Code: the output of the two `/healthz` addresses and any failing step's error
   line (no keys).

The next commercial app release points at the commercial server. Make it only after step 3 succeeds.

## E. Read-only database check (can be done now, independent of A–D)

1. In the SQL editor of **Commercial** (`pcvfhmoedimxzpvsybkh`), run all of
   [`supabase/tests/schema-fingerprint.sql`](../supabase/tests/schema-fingerprint.sql). It reads only the
   system catalog, no data rows.
2. Also run the commented query at the bottom of that file:
   `select version, name from supabase_migrations.schema_migrations order by version;`.
3. Run the same two queries in **Dev** (`wlwspolislzdkdqukdfd`). Read only.
4. Export each result as CSV and give them to Claude Code. Claude Code compares them with main's expected
   fingerprint (`supabase/tests/local/fingerprint.sh`).
5. Do not run any migration. The Commercial plan is in
   [commercial-database-parity.md](commercial-database-parity.md), and nothing in Dev changes without a
   separate decision.
