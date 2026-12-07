import { describe, expect, it } from 'vitest';
import { keepRequirements, outstandingRequirements, replanMessage, requirementsFor } from './live-chat.mjs';

// The padel booking run that lost its front end, admin view and README on re-planning.
const run = {
  goal: 'Padel booking platform', summary: '3 of 4 tasks finished.', files: [{ path: 'app/main.py' }],
  tasks: [
    { id: 't1', title: 'API', role: 'Developer', status: 'done', deliverables: ['app/main.py'], files: [{ path: 'app/main.py' }] },
    { id: 't0', title: 'Database', role: 'Database', status: 'unverified', deliverables: ['app/db.py'] },
    { id: 't2', title: 'Front end and admin view', role: 'Developer', status: 'failed', deliverables: ['web/index.html', 'web/admin.html'] },
    { id: 't3', title: 'README', role: 'Writer', status: 'waiting', deliverables: ['README.md'] },
    { id: 't4', title: 'Tests', role: 'Tester', status: 'blocked', deliverables: ['tests/test_api.py'] },
  ],
};

describe('keeping every requirement through a re-plan', () => {
  it('lists the open and the unverified requirements of a run, never the verified ones', () => {
    const r = outstandingRequirements(run);
    expect(r.map((x) => x.title)).toEqual(['Database', 'Front end and admin view', 'README', 'Tests']);
    expect(r.find((x) => x.title === 'Database').verify).toBe(true);
    expect(r.filter((x) => x.verify)).toHaveLength(1);
  });

  it('names every open requirement and the original goal in the re-plan message', () => {
    const text = replanMessage(run);
    for (const d of ['web/index.html', 'web/admin.html', 'README.md', 'tests/test_api.py']) expect(text).toContain(d);
    expect(text).toContain('Keep the goal "Padel booking platform"');
    expect(text).toMatch(/Finished but not verified[^\n]*\n- Database: app\/db.py/);
  });

  it('adds back what a new plan dropped, and only that', () => {
    const plan = { goal: 'Fix the tests', tasks: [{ id: 'a', title: 'Fix tests', role: 'Tester', deliverables: ['./tests/test_api.py'], dependsOn: [] }] };
    const { plan: kept, added } = keepRequirements(plan, outstandingRequirements(run));
    expect(added).toEqual(['Verify: Database', 'Front end and admin view', 'README']);
    expect(kept.tasks.flatMap((t) => t.deliverables)).toEqual(['./tests/test_api.py', 'app/db.py', 'web/index.html', 'web/admin.html', 'README.md']);
    // An unverified requirement comes back as a Tester's task that checks and tests it.
    expect(kept.tasks[1]).toMatchObject({ title: 'Verify: Database', role: 'Tester' });
    expect(new Set(kept.tasks.map((t) => t.id)).size).toBe(kept.tasks.length);
  });

  it('leaves a plan that covers everything as it is', () => {
    const plan = { goal: 'g', tasks: [{ id: 'a', title: 'All', role: 'Developer', deliverables: ['app/db.py', 'web/index.html', 'web/admin.html', 'README.md', 'tests/test_api.py'] }] };
    const r = keepRequirements(plan, outstandingRequirements(run));
    expect(r.plan).toBe(plan);
    expect(r.added).toEqual([]);
  });

  it('never drops a requirement when the plan already has 8 tasks: the task of the same role takes it on', () => {
    const plan = { goal: 'g', tasks: [...Array.from({ length: 7 }, (_, i) => ({ id: `x${i}`, title: `T${i}`, role: 'Developer', goal: `T${i}`, deliverables: [`f${i}.py`] })), { id: 'w', title: 'Docs', role: 'Writer', goal: 'Docs', deliverables: ['docs/a.md'] }] };
    const { plan: kept, added } = keepRequirements(plan, outstandingRequirements(run));
    expect(kept.tasks).toHaveLength(8);
    expect(added).toHaveLength(4);
    const all = kept.tasks.flatMap((t) => t.deliverables);
    for (const d of ['app/db.py', 'web/index.html', 'web/admin.html', 'README.md', 'tests/test_api.py']) expect(all).toContain(d);
    // README (a Writer's requirement) goes to the Writer; the Developer's to the last Developer task.
    expect(kept.tasks[7].deliverables).toContain('README.md');
    expect(kept.tasks[7].goal).toContain('Also: ');
    expect(kept.tasks[6].deliverables).toEqual(['f6.py', 'web/index.html', 'web/admin.html']);
    // The plan given is not changed.
    expect(plan.tasks[6].deliverables).toEqual(['f6.py']);
  });

  it('takes the requirements from the re-plan request just before the reply', () => {
    const messages = [{ id: 'u0', kind: 'user', text: 'hi' }, { id: 'u1', kind: 'user', text: 'replan', requirements: [{ title: 'README', role: 'Writer', deliverables: ['README.md'] }] }, { id: 'm1', kind: 'assistant' }];
    expect(requirementsFor(messages, 'm1').map((r) => r.title)).toEqual(['README']);
    expect(requirementsFor([{ id: 'u', kind: 'user', text: 'x' }, { id: 'm', kind: 'assistant' }], 'm')).toEqual([]);
  });
});
