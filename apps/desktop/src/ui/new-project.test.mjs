import { describe, expect, it } from 'vitest';
import { NEW_STATE, REPO_ONLY_STEPS, STEPS, canGoNext, createPlan, drive, moveChoice, repoChoices, repoNameFrom, retryFailed, runOutcome, skipFailed, startRun, stepProblem, storageChoices, summary, syncNote } from './new-project.mjs';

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
    expect(summary(s, ctx).map(([k]) => k)).toEqual(['Name', 'Files', 'Repository', 'Team', 'Friends']);
  });

  it('shows unavailable storage with its reason and a way to sign in', () => {
    const out = storageChoices({ teams: 'signed_out' });
    expect(out.map((c) => [c.id, c.available])).toEqual([['local', true], ['cloud', false], ['server', false]]);
    expect(out[1]).toMatchObject({ reason: 'Sign in to your 0rqestra account first.', signIn: true });
    expect(storageChoices({ teams: null })[1]).toMatchObject({ available: false, reason: expect.stringMatching(/not connected/), signIn: false });
    expect(stepProblem('storage', { ...NEW_STATE, storage: 'cloud' }, { teams: 'signed_out' })).toMatch(/Sign in/);
    expect(storageChoices({ teams: 'signed_in' }).every((c) => c.available)).toBe(true);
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
    expect(cards[0]).toMatchObject({ id: 'new-github', available: false, reason: expect.stringMatching(/already a checkout of SEASTICK\/0rqestra/) });
    expect(cards[1]).toMatchObject({ id: 'existing', available: true, detail: expect.stringMatching(/checkout of SEASTICK\/0rqestra/) });
    // Even without gh: the remote is already there.
    expect(repoChoices({ github: { installed: false, signedIn: false }, folder })[1].available).toBe(true);
    const s = { ...NEW_STATE, name: 'x', storage: 'local', folder, repo: 'existing', existing: { kind: 'remote', fullName: 'SEASTICK/0rqestra' } };
    expect(createPlan(s).map((p) => p.id)).toEqual(['folder', 'repo']);
    expect(summary(s)[2][1]).toMatch(/existing remote/);
  });

  it('local git only runs git init and nothing on GitHub', () => {
    const s = { ...NEW_STATE, name: 'x', storage: 'local', repo: 'local-git' };
    expect(createPlan(s)).toEqual([{ id: 'folder', label: 'Create folder' }, { id: 'repo', label: 'Start version history (git init)' }]);
    expect(summary(s)[2][1]).toMatch(/Nothing is sent to GitHub/);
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
    expect(summary(s, { repoOnly: true }).map(([k]) => k)).toEqual(['Repository']);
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
    expect(runOutcome(run)).toMatch(/without: Create github.com\/a\/b, First commit and push\. Add a repository later/);
  });
});
