# Handover: setting up Live Sync for Dev and Commercial

The checklist for Philip and Claude in Chrome after PR #70 is merged. Background and the security model:
[apps/live-server/deploy/README.md](../apps/live-server/deploy/README.md). Report results back to Claude Code
step by step.

Rules throughout:

- **Keys:** no private key or secret in chat, git, logs or screenshots. Public keys and host keys are fine.
- **Cost:** no new paid resources. Same droplet; the commercial host is a free sslip.io name.
- **Databases:** no Supabase changes. Section E only reads.
- **Dev server:** Edwin's container `orqestra-live` is not touched by the setup. It is rebuilt only by
  the first Dev deploy in section D.

## A. Keys and GitHub environments (on Philip's own computer)

Needs `gh` signed in as SEASTICK. The private keys go from file to GitHub and are never printed.

```bash
cd "$(mktemp -d)"
ssh-keygen -q -t ed25519 -N '' -C live-deploy-dev -f live-deploy-dev
ssh-keygen -q -t ed25519 -N '' -C live-deploy-commercial -f live-deploy-commercial
for env in live-dev live-commercial; do
  gh api -X PUT "repos/SEASTICK/0rqestra/environments/$env" \
    -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
  gh api -X POST "repos/SEASTICK/0rqestra/environments/$env/deployment-branch-policies" -f name=main
done
gh secret set LIVE_ENV_DEPLOY_KEY --env live-dev < live-deploy-dev
gh secret set LIVE_ENV_DEPLOY_KEY --env live-commercial < live-deploy-commercial
rm -f live-deploy-dev live-deploy-commercial
cat live-deploy-dev.pub live-deploy-commercial.pub
```

1. In Settings → Environments → `live-commercial`, add Philip as a required reviewer.
2. Give the two `.pub` lines (public) to Claude in Chrome for section B.
3. Never add these secrets at repository level.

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
3. If `/root/.ssh/authorized_keys` has a line with `command="/usr/local/bin/orqestra-live-deploy"` (the
   old root deploy key), delete that line. The setup already made the command refuse.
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

The fingerprint file is in PR #71. Until that PR is merged, take it from the branch `claude/commercial-db-parity-plan`.
