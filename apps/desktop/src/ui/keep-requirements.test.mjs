import { describe, expect, it } from 'vitest';
import { keepRequirements, outstandingRequirements, replanMessage, requirementsFor } from './live-chat.mjs';

// The padel booking run that lost its front end, admin view and README on re-planning.
const run = {
  goal: 'Padel booking platform', summary: '3 of 4 tasks finished.', files: [{ path: 'app/main.py' }],
  tasks: [
    { id: 't1', title: 'API', role: 'Developer', status: 'done', deliverables: ['app/main.py'], files: [{ path: 'app/main.py' }] },
    { id: 't2', title: 'Front end and admin view', role: 'Developer', status: 'failed', deliverables: ['web/index.html', 'web/admin.html'] },
    { id: 't3', title: 'README', role: 'Writer', status: 'waiting', deliverables: ['README.md'] },
    { id: 't4', title: 'Tests', role: 'Tester', status: 'blocked', deliverables: ['tests/test_api.py'] },
  ],
};

describe('keeping every requirement through a re-plan', () => {
  it('lists the open requirements of a run, never the finished ones', () => {
    expect(outstandingRequirements(run).map((r) => r.title)).toEqual(['Front end and admin view', 'README', 'Tests']);
  });

  it('names every open requirement and the original goal in the re-plan message', () => {
    const text = replanMessage(run);
    for (const d of ['web/index.html', 'web/admin.html', 'README.md', 'tests/test_api.py']) expect(text).toContain(d);
    expect(text).toContain('Keep the goal "Padel booking platform"');
  });

  it('adds back what a new plan dropped, and only that', () => {
    const plan = { goal: 'Fix the tests', tasks: [{ id: 'a', title: 'Fix tests', role: 'Tester', deliverables: ['./tests/test_api.py'], dependsOn: [] }] };
    const { plan: kept, added } = keepRequirements(plan, outstandingRequirements(run));
    expect(added).toEqual(['Front end and admin view', 'README']);
    expect(kept.tasks.flatMap((t) => t.deliverables)).toEqual(['./tests/test_api.py', 'web/index.html', 'web/admin.html', 'README.md']);
    expect(new Set(kept.tasks.map((t) => t.id)).size).toBe(kept.tasks.length);
  });

  it('leaves a plan that covers everything as it is', () => {
    const plan = { goal: 'g', tasks: [{ id: 'a', title: 'All', role: 'Developer', deliverables: ['web/index.html', 'web/admin.html', 'README.md', 'tests/test_api.py'] }] };
    const r = keepRequirements(plan, outstandingRequirements(run));
    expect(r.plan).toBe(plan);
    expect(r.added).toEqual([]);
  });

  it('joins what does not fit into one last task, so a plan keeps at most 8 tasks', () => {
    const plan = { goal: 'g', tasks: Array.from({ length: 7 }, (_, i) => ({ id: `x${i}`, title: `T${i}`, role: 'Developer', deliverables: [`f${i}.py`] })) };
    const { plan: kept } = keepRequirements(plan, outstandingRequirements(run));
    expect(kept.tasks).toHaveLength(8);
    expect(kept.tasks[7].title).toMatch(/^Remaining: /);
    expect(kept.tasks[7].deliverables).toEqual(['web/index.html', 'web/admin.html', 'README.md', 'tests/test_api.py']);
  });

  it('takes the requirements from the re-plan request just before the reply', () => {
    const messages = [{ id: 'u0', kind: 'user', text: 'hi' }, { id: 'u1', kind: 'user', text: 'replan', requirements: [{ title: 'README', role: 'Writer', deliverables: ['README.md'] }] }, { id: 'm1', kind: 'assistant' }];
    expect(requirementsFor(messages, 'm1').map((r) => r.title)).toEqual(['README']);
    expect(requirementsFor([{ id: 'u', kind: 'user', text: 'x' }, { id: 'm', kind: 'assistant' }], 'm')).toEqual([]);
  });
});
