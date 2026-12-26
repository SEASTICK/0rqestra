import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NEW_STATE, REPO_ONLY_STEPS, SAFE_DEFAULTS, STEPS, quickChoices, quickProblem, quickState, canGoNext, createPlan, drive, moveChoice, repoChoices, repoNameFrom, retryFailed, runOutcome, skipFailed, startRun, stepProblem, storageChoices, summary, syncNote, projectConfig, togglePlatform } from './new-project.mjs';

const signedIn = { installed: true, signedIn: true };
const ctx = { teams: 'signed_in', github: signedIn };

describe('wizard steps', () => {
  it('blocks Next until each required choice is made', () => {
    let s = { ...NEW_STATE };
    expect(canGoNext(STEPS, 0, s, ctx)).toBe(false);
    s = { ...s, name: 'Padel booking' };
    expect(canGoNext(STEPS, 0, s, ctx)).toBe(true);
    expect(stepProblem('storage', s, ctx)).toMatch(/Choose where/);
    s = { ...s, storage: 'server', endpoint: 'http://nope' };
    expect(stepProblem('storage', s, ctx)).toMatch(/https/);
    s = { ...s, storage: 'local' };
    expect(canGoNext(STEPS, 1, s, ctx)).toBe(true);
    expect(stepProblem('repo', s, ctx)).toMatch(/Choose a repository/);
    s = { ...s, repo: 'none' };
    expect(canGoNext(STEPS, 2, s, ctx)).toBe(true);
    // Friends and team is optional.
    expect(canGoNext(STEPS, 3, s, ctx)).toBe(true);
    expect(canGoNext(STEPS, 4, s, ctx)).toBe(false);
  });

  it('keeps the choices when going back: the state lives apart from the step', () => {
    const s = { ...NEW_STATE, name: 'Padel', storage: 'cloud', repo: 'local-git', team: 'starter' };
    // Going back is only a smaller step index; every rule reads the same state again.
    expect(stepProblem('storage', s, ctx)).toBeNull();
    expect(stepProblem('repo', s, ctx)).toBeNull();
    expect(summary(s, ctx).map(([k]) => k)).toEqual(['Name', 'Saved in', 'GitHub', 'AI team', 'Teammates']);
  });

  it('shows unavailable storage with its reason and a way to sign in', () => {
    const out = storageChoices({ teams: 'signed_out' });
    expect(out.map((c) => [c.id, c.available])).toEqual([['local', true], ['cloud', false], ['server', false]]);
    expect(out[1]).toMatchObject({ reason: 'Sign in to your Orqestra account first.', signIn: true });
    expect(storageChoices({ teams: null })[1]).toMatchObject({ available: false, reason: expect.stringMatching(/not connected/), signIn: false });
    expect(stepProblem('storage', { ...NEW_STATE, storage: 'cloud' }, { teams: 'signed_out' })).toMatch(/Sign in/);
    expect(storageChoices({ teams: 'signed_in' }).every((c) => c.available)).toBe(true);
  });

  it('keeps the web storage choice while using the customer-facing cloud name', () => {
    const web = storageChoices({ teams: 'signed_in', web: true });
    const desktop = storageChoices({ teams: 'signed_in' });
    expect(web[0].label).toBe('Your account');
    expect(web[0].detail).toBe('The project and its chats follow your account to every device you sign in on.');
    expect(storageChoices({ teams: 'signed_out', web: true })[0].label).toBe('This browser');
    expect(desktop[0].label).toBe('This computer');
    expect(web[1].label).toBe('Orqestra Cloud');
    expect(desktop[1].label).toBe('Orqestra Cloud');
  });

  it('moves between cards with the arrow keys, skipping unavailable ones', () => {
    const cards = storageChoices({ teams: 'signed_out' });
    expect(moveChoice(cards, 'local', 'ArrowDown')).toBe('local');
    expect(moveChoice(storageChoices({ teams: 'signed_in' }), 'local', 'ArrowDown')).toBe('cloud');
    expect(moveChoice(storageChoices({ teams: 'signed_in' }), 'local', 'ArrowUp')).toBe('server');
  });
});

