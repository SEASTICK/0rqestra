// Fake GitHub CLI: just enough of `gh api` and `gh secret` for setup-github-environments.ps1.
import fs from 'node:fs';
import { log, loadState, saveState, fail } from './common.mjs';

const args = process.argv.slice(2);
log('gh', args);
const env = process.env;
const state = loadState();
const failures = (env.FAKE_GH_FAIL || '').split(',').filter(Boolean);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

if (args[0] === 'api') {
  const method = opt('-X') || 'GET';
  const path = args.slice(1).find((a) => /^(user$|repos\/)/.test(a)) || '';
  if (path === 'user') {
    if (env.FAKE_GH_SIGNED_OUT) fail('To get started with GitHub CLI, please run:  gh auth login', 4);
    out({ login: env.FAKE_GH_LOGIN || 'SEASTICK', id: 4242 });
    process.exit(0);
  }
  let m;
  if ((m = path.match(/^repos\/([^/]+\/[^/]+)$/))) {
    out({ full_name: m[1], permissions: { admin: !env.FAKE_GH_NOT_ADMIN } });
    process.exit(0);
  }
  if ((m = path.match(/^repos\/[^/]+\/[^/]+\/environments\/([^/]+)$/))) {
    const name = m[1];
    if (method === 'PUT') {
      const body = JSON.parse(fs.readFileSync(opt('--input'), 'utf8'));
      const e = state.environments[name] || { branchPolicies: [] };
      e.deployment_branch_policy = body.deployment_branch_policy || null;
      e.reviewers = body.reviewers || [];
      e.prevent_self_review = body.prevent_self_review;
      state.environments[name] = e;
      saveState(state);
      process.exit(0);
    }
    const e = state.environments[name];
    if (!e) fail('HTTP 404: Not Found', 1);
    const rules = [];
    if (e.reviewers.length && !env.FAKE_GH_NO_REVIEWERS) {
      rules.push({ type: 'required_reviewers', prevent_self_review: e.prevent_self_review,
        reviewers: e.reviewers.map((r) => ({ type: r.type, reviewer: { login: 'SEASTICK', id: r.id } })) });
    }
    if (e.deployment_branch_policy) rules.push({ type: 'branch_policy' });
    out({ name, deployment_branch_policy: env.FAKE_GH_NO_BRANCH_POLICY ? null : e.deployment_branch_policy, protection_rules: rules });
    process.exit(0);
  }
  if ((m = path.match(/^repos\/[^/]+\/[^/]+\/environments\/([^/]+)\/deployment-branch-policies$/))) {
    const e = state.environments[m[1]];
    if (!e) fail('HTTP 404: Not Found', 1);
    if (method === 'POST') {
      const name = args[args.indexOf('-f') + 1].replace(/^name=/, '');
      e.branchPolicies.push(name);
      saveState(state);
      process.exit(0);
    }
    const names = e.branchPolicies.concat(env.FAKE_GH_EXTRA_BRANCH ? [env.FAKE_GH_EXTRA_BRANCH] : []);
    out({ total_count: names.length, branch_policies: names.map((n, i) => ({ id: i + 1, name: n })) });
    process.exit(0);
  }
  fail('fake gh: unexpected api call ' + JSON.stringify(args), 2);
}

if (args[0] === 'secret' && args[1] === 'list') {
  const e = opt('--env');
  const list = Object.entries(state.secrets[e] || {}).map(([name, s]) => ({ name, updatedAt: s.updatedAt }));
  out(list);
  process.exit(0);
}

if (args[0] === 'secret' && args[1] === 'set') {
  const name = args[2];
  const e = opt('--env');
  if (!e || opt('--repo') !== 'SEASTICK/0rqestra') fail('fake gh: secret set without --repo/--env', 2);
  if (args.includes('--body') || args.includes('-b')) fail('fake gh: secret value must come from stdin', 2);
  const value = fs.readFileSync(0, 'utf8');
  if (failures.includes(`secret-set:${e}:${name}`)) fail('HTTP 502: Bad Gateway', 1);
  state.counter = (state.counter || 0) + 1;
  state.secrets[e] = state.secrets[e] || {};
  state.secrets[e][name] = { value, updatedAt: new Date(Date.UTC(2026, 11, 6, 12, 0, state.counter)).toISOString() };
  saveState(state);
  process.stdout.write(`Set Actions secret ${name} for ${e}\n`);
  process.exit(0);
}

fail('fake gh: unexpected call ' + JSON.stringify(args), 2);
