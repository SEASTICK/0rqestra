import { describe, expect, it } from 'vitest';
import { runEndMessage, runFiles, runStatusLine } from './calm-run.mjs';

const task = (id, status, more = {}) => ({ id, title: `Part ${id}`, role: 'Developer', status, agentId: 'dev', files: [], ...more });
const run = (status, tasks, more = {}) => ({ id: 'r', status, goal: 'Padel', tasks, files: [], startedAt: 1, ...more });

describe('runStatusLine', () => {
  it('names the one agent at work, its tool, and the progress', () => {
    const s = runStatusLine(run('running', [task('a', 'done'), task('b', 'working', { tool: 'codex' })]), () => null, () => 'Dev');
    expect(s).toMatchObject({ vendor: 'codex', name: 'Dev (Codex)', activity: 'Working on Part b', progress: '1 of 2' });
  });
  it('says the team when several tools work, and Paused when paused', () => {
    const r = run('running', [task('a', 'working', { tool: 'codex' }), task('b', 'reviewing', { tool: 'claude' })]);
    expect(runStatusLine(r)).toMatchObject({ orqestra: true, name: 'The team', activity: '2 agents working' });
    expect(runStatusLine({ ...r, paused: true }).activity).toBe('Paused');
  });
});

describe('runEndMessage', () => {
  it('says done only when every part is done and checked', () => {
    expect(runEndMessage(run('done', [task('a', 'done'), task('b', 'done')]))).toEqual({ tone: 'done', text: 'Done. All 2 parts are finished and checked.' });
  });
  it('never presents unverified work as finished', () => {
    const m = runEndMessage(run('done', [task('a', 'done'), task('b', 'unverified')], { autoReplan: { stopped: 'replans' } }));
    expect(m.tone).toBe('unverified');
    expect(m.text).toContain('could not be verified');
    expect(m.text).not.toMatch(/^Done/);
  });
  it('reads as progress while another round is planned', () => {
    const m = runEndMessage(run('failed', [task('a', 'done'), task('b', 'failed')], { autoReplan: 'sent' }));
    expect(m).toEqual({ tone: 'working', text: '1 of 2 parts are finished. I am planning another round for “Part b”.' });
  });
  it('explains a final failure: what was finished, what was not and why, and what to do', () => {
    const m = runEndMessage(run('failed', [task('a', 'done'), task('b', 'blocked', { reason: { kind: 'signed_out', title: 'Codex is signed out' } })], { autoReplan: { stopped: 'person' } }));
    expect(m.tone).toBe('failed');
    expect(m.text).toContain('Not finished: 1 of 2 parts are done.');
    expect(m.text).toContain('Finished: “Part a”.');
    expect(m.text).toContain('“Part b” (Codex is signed out)');
    expect(m.text).toContain('Sign the tool in again');
  });
  it('says which parts never started, and what they waited for', () => {
    const m = runEndMessage(run('failed', [task('a', 'failed', { note: 'Tests failed' }), task('b', 'waiting', { dependsOn: ['a'] }), task('c', 'waiting')]));
    expect(m.text).toContain('“Part a” (Tests failed); “Part b” (waited for “Part a”); “Part c” (not started)');
  });
  it('says when the re-plans or the budget ran out', () => {
    expect(runEndMessage(run('failed', [task('a', 'failed')], { autoReplan: { stopped: 'replans' } })).text).toContain('two more rounds');
    expect(runEndMessage(run('failed', [task('a', 'failed')], { autoReplan: { stopped: 'budget' } })).text).toContain('budget');
  });
  it('reports a stop with what was finished', () => {
    expect(runEndMessage(run('stopped', [task('a', 'done'), task('b', 'stopped')])).text).toBe('Stopped. 1 of 2 parts were finished before the stop. Files already written stay in the project folder.');
  });
});

describe('runFiles', () => {
  it('lists each written file once', () => {
    expect(runFiles(run('done', [task('a', 'done', { files: [{ path: 'a.js' }, { path: 'b.js' }] })], { files: [{ path: 'a.js' }] }))).toEqual(['a.js', 'b.js']);
  });
});

describe("the project's tests in the end message", () => {
  const suite = (state, passed, failed) => ({ root: 'padel', kind: 'python', state, passed, failed, note: '', output: '' });
  it('says how many tests passed when the app ran them', () => {
    const m = runEndMessage(run('done', [task('a', 'done')], { tests: { running: false, state: 'passed', note: 'padel: 14 tests passed', suites: [suite('passed', 14, 0)] } }));
    expect(m).toEqual({ tone: 'done', text: "Done. The work is finished and checked. The project's tests pass when the app runs them (14 passed)." });
  });
  it('never says done while the tests fail', () => {
    const m = runEndMessage(run('failed', [task('a', 'done')], { tests: { running: false, state: 'failed', note: 'padel: 1 test failed, 13 passed', suites: [suite('failed', 13, 1)] } }));
    expect(m.tone).not.toBe('done');
    expect(m.text).toMatch(/The project's tests fail when the app runs them \(1 failed, 13 passed\)/);
  });
  it('says plainly when the tests were not run', () => {
    const m = runEndMessage(run('done', [task('a', 'done')], { tests: { running: false, state: 'not_run', note: 'The tests were not run: they run in a locked Docker container, and Docker is not available on this computer.', suites: [suite('not_run', 0, 0)] } }));
    expect(m.text).toMatch(/The project's tests were not run: they run in a locked Docker container/);
  });
  it('shows the tests running in the status line', () => {
    expect(runStatusLine(run('running', [task('a', 'done')], { tests: { running: true } })).activity).toBe("Running the project's tests");
  });
});
