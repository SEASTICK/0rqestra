import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HOST_LABEL, HOST_STATES, buildLogPanel, hostAddress, hostControls, hostLine, hostLogLines, hostedProduct, requestProblem, runsElsewhere, runtimeLogPanel, shareChoices, sourceNote, startsByItself, remoteStage } from './hosting-ui.mjs';

const status = (state, extra = {}) => ({ state, version: null, url: null, owned: true, pending: null, lastError: null, versions: [], ...extra });
const URL = 'https://padel-12345678.sites.test/';
// The action buttons that are on (the logs, the files and the secrets are checked on their own below).
const ACTIONS = ['run', 'stop', 'restart', 'deploy', 'share', 'copyLink', 'open', 'rollback'];
const on = (c) => Object.entries(c).filter(([k, v]) => v === true && ACTIONS.includes(k)).map(([k]) => k).sort();

describe('hosted project controls', () => {
  it('has a label for every state the backend can report', () => {
    for (const s of HOST_STATES) expect(HOST_LABEL[s]).toBeTruthy();
    expect(hostLine({})).toBe('Not deployed');
    expect(hostLine({ state: 'made-up' })).toBe('Not deployed');
  });

  it('offers only Deploy for a project that is not deployed', () => {
    expect(on(hostControls(status('not_deployed')))).toEqual(['deploy']);
  });

  it('waits while something is going on', () => {
    for (const s of ['queued', 'building', 'starting']) expect(on(hostControls(status(s, { versions: [1] })))).toEqual([]);
  });

  it('lets a running project be stopped, restarted, shared, opened, redeployed and rolled back', () => {
    expect(on(hostControls(status('running', { version: 2, url: URL, versions: [1, 2] })))).toEqual(['copyLink', 'deploy', 'open', 'restart', 'rollback', 'share', 'stop']);
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1] })))).not.toContain('rollback');
  });

  it('keeps the address usable while an update is built, because the old version still serves', () => {
    expect(on(hostControls(status('updating', { version: 1, url: URL, versions: [1] })))).toEqual(['copyLink', 'open', 'share']);
    expect(on(hostControls(status('updating', { version: null, url: URL, versions: [] })))).toEqual([]);
  });

  it('can run a stopped project that has a version, and restart or redeploy a failed one', () => {
    expect(on(hostControls(status('stopped', { versions: [1] })))).toEqual(['deploy', 'run']);
    expect(on(hostControls(status('stopped')))).toEqual(['deploy']);
    expect(on(hostControls(status('failed', { versions: [1] })))).toEqual(['deploy', 'restart', 'run']);
  });

  it('turns every hosting control off when the project is shown as running on this computer', () => {
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1] }), { where: 'local' }))).toEqual([]);
  });

  it('lets a member of a shared project open it and, as an editor, control it, but never share or make links; a viewer can only open it', () => {
    const member = status('running', { version: 1, url: URL, versions: [1, 2], owned: false, access: 'shared' });
    expect(on(hostControls(member))).toEqual(['deploy', 'open', 'restart', 'rollback', 'stop']);
    expect(on(hostControls(member, { canEdit: false }))).toEqual(['open']);
    // Someone else's private project is not theirs to control.
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1], owned: false, access: 'private' })))).toEqual(['open']);
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1], pending: { action: 'deploy', status: 'queued' } })))).toEqual(['copyLink', 'open', 'share']);
    expect(on(hostControls(status('stopped', { versions: [1], owned: false, access: 'shared' })))).toEqual(['deploy', 'run']);
    expect(on(hostControls(status('running', { version: 1, url: null, versions: [1] })))).toEqual(['deploy', 'restart', 'stop']);
  });
});