describe('the repository step', () => {
  it('needs the owner, a valid free name and a visibility choice (no default) for a new GitHub repository', () => {
    let s = { ...NEW_STATE, name: 'Padel Bokning', storage: 'local', repo: 'new-github', owner: 'philip-s', repoName: repoNameFrom('Padel Bokning') };
    expect(s.repoName).toBe('padel-bokning');
    expect(NEW_STATE.visibility).toBeNull();
    expect(stepProblem('repo', s, ctx)).toBe('Choose Private or Public.');
    s = { ...s, visibility: 'private' };
    expect(stepProblem('repo', s, ctx)).toMatch(/Checking/);
    s = { ...s, nameFree: false };
    expect(stepProblem('repo', s, ctx)).toBe('philip-s/padel-bokning already exists. Choose another name.');
    s = { ...s, nameFree: true };
    expect(stepProblem('repo', s, ctx)).toBeNull();
    expect(stepProblem('repo', { ...s, repoName: 'bad name' }, ctx)).toMatch(/letters, digits/);
  });

  it('shows why GitHub choices are unavailable, with the fix, while the others still work', () => {
    const missing = repoChoices({ github: { installed: false, signedIn: false } });
    expect(missing.map((c) => [c.id, c.available, c.fix ?? null])).toEqual([['new-github', false, 'install'], ['existing', false, 'install'], ['local-git', true, null], ['none', true, null]]);
    expect(repoChoices({ github: { installed: true, signedIn: false } })[0]).toMatchObject({ reason: 'GitHub CLI is not signed in.', fix: 'signIn' });
  });

  it('detects an existing checkout and offers its remote instead of a new repository', () => {
    const folder = { id: 'f1', path: 'C:\\code\\0rqestra', git: true, repo: 'SEASTICK/0rqestra' };
    const cards = repoChoices({ github: signedIn, storage: 'local', folder });
    expect(cards[0]).toMatchObject({ id: 'new-github', available: false, reason: expect.stringMatching(/already connected to SEASTICK\/0rqestra on GitHub/) });
    expect(cards[1]).toMatchObject({ id: 'existing', available: true, detail: expect.stringMatching(/connected to SEASTICK\/0rqestra on GitHub/) });
    // Even without gh: the remote is already there.
    expect(repoChoices({ github: { installed: false, signedIn: false }, folder })[1].available).toBe(true);
    const s = { ...NEW_STATE, name: 'x', storage: 'local', folder, repo: 'existing', existing: { kind: 'remote', fullName: 'SEASTICK/0rqestra' } };
    expect(createPlan(s).map((p) => p.id)).toEqual(['folder', 'repo']);
    expect(summary(s)[2][1]).toMatch(/existing remote/);
  });

  it('local git only runs git init and nothing on GitHub', () => {
    const s = { ...NEW_STATE, name: 'x', storage: 'local', repo: 'local-git' };
    expect(createPlan(s)).toEqual([{ id: 'folder', label: 'Create the project folder' }, { id: 'repo', label: 'Start a history of changes' }]);
    expect(summary(s)[2][1]).toMatch(/None\. A history of changes is kept on this computer only/);
  });

  it('spells out exactly what will be created on GitHub before Create', () => {
    const s = { ...NEW_STATE, name: 'Lab', storage: 'cloud', repo: 'new-github', owner: 'school-org', repoName: 'lab-2', visibility: 'public', nameFree: true, team: 'starter', invite: true };
    expect(summary(s, ctx)[2][1]).toBe('Create PUBLIC repository github.com/school-org/lab-2, connect it as the remote, commit what is in the folder and push it.');
    expect(createPlan(s).map((p) => p.id)).toEqual(['storage', 'repo', 'push', 'team', 'invites']);
    expect(syncNote('cloud')).toMatch(/\.git folder is never synced/);
    expect(syncNote('local')).toBeNull();
  });

  it('Add repository later uses the same step on an existing project', () => {
    expect(REPO_ONLY_STEPS.map((x) => x.id)).toEqual(['repo', 'create']);
    const s = { ...NEW_STATE, name: 'Old project', storage: 'local', repo: 'local-git' };
    expect(createPlan(s, { repoOnly: true }).map((p) => p.id)).toEqual(['repo']);
    expect(canGoNext(REPO_ONLY_STEPS, 0, s, { github: signedIn, repoOnly: true })).toBe(true);
    expect(summary(s, { repoOnly: true }).map(([k]) => k)).toEqual(['GitHub']);
  });
});

