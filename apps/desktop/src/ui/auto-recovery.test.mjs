import { describe, expect, it } from 'vitest';
import { autoRecovery, CHAIN_MICROS, chainFor, chainOf, MAX_AUTO_REPLANS, newTeamRun, runCostMicros, startChain } from './live-chat.mjs';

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
    expect(r.chain).toEqual({ id: 'run-1', replans: 1, spentCalls: 6, spentMicros: 0 });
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
    expect(autoRecovery(near).chain).toEqual({ id: 'run-0', replans: 2, spentCalls: 18, spentMicros: 0 });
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
    expect(chainOf(newTeamRun('r3', plan, 0))).toEqual({ id: 'r3', replans: 0, spentCalls: 0, spentMicros: 0 });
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

describe("the chain's cost budget", () => {
  const usage = (...costs) => costs.map((c, seq) => ({ seq, costMicros: c }));
  it('adds each run\'s cost (work, reviews and tests) and stops re-planning at the budget', () => {
    const run = finished('failed', [{ status: 'failed' }, { status: 'done' }], { usageEntries: usage(300_000, 200_000, null), chain: { id: 'run-0', replans: 1, spentCalls: 4, spentMicros: 900_000 } });
    expect(runCostMicros(run)).toBe(500_000);
    expect(autoRecovery(run).chain).toEqual({ id: 'run-0', replans: 2, spentCalls: 10, spentMicros: 1_400_000 });
    const over = { ...run, usageEntries: usage(CHAIN_MICROS) };
    expect(autoRecovery(over)).toMatchObject({ replan: false, why: 'budget' });
  });
  it('counts the plan\'s own planning (the first plan and every re-plan) when a run starts', () => {
    const lead = { id: 'a', kind: 'assistant', usage: { chargedMicros: 40_000 } };
    expect(startChain(null, 'run-1', lead)).toEqual({ id: 'run-1', replans: 0, spentCalls: 0, spentMicros: 40_000 });
    expect(startChain({ id: 'run-0', replans: 1, spentCalls: 9, spentMicros: 1_000_000 }, 'run-2', lead)).toEqual({ id: 'run-0', replans: 1, spentCalls: 9, spentMicros: 1_040_000 });
    const planner = { id: 'a', kind: 'assistant', planning: { status: 'done', usage: { chargedMicros: 25_000 } } };
    expect(startChain(null, 'r', planner).spentMicros).toBe(25_000);
    // A subscription reports no cost.
    expect(startChain(null, 'r', { id: 'a', kind: 'assistant', usage: { inputTokens: 5 } }).spentMicros).toBe(0);
  });
  it('keeps the spent cost on the run card', () => {
    expect(chainOf(newTeamRun('r', plan, 0, null, null, { id: 'c', replans: 1, spentCalls: 2, spentMicros: 7 })).spentMicros).toBe(7);
  });
});