describe('a hosted project that is only seen inside the app', () => {
  const inApp = (extra = {}) => status('running', { version: 1, versions: [1], inApp: true, ...extra });

  it('is opened here, with no address, no link and nothing to share, by the owner and by every member', () => {
    expect(on(hostControls(inApp()))).toEqual(['deploy', 'open', 'restart', 'stop']);
    // A worker that has not been told yet still reports an address: it is not offered.
    expect(on(hostControls(inApp({ url: URL })))).toEqual(['deploy', 'open', 'restart', 'stop']);
    expect(hostAddress(inApp({ url: URL }), URL)).toBeNull();
    expect(on(hostControls(inApp({ owned: false, access: 'shared' }), { canEdit: false }))).toEqual(['open']);
  });

  it('cannot be opened before it runs', () => {
    for (const s of ['not_deployed', 'queued', 'building', 'starting', 'stopped', 'failed']) expect(hostControls(status(s, { versions: [1], inApp: true })).open).toBe(false);
    expect(hostControls(status('updating', { version: 1, versions: [1], inApp: true })).open).toBe(true);
    expect(hostControls(inApp(), { where: 'local' }).open).toBe(false);
  });
});

describe('which of a project’s products can be hosted', () => {
  const S = '30000000-0000-4000-8000-000000000002';
  const node = { sharedProjectId: S, key: '0123456789abcdef', artifactId: 'a', hosting: null, remoteOnly: false };

  it('hosts a plain website as well as an app, a shared one under its own name', () => {
    expect(hostedProduct({ projectId: 'padel', kind: 'app', folder: '' })).toEqual({ projectId: 'padel', shared: null, root: null });
    expect(hostedProduct({ projectId: 'padel', kind: 'web', folder: '', shared: node })).toEqual({ projectId: `${S}-0123456789abcdef`, shared: { sharedProjectId: S, key: '0123456789abcdef' }, root: null });
  });

  it('says which folder one lies in, so a deploy does not put the rest of the project on the server', () => {
    for (const kind of ['web', 'app']) expect(hostedProduct({ projectId: 'padel', kind, folder: 'apps/site' }).root).toBe('apps/site');
  });

  it('has no hosting for a report, or for something that belongs to no project', () => {
    expect(hostedProduct({ projectId: 'padel', kind: 'document', folder: 'rapport' })).toBeNull();
    expect(hostedProduct({ kind: 'web', folder: '' })).toBeNull();
    expect(hostedProduct(null)).toBeNull();
  });

  it('is what the preview shows, for every product of the project', () => {
    const read = (f) => readFileSync(new global.URL(f, import.meta.url), 'utf8');
    expect(read('./Preview.jsx')).toMatch(/const hosted = hostedProduct\(product\);/);
    expect(read('./Preview.jsx')).toMatch(/\{hosted && <HostingBar \{\.\.\.hosted\} /);
    expect(read('./HostingBar.jsx')).toMatch(/api\.request\(projectId, action, action === 'deploy' && root \? \{ root \} : null, shared\)/);
    expect(read('./App.jsx')).toMatch(/mergeProducts\(productInfo\.products,project\.messages\)\.map\(p=>\(\{\.\.\.p,projectId:project\.id,/);
  });
});

describe('what is shown', () => {
  it('says why a project failed, and shows the version of a running one', () => {
    expect(hostLine(status('failed', { lastError: 'npm run build failed (exit 1).' }))).toBe('Failed: npm run build failed (exit 1).');
    expect(hostLine(status('running', { version: 3 }))).toBe('Running · version 3');
    expect(hostLine(status('running', { version: 3, lastError: 'The new version did not answer.' }))).toBe('Running: The new version did not answer.');
    expect(hostLine(status('failed', { lastError: 'x'.repeat(1000) })).length).toBeLessThan(260);
  });

  // A deploy that is turned away before anything is built leaves the project's state as it was, so the state line alone says nothing.
  const asked = (action, status, message) => ({ pending: { action, status, message } });
  const NO_FILES = 'The project has no files in the workspace yet.';

  it('says why a deploy was turned away before anything was built', () => {
    const v = status('not_deployed', asked('deploy', 'failed', NO_FILES));
    expect(hostLine(v)).toBe('Not deployed');
    expect(requestProblem(v)).toBe(`Deploy failed: ${NO_FILES}`);
    expect(requestProblem(status('running', { version: 1, ...asked('deploy', 'failed', 'Only 1 projects can run at once. Stop one first.') }))).toMatch(/^Deploy failed: Only 1 projects/);
  });

  it('names a refused command as its button does', () => {
    expect(['start', 'stop', 'restart', 'rollback', 'made-up'].map((a) => requestProblem(status('stopped', asked(a, 'failed', 'No.'))))).toEqual(['Run failed: No.', 'Stop failed: No.', 'Restart failed: No.', 'Previous version failed: No.', 'The last command failed: No.']);
  });

  it('does not say the same reason twice, and says nothing about a command that waits, runs or went well', () => {
    const why = 'npm run build failed (exit 1).';
    expect(requestProblem(status('failed', { lastError: why, ...asked('deploy', 'failed', why) }))).toBeNull();
    // The state's reason is cut shorter than the command's.
    expect(requestProblem(status('failed', { lastError: 'x'.repeat(300), ...asked('deploy', 'failed', 'x'.repeat(500)) }))).toBeNull();
    for (const s of ['queued', 'running', 'done']) expect(requestProblem(status('not_deployed', asked('deploy', s, NO_FILES)))).toBeNull();
    for (const v of [null, {}, status('not_deployed'), status('not_deployed', asked('deploy', 'failed', null)), status('not_deployed', asked('deploy', 'failed', '  '))]) expect(requestProblem(v)).toBeNull();
    expect(requestProblem(status('not_deployed', asked('deploy', 'failed', 'x'.repeat(500)))).length).toBeLessThan(260);
  });

  it('shows the reason in the hosting row', () => {
    const bar = readFileSync(new globalThis.URL('./HostingBar.jsx', import.meta.url), 'utf8');
    expect(bar).toMatch(/const refused = requestProblem\(view\);/);
    expect(bar).toMatch(/\{refused && [^\n]*className="hosting-error" role="status">\{refused\}</);
  });

  it('shows an address only while it works and only a plain https one', () => {
    const live = status('running', { version: 1 });
    expect(hostAddress(live, 'https://padel-12345678.sites.test/')).toBe('https://padel-12345678.sites.test/');
    expect(hostAddress(status('stopped'), 'https://padel-12345678.sites.test/')).toBeNull();
    for (const bad of ['http://x.test/', 'javascript:alert(1)', 'https://user:pw@x.test/', 'not a url', null, 5]) expect(hostAddress(live, bad)).toBeNull();
  });

  it('asks for confirmation before anything becomes public', () => {
    const c = shareChoices('private');
    expect(c.map((x) => x.id)).toEqual(['private', 'shared', 'public']);
    expect(c.find((x) => x.current).id).toBe('private');
    expect(c.filter((x) => x.confirm).map((x) => x.id)).toEqual(['public']);
  });

  it('cleans the log lines it shows', () => {
    expect(hostLogLines(['ok', 'a\u001b[31mred\u0000', 'x'.repeat(900)]).map((l) => l.length)).toEqual([2, 8, 400]);
    expect(hostLogLines(null)).toEqual([]);
    expect(hostLogLines(Array.from({ length: 500 }, (_, i) => `l${i}`), 50)).toHaveLength(50);
  });
});

describe('files, logs and secrets in the hosting row', () => {
  const entry = (attempt, ok, lines = [`build ${attempt}`]) => ({ attempt, ok, at: '2026-12-22T10:00:00Z', lines });

  it('offers Open Files for a shared app whatever state the hosting is in, in either place, and never for one without a shared project', () => {
    for (const s of HOST_STATES) {
      expect(hostControls(status(s), { hasFiles: true }).openFiles, s).toBe(true);
      expect(hostControls(status(s), { hasFiles: true, where: 'local' }).openFiles, s).toBe(true);
      expect(hostControls(status(s), { hasFiles: false }).openFiles, s).toBe(false);
    }
    expect(hostControls(status('not_deployed'), { hasFiles: true, canEdit: false, }).openFiles).toBe(true);
    expect(hostControls(status('failed', { access: 'shared', owned: false }), { hasFiles: true, canEdit: false }).openFiles).toBe(true);
  });

  it('offers the logs and the secrets to the owner and to editors only, and only for the remote hosting', () => {
    const mine = hostControls(status('running', { url: URL, version: 1, versions: [1] }));
    expect([mine.buildLog, mine.runtimeLog, mine.secrets]).toEqual([true, true, true]);
    const editor = hostControls(status('running', { owned: false, access: 'shared', url: URL, version: 1 }), { canEdit: true });
    expect([editor.buildLog, editor.runtimeLog, editor.secrets]).toEqual([true, true, true]);
    const viewer = hostControls(status('running', { owned: false, access: 'shared', url: URL, version: 1 }), { canEdit: false });
    expect([viewer.buildLog, viewer.runtimeLog, viewer.secrets]).toEqual([false, false, false]);
    const stranger = hostControls(status('running', { owned: false, access: 'private', url: URL, version: 1 }), { canEdit: true });
    expect([stranger.buildLog, stranger.runtimeLog, stranger.secrets]).toEqual([false, false, false]);
    const local = hostControls(status('running', { url: URL, version: 1 }), { where: 'local' });
    expect([local.buildLog, local.runtimeLog, local.secrets]).toEqual([false, false, false]);
  });

  it('calls the same button Deploy the first time and Redeploy after that', () => {
    expect(hostControls(status('not_deployed')).deployLabel).toBe('Deploy');
    expect(hostControls(status('running', { version: 2, versions: [1, 2], url: URL })).deployLabel).toBe('Redeploy');
    expect(hostControls(status('failed', { versions: [1] })).deployLabel).toBe('Redeploy');
    expect(hostControls(status('stopped', { versions: [3] })).deployLabel).toBe('Redeploy');
  });

  it('shows the build log of the latest attempt, with the earlier ones to choose from, and says what happened to each', () => {
    const p = buildLogPanel({ entries: [entry(3, false, ['$ npm ci', 'boom']), entry(2, true), entry(1, true)] });
    expect(p.status).toBe('Build 3 failed');
    expect(p.lines).toEqual(['$ npm ci', 'boom']);
    expect(p.picks.map((x) => [x.attempt, x.selected, x.label])).toEqual([[3, true, 'Build 3 · failed · latest'], [2, false, 'Build 2 · succeeded'], [1, false, 'Build 1 · succeeded']]);
    const earlier = buildLogPanel({ entries: [entry(3, false), entry(2, true, ['ok'])] }, 2);
    expect(earlier.lines).toEqual(['ok']);
    expect(earlier.picks.find((x) => x.selected).attempt).toBe(2);
    // A choice that is no longer there falls back to the latest.
    expect(buildLogPanel({ entries: [entry(3, true)] }, 9).picks[0].attempt).toBe(3);
    expect(buildLogPanel({ entries: [entry(4, null)] }).status).toBe('Build 4 running');
  });

  it('says plainly when there is no build log, and when a build printed nothing', () => {
    expect(buildLogPanel({ entries: [] }, null, status('not_deployed')).empty).toMatch(/Nothing has been built yet/);
    expect(buildLogPanel({ entries: [] }, null, status('building')).empty).toMatch(/No build log has arrived yet/);
    expect(buildLogPanel(null).lines).toEqual([]);
    expect(buildLogPanel({ entries: [entry(1, true, [])] }).empty).toBe('This build printed nothing.');
  });

  it('shows the runtime log apart from the build log, and says clearly when nothing runs', () => {
    const live = runtimeLogPanel({ entries: [entry(0, null, ['listening', 'GET / 200'])] }, status('running'));
    expect(live).toMatchObject({ title: 'Runtime log', lines: ['listening', 'GET / 200'], status: 'Live', empty: null });
    expect(runtimeLogPanel({ entries: [entry(0, null, ['crashed'])] }, status('failed')).status).toMatch(/Failed: the last lines/);
    expect(runtimeLogPanel({ entries: [entry(0, null, ['bye'])] }, status('stopped')).status).toMatch(/Stopped/);
    const said = Object.fromEntries(HOST_STATES.map((s) => [s, runtimeLogPanel({ entries: [] }, status(s)).empty]));
    expect(said.not_deployed).toMatch(/Nothing runs yet. Deploy/);
    expect(said.building).toMatch(/still being built/);
    expect(said.running).toMatch(/not printed anything/);
    expect(said.failed).toMatch(/failed before it printed/);
    for (const s of HOST_STATES) expect(said[s], s).toBeTruthy();
    expect(buildLogPanel({ entries: [entry(1, true, ['build only'])] }).lines).not.toEqual(runtimeLogPanel({ entries: [entry(0, null, ['runtime only'])] }).lines);
  });

  it('cuts a log to what a window shows: 200 lines of 400 characters without control characters', () => {
    const many = Array.from({ length: 300 }, (_, i) => `l${i}`);
    const p = runtimeLogPanel({ entries: [entry(0, null, [...many, 'x'.repeat(900), 'bell\u0007'])] }, status('running'));
    expect(p.lines).toHaveLength(200);
    expect(p.lines.at(-1)).toBe('bell');
    expect(p.lines.at(-2)).toHaveLength(400);
  });
});

describe('which files the running version was built from', () => {
  const run = (workspaceVersion) => status('running', { version: 2, workspaceVersion });
  const live = (head, sync = { pending: 0, conflicts: 0 }) => ({ head, sync });
  const levels = (n) => n.map((x) => x.level);

  it('says the running version is built from the current files when the versions are the same', () => {
    const n = sourceNote(run(12), live(12));
    expect(n).toEqual([{ level: 'ok', text: 'Built from the current files (workspace version 12).' }]);
  });

  it('warns, with both versions, when the files have moved on since the running version was built', () => {
    const n = sourceNote(run(12), live(15));
    expect(levels(n)).toEqual(['warn']);
    expect(n[0].text).toMatch(/workspace version 12; the files are at 15 now\. Redeploy/);
  });

  it('says so, and does not claim anything, when this computer has read less than the deploy used', () => {
    expect(sourceNote(run(15), live(12))).toEqual([{ level: 'info', text: 'Built from workspace version 15; this computer has read up to 12.' }]);
  });

  it('says only what it knows when the live view has not read anything yet, and nothing when it knows nothing', () => {
    expect(sourceNote(run(12), live(null))).toEqual([{ level: 'info', text: 'Built from workspace version 12.' }]);
    expect(sourceNote(run(null), live(12))).toEqual([]);
    expect(sourceNote(run(12), null)).toEqual([]);
    expect(sourceNote(run(12), undefined)).toEqual([]);
  });

  it('warns that changes made on this computer are not in the workspace, so a deploy leaves them out, also before anything is deployed', () => {
    const one = sourceNote(status('not_deployed'), live(3, { pending: 1, conflicts: 0 }));
    expect(one).toEqual([{ level: 'warn', text: '1 change on this computer is not in the workspace yet. A deploy will not include it.' }]);
    const many = sourceNote(run(3), live(3, { pending: 4, conflicts: 0 }));
    expect(many[0]).toEqual({ level: 'warn', text: '4 changes on this computer are not in the workspace yet. A deploy will not include them.' });
    expect(levels(many)).toEqual(['warn', 'ok']);
  });

  it('warns about files changed on both sides, and that a deploy uses the workspace version of them', () => {
    const n = sourceNote(run(3), live(3, { pending: 0, conflicts: 2 }));
    expect(n[0].text).toBe("2 files were changed on both sides and are waiting for a choice. A deploy uses the workspace's version.");
    expect(sourceNote(run(3), live(3, { pending: 0, conflicts: 1 }))[0].text).toMatch(/^1 file was changed on both sides and is waiting/);
  });

  it('does not take anything but whole numbers from what it is given', () => {
    for (const bad of [-1, 1.5, NaN, Infinity, '12', {}, [], true]) {
      expect(sourceNote(run(bad), live(12))).toEqual([]);
      expect(sourceNote(run(12), live(bad))).toEqual([{ level: 'info', text: 'Built from workspace version 12.' }]);
      expect(sourceNote(status('not_deployed'), live(1, { pending: bad, conflicts: bad }))).toEqual([]);
    }
  });

  it('says nothing about a built version for a project that is not running or stopped', () => {
    for (const s of ['not_deployed', 'queued', 'building', 'starting', 'failed']) expect(sourceNote(status(s, { workspaceVersion: 5 }), live(5)), s).toEqual([]);
  });
});

describe('starting a cloud app without a first Deploy', () => {
  const live = { head: null, sync: { pending: 0, conflicts: 0, files: 3 } };
  const owner = { wanted: true, shared: { sharedProjectId: 'p', key: 'k' } };
  it('asks once the files are in the workspace', () => {
    expect(startsByItself(status('not_deployed'), live, owner)).toBe(true);
  });
  it('does not ask for another project, a viewer, unsent or empty files, or after anything was asked', () => {
    for (const [view, files, opts] of [
      [status('not_deployed'), live, { ...owner, wanted: false }],
      [status('not_deployed'), live, { ...owner, canEdit: false }],
      [status('not_deployed'), live, { ...owner, shared: null }],
      [status('not_deployed'), null, owner],
      [status('not_deployed'), { ...live, sync: null }, owner],
      [status('not_deployed'), { sync: { ...live.sync, files: 0 } }, owner],
      [status('not_deployed'), { sync: { ...live.sync, pending: 1 } }, owner],
      [status('not_deployed'), { sync: { ...live.sync, conflicts: 1 } }, owner],
      [status('not_deployed', { pending: { status: 'queued' } }), live, owner],
      [status('not_deployed', { lastError: 'No files.' }), live, owner],
      [status('stopped'), live, owner],
      [status('failed'), live, owner],
      [null, live, owner],
    ]) expect(startsByItself(view, files, opts)).toBe(false);
  });
});

describe('what the preview panel shows while Remote is chosen', () => {
  const inApp = (state, extra = {}) => status(state, { inApp: true, ...extra });
  it('is the running app, with its version so that a new one is loaded', () => {
    expect(remoteStage(inApp('running', { version: 4 }))).toMatchObject({ live: true, version: 4 });
    expect(remoteStage(inApp('updating', { version: 4 }))).toMatchObject({ live: true, version: 4 });
  });
  it('says why there is no running app instead of showing the files on this computer', () => {
    expect(remoteStage(inApp('stopped'))).toEqual({ live: false, version: null, line: 'Stopped' });
    expect(remoteStage(inApp('failed', { lastError: 'No files.' })).line).toContain('No files.');
  });
  it('does not show a paused app, so that looking at the project does not start it', () => {
    expect(remoteStage(inApp('running', { version: 4, asleep: true }))).toEqual({ live: false, version: null, line: 'Paused to save resources · starts when someone opens it' });
  });
  it('keeps the local preview with Local, before a first deploy, and where an app opens in a browser', () => {
    expect(remoteStage(inApp('running', { version: 1 }), 'local')).toBe(null);
    expect(remoteStage(inApp('not_deployed'))).toBe(null);
    expect(remoteStage(status('running', { version: 1 }))).toBe(null);
    expect(remoteStage(null)).toBe(null);
  });
});

describe('an app that cannot run on this computer', () => {
  it('is a shared node without files here, or an app that is only in the cloud copy', () => {
    expect(runsElsewhere({ shared: { remoteOnly: true } })).toBe(true);
    expect(runsElsewhere({ cloudOnly: true, shared: { remoteOnly: false } })).toBe(true);
    expect(runsElsewhere({ cloudOnly: true })).toBe(true);
    expect(runsElsewhere({ shared: { remoteOnly: false } })).toBe(false);
    expect(runsElsewhere({ kind: 'app' })).toBe(false);
    expect(runsElsewhere(null)).toBe(false);
  });
});