describe('creating', () => {
  const plan = [{ id: 'folder', label: 'Create folder' }, { id: 'repo', label: 'Create github.com/a/b' }, { id: 'push', label: 'First commit and push' }, { id: 'team', label: 'Add the starting team' }];

  it('stops at a failed step, keeps what succeeded, and retries only from there', async () => {
    const ran = [];
    let fail = true;
    const exec = async (st) => { ran.push(st.id); if (st.id === 'repo' && fail) throw new Error("Error invoking remote method 'github:create-empty': Error: GitHub did not answer"); return null; };
    let run = await drive(startRun(plan), exec);
    expect(run.steps.map((x) => x.status)).toEqual(['done', 'failed', 'pending', 'pending']);
    expect(run.steps[1].message).toBe('GitHub did not answer');
    expect(run.done).toBe(false);
    fail = false;
    run = await drive(retryFailed(run), exec);
    expect(ran).toEqual(['folder', 'repo', 'repo', 'push', 'team']);
    expect(run.done).toBe(true);
    expect(runOutcome(run)).toBeNull();
  });

  it('continues without the failed step, skipping what needs it, and says so', async () => {
    const ran = [];
    let run = await drive(startRun(plan), async (st) => { ran.push(st.id); if (st.id === 'repo') throw new Error('taken'); });
    run = await drive(skipFailed(run), async (st) => { ran.push(st.id); });
    expect(run.steps.map((x) => x.status)).toEqual(['done', 'skipped', 'skipped', 'done']);
    expect(ran).toEqual(['folder', 'repo', 'team']);
    expect(run.done).toBe(true);
    expect(runOutcome(run)).toMatch(/without: Create github.com\/a\/b, First commit and push\. Connect GitHub later/);
  });
});


