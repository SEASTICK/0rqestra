import { describe, expect, it } from 'vitest';
import { autoRecovery, chainFor, chainOf, MAX_AUTO_REPLANS, newTeamRun } from './live-chat.mjs';

const plan = { goal: 'Padel booking', tasks: [
  { id: 'db', title: 'Database', role: 'Developer', deliverables: ['db.sql'] },
  { id: 'ui', title: 'Booking page', role: 'Developer', deliverables: ['index.html'] },
] };
const finished = (status, tasks, extra = {}) => ({ ...newTeamRun('run-1', plan, 0), status, calls: 6, ...extra, tasks: newTeamRun('run-1', plan, 0).tasks.map((t, i) => ({ ...t, ...tasks[i] })) });

describe('autoRecovery', () => {
  it('re-plans a failed run with its open requirements and starts a chain', () => {
    const r = autoRecovery(finished('failed', [{ status: 'done' }, { status: 'failed', reason: { kind: 'review_rejected' } }]));
    expect(r.replan).toBe(true);
    expect(r.requirements.map((x) => x.title)).toEqual(['Booking page']);
    expect(r.chain).toEqual({ id: 'run-1', replans: 1, spentCalls: 6 });
  });
  it('follows up work that finished without verification', () => {
    const r = autoRecovery(finished('done', [{ status: 'done' }, { status: 'unverified' }]));
    expect(r.replan).toBe(true);
    expect(r.requirements[0]).toMatchObject({ title: 'Booking page', verify: true });
  });
  it('does nothing for a finished, verified run or after Stop', () => {
    expect(autoRecovery(finished('done', [{ status: 'done' }, { status: 'done' }]))).toMatchObject({ replan: false, why: 'done' });
    expect(autoRecovery(finished('stopped', [{ status: 'done' }, { status: 'failed' }]))).toMatchObject({ replan: false, why: 'stopped' });
  });
  it('leaves a problem only the person can solve to the person', () => {
    const r = autoRecovery(finished('failed', [{ status: 'done' }, { status: 'blocked', reason: { kind: 'signed_out' } }]));
    expect(r).toMatchObject({ replan: false, why: 'person', task: 'Booking page', kind: 'signed_out' });
  });
  it('stops after two re-plans in the same chain', () => {
    const run = finished('failed', [{ status: 'failed' }, { status: 'done' }], { chain: { id: 'run-0', replans: MAX_AUTO_REPLANS, spentCalls: 4 } });
    expect(autoRecovery(run)).toMatchObject({ replan: false, why: 'replans' });
  });
  it('shares one request budget across the chain', () => {
    const near = finished('failed', [{ status: 'failed' }, { status: 'done' }], { chain: { id: 'run-0', replans: 1, spentCalls: 12 } });
    expect(autoRecovery(near).chain).toEqual({ id: 'run-0', replans: 2, spentCalls: 18 });
    const spent = finished('failed', [{ status: 'failed' }, { status: 'done' }], { calls: 10, chain: { id: 'run-0', replans: 1, spentCalls: 15 } });
    expect(autoRecovery(spent)).toMatchObject({ replan: false, why: 'budget' });
  });
});

describe('chains', () => {
  it('a plan continues the chain its user message carried', () => {
    const chain = { id: 'run-0', replans: 1, spentCalls: 7 };
    const messages = [{ id: 'u', kind: 'user', text: 'x', chain }, { id: 'a', kind: 'assistant' }];
    expect(chainFor(messages, 'a')).toEqual(chain);
    expect(chainFor([{ id: 'u', kind: 'user' }, { id: 'a', kind: 'assistant' }], 'a')).toBe(null);
    expect(chainOf(newTeamRun('r2', plan, 0, null, null, chain)).id).toBe('run-0');
    expect(chainOf(newTeamRun('r3', plan, 0))).toEqual({ id: 'r3', replans: 0, spentCalls: 0 });
  });
});

import { applyTeamEvent } from './live-chat.mjs';
describe('pause', () => {
  it('marks a run paused and clears it when it resumes or ends', () => {
    let run = newTeamRun('r', plan, 0);
    run = applyTeamEvent(run, { type: 'paused', paused: true });
    expect(run.paused).toBe(true);
    expect(applyTeamEvent(run, { type: 'paused', paused: false }).paused).toBe(false);
    expect(applyTeamEvent(run, { type: 'run-finished', status: 'stopped', summary: '', files: [], calls: 2, usage: null }).paused).toBe(false);
  });
});