describe('the one-step dialog', () => {
  it('asks only for a name: nothing else is needed to create', () => {
    expect(quickProblem(quickState(''))).toBe('Enter a project name.');
    expect(quickProblem(quickState('   '))).toBe('Enter a project name.');
    expect(quickProblem(quickState('Padel booking'))).toBeNull();
    expect(quickProblem(quickState('Padel booking', 'A booking site'))).toBeNull();
  });

  it('gives every skipped choice its safe default: this computer, no repository, Manager only, no invites', () => {
    expect(SAFE_DEFAULTS).toEqual({ storage: 'local', repo: 'none', team: 'none', invite: false });
    const s = quickState('Padel booking', 'A booking site');
    expect(s).toMatchObject({ name: 'Padel booking', description: 'A booking site', storage: 'local', repo: 'none', team: 'none', invite: false, folder: null, existing: null });
    // Nothing that reaches outside the computer is set.
    expect(s).toMatchObject({ owner: null, visibility: null, endpoint: '' });
  });

  it('stores exactly what the full steps store for those same choices', () => {
    const full = { ...NEW_STATE, name: 'Padel booking', storage: 'local', repo: 'none', team: 'none' };
    const quick = quickState('Padel booking');
    expect(createPlan(quick, ctx)).toEqual(createPlan(full, ctx));
    expect(createPlan(quick, ctx)).toEqual([{ id: 'folder', label: 'Create the project folder' }]);
    expect(summary(quick, ctx)).toEqual(summary(full, ctx));
    // The same state passes every step of the full wizard, so "Advanced options" starts from it without any blocked step.
    for (const step of ['name', 'storage', 'repo']) expect(stepProblem(step, quick, ctx)).toBeNull();
    expect(canGoNext(STEPS, 0, quick, ctx)).toBe(true);
  });

  it('works without GitHub or an account, and in the web app', () => {
    const offline = { teams: null, github: { installed: false, signedIn: false } };
    expect(stepProblem('repo', quickState('x'), offline)).toBeNull();
    expect(stepProblem('storage', quickState('x'), { ...offline, web: true })).toBeNull();
    expect(stepProblem('repo', quickState('x'), { ...offline, web: true })).toBeNull();
  });

  it('says in the Advanced options row what the project gets without them', () => {
    expect(quickChoices(false)).toBe('Saved on this computer · No GitHub · Just you');
    expect(quickChoices(true)).toBe('Saved in this browser · No GitHub · Just you');
    // Signed in, the web app keeps the project and its chats in the account, as the sign-in page says.
    expect(quickChoices(true, true)).toBe('Saved in your account · No GitHub · Just you');
    expect(quickChoices(false, true)).toBe('Saved on this computer · No GitHub · Just you');
    // The row describes the safe defaults: if they change, so must its words.
    expect(SAFE_DEFAULTS).toEqual({ storage: 'local', repo: 'none', team: 'none', invite: false });
  });

  it('shows Advanced options as a row that opens the full steps, not as a small link in the footer', () => {
    const src = readFileSync(new URL('./NewProject.jsx', import.meta.url), 'utf8');
    const quickForm = src.slice(src.indexOf('if (quick) {'), src.indexOf('return <form className="new-project-wizard" onSubmit'));
    expect(quickForm).toMatch(/<button type="button" className="quick-options" onClick=\{openAdvanced\}/);
    expect(quickForm).toContain("<strong>Advanced options</strong><small>{quickChoices(web, teamsStatus === 'signed_in')}</small>");
    expect(quickForm).not.toContain('provider-text-link');
    const footer = quickForm.slice(quickForm.indexOf('<div className="dialog-footer">'));
    expect(footer.match(/<button /g)).toHaveLength(2);
  });

  it('uses plain English in the steps and choices', () => {
    expect(STEPS.map((x) => x.title)).toEqual(['Name', 'Where your work is saved', 'GitHub (optional)', 'Teammates and AI team', 'Create']);
    const words = [...STEPS.map((x) => x.title), ...repoChoices({ github: signedIn }).flatMap((c) => [c.label, c.detail]), ...summary(quickState('x'), ctx).flat()].join(' ');
    expect(words).not.toMatch(/\b(git init|checkout|remote|repository)\b/i);
  });
});

describe('project type and platforms', () => {
  it('turns the choices into the project configuration, hosted where the files are saved', () => {
    expect(projectConfig(quickState('x'))).toMatchObject({ type: 'custom', platforms: ['web'], hosting: 'local', collaboration: 'solo' });
    expect(projectConfig({ ...quickState('x'), type: 'game-lobby', storage: 'cloud', invite: true })).toMatchObject({ hosting: 'cloud', collaboration: 'team', multiplayer: ['identities', 'lobbies', 'realtime'] });
    expect(projectConfig({ ...quickState('x'), storage: 'server' }).hosting).toBe('external');
  });

  it('adds what you get to the summary only once a type is chosen, and keeps one platform ticked', () => {
    const s = { ...quickState('x'), type: 'saas', storage: 'cloud', platforms: ['web', 'ios'] };
    const rows = Object.fromEntries(summary(s, ctx));
    expect(rows.Type).toBe('SaaS platform for Web, iOS');
    expect(rows['What you get']).toMatch(/No database yet.*Mac with Xcode/);
    expect(summary(quickState('x'), ctx).map(([k]) => k)).not.toContain('Type');
    expect(togglePlatform(['web'], 'ios')).toEqual(['web', 'ios']);
    expect(togglePlatform(['web'], 'web')).toEqual(['web']);
  });
});

describe('what agents are told about the project', () => {
  it('is one short line, and nothing for a project without a config', async () => {
    const { contextLine } = await import('./new-project.mjs');
    expect(contextLine(undefined)).toBeNull();
    const line = contextLine({ type: 'game-lobby', platforms: ['web'], hosting: 'cloud' });
    expect(line).toContain('Multiplayer lobby game');
    expect(line).not.toContain('\n');
    expect(line.length).toBeLessThanOrEqual(300);
  });
});
