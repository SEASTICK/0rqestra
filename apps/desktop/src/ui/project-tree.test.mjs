import { describe, expect, it } from 'vitest';
import { FAMILIES, BOX, WORLD, clamp, familyOf, familyPositions, peopleFor, projectTree, spread, treeLayout } from './project-tree.mjs';

const tools = [{ provider: 'conn_orqestraai', name: 'Orqestra AI', models: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }, { id: 'gpt-6.2-sol' }] }];
const catalog = [
  { id: 'google', methods: [{ supported: true, kind: 'api' }] },
  { id: 'cohere', methods: [{ supported: false, kind: 'api' }] },
];

const runMessage = (status, outputs, tasks, extra = {}) => ({ id: 'm-run', kind: 'team', run: { status, outputs, tasks, ...extra } });
const out = (taskId, kind, model, over = {}) => ({ taskId, agentId: `${kind}-${taskId}`, kind, attempt: 1, tool: 'conn_orqestraai', model, done: false, startedAt: 10, at: 10, ...over });

describe('the families', () => {
  it('always shows the same twelve families in the same order, connected or not', () => {
    const tree = projectTree({ tools, catalog });
    expect(tree.families.map((f) => f.id)).toEqual(['claude', 'openai', 'gemini', 'deepseek', 'kimi', 'mistral', 'grok', 'qwen', 'llama', 'copilot', 'perplexity', 'cohere']);
    expect(tree.families.filter((f) => f.connected).map((f) => f.id)).toEqual(['claude', 'openai']);
    expect(tree.families.find((f) => f.id === 'deepseek').line).toBe('Not connected');
    // Only what the catalogue really supports is marked as possible to connect.
    expect(tree.families.find((f) => f.id === 'gemini').available).toBe(true);
    expect(tree.families.find((f) => f.id === 'cohere').available).toBe(false);
  });

  it('knows the family of models and tools from every company', () => {
    expect(familyOf('claude-sonnet-5-5')).toBe('claude');
    expect(familyOf('kimi-k3')).toBe('kimi');
    expect(familyOf('sonar-pro')).toBe('perplexity');
    expect(familyOf('command-a')).toBe('cohere');
    expect(familyOf(null, 'copilot')).toBe('copilot');
    expect(familyOf('llama-5-70b')).toBe('llama');
    expect(familyOf('something-unknown', 'custom')).toBe(null);
  });

  it('places the second row half a column to the side, in the gaps of the first', () => {
    const at = familyPositions();
    expect(at.claude.y).toBe(WORLD.ROW1);
    expect(at.grok.y).toBe(WORLD.ROW2);
    expect(at.grok.x - at.claude.x).toBe(WORLD.COL / 2);
    for (const f of FAMILIES.slice(0, 6)) {
      // No box in the second row sits under a first-row family, so the branch drops through a gap.
      for (const g of FAMILIES.slice(6)) expect(Math.abs(at[f.id].x - at[g.id].x)).toBeGreaterThanOrEqual(BOX.fam.w / 2);
    }
  });
});

describe('work boxes come only from real work', () => {
  it('shows nothing below the families when nothing works and nothing was done', () => {
    const tree = projectTree({ tools });
    expect(tree.work).toEqual([]);
    expect(tree.orq.line).toBe('Ready');
  });

  it('shows one box per working model, two Claude models as two boxes, and a review in gold', () => {
    const tasks = [{ id: 't1', title: 'The report', status: 'working' }, { id: 't2', title: 'The summary', status: 'working' }, { id: 't3', title: 'The chart', status: 'reviewing' }];
    const outputs = [out('t1', 'work', 'claude-sonnet-5-5'), out('t2', 'work', 'claude-haiku-5-5'), out('t3', 'work', 'gpt-6.2-sol', { done: true }), out('t3', 'review', 'gemini-3.8-flash')];
    const tree = projectTree({ tools, messages: [runMessage('running', outputs, tasks)] });
    const active = tree.work.filter((w) => w.state !== 'past');
    expect(active.map((w) => [w.family, w.name, w.state])).toEqual([['claude', 'Sonnet 5.5', 'work'], ['claude', 'Haiku 5.5', 'work'], ['gemini', 'Flash 3.8', 'review']]);
    expect(tree.families.find((f) => f.id === 'claude').line).toBe('2 working');
    // A model working for a family that is not set up still shows the family as in use.
    expect(tree.families.find((f) => f.id === 'gemini').connected).toBe(true);
    expect(tree.orq.line).toBe('3 models working');
  });

  it('folds finished work into the family history and shows it again when the family is opened', () => {
    const tasks = [{ id: 't1', title: 'The report', status: 'done' }];
    const messages = [runMessage('done', [out('t1', 'work', 'claude-sonnet-5-5', { done: true })], tasks), { id: 'a1', kind: 'assistant', status: 'done', startedAt: 5, calls: [{ provider: 'conn_orqestraai', model: 'claude-haiku-5-5' }] }];
    const closed = projectTree({ tools, messages });
    expect(closed.work).toEqual([]);
    expect(closed.families.find((f) => f.id === 'claude')).toMatchObject({ earlier: 2, open: false });
    const opened = projectTree({ tools, messages, open: { claude: true } });
    expect(opened.work.map((w) => [w.state, w.line])).toEqual([['past', 'Worked on The report'], ['past', 'Answered in the chat']]);
  });

  it('shows the model that answers the chat now, with the Lead mark when it leads', () => {
    const messages = [{ id: 'a1', kind: 'assistant', status: 'streaming', text: 'Hej', startedAt: 1, working: { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5', activity: 'answering' } }];
    const tree = projectTree({ tools, messages, lead: { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5' } });
    expect(tree.work).toHaveLength(1);
    expect(tree.work[0]).toMatchObject({ family: 'claude', state: 'work', lead: true, line: 'Writing the reply' });
    expect(tree.orq.busy).toBe(true);
  });

  it('shows no work box while Orqestra only assesses the task', () => {
    const messages = [{ id: 'a1', kind: 'assistant', status: 'streaming', text: '', working: { activity: 'assessing' } }];
    const tree = projectTree({ tools, messages });
    expect(tree.work).toEqual([]);
    expect(tree.orq.line).toBe('Assessing the task');
  });

  it('hangs a sub-agent from the agent that started it, across families', () => {
    const agents = [
      { id: 'a1', name: 'Lead', model: 'claude-sonnet-5-5', status: 'working', lead: true },
      { id: 'a2', name: 'Researcher', model: 'gpt-6.2-sol', status: 'working', parentId: 'a1' },
      { id: 'a3', name: 'Checker', model: 'claude-haiku-5-5', status: 'working', parentId: 'a2' },
    ];
    const tree = projectTree({ tools, messages: [{ id: 'r', kind: 'assistant', status: 'streaming', agents }] });
    const [lead, researcher, checker] = tree.work;
    expect(lead.parent).toBe(null);
    expect(researcher).toMatchObject({ family: 'openai', parent: lead.id });
    expect(checker).toMatchObject({ family: 'claude', parent: researcher.id });
    const layout = treeLayout(tree);
    expect(layout.pos[researcher.id].y).toBe(layout.pos[lead.id].y + WORLD.STEP);
    expect(layout.pos[checker.id].y).toBe(layout.pos[lead.id].y + 2 * WORLD.STEP);
    expect(layout.edges.find((e) => e.to === checker.id).from).toBe(researcher.id);
  });

  it('shows a teammate’s agent under its family when Live Sync names the model, and otherwise on the person', () => {
    const people = peopleFor({ linked: { team: { members: [{ userId: 'u1', name: 'philip', isYou: true }, { userId: 'u2', name: 'edwin' }] } }, status: () => 'online' });
    const partners = [
      { userId: 'u2', agentId: 'x', agentName: 'Writer', status: 'working', title: 'The table', model: 'gpt-6.2-sol' },
      { userId: 'u2', agentId: 'y', agentName: 'Old', status: 'done', title: 'Earlier' },
    ];
    const tree = projectTree({ tools, people, partners });
    expect(tree.work.map((w) => [w.family, w.source, w.line])).toEqual([['openai', 'partner', 'The table']]);
    expect(tree.people.map((p) => [p.name, p.line])).toEqual([['philip', 'Online'], ['edwin', 'Working · The table']]);
    const noModel = projectTree({ tools, people, partners: [{ userId: 'u2', agentId: 'x', agentName: 'Writer', status: 'working', title: 'The table' }] });
    expect(noModel.work).toEqual([]);
    expect(noModel.people[1].line).toBe('Working · The table');
  });
});

describe('products', () => {
  const tasks = [{ id: 't1', title: 'Write', status: 'reviewing', deliverables: ['rapport/rapport.md'] }, { id: 't2', title: 'Chart', status: 'done', deliverables: ['rapport/chart.svg'] }];
  const outputs = [out('t1', 'work', 'claude-sonnet-5-5', { done: true, at: 5 }), out('t2', 'work', 'gpt-6.2-sol', { done: true, at: 7 }), out('t1', 'review', 'gemini-3.8-flash')];
  const products = [{ id: 'p1', name: 'KU2 report', kind: 'document', folder: 'rapport', files: ['rapport/rapport.md'], plannedIds: [], building: true, progress: 60 }];

  it('records who made, built on and reviewed a product', () => {
    const tree = projectTree({ tools, products, messages: [runMessage('running', outputs, tasks)], open: { claude: true, openai: true } });
    const [p] = tree.products;
    expect(p.facts).toMatchObject({ madeBy: ['Sonnet 5.5'], builtBy: ['GPT-6.2 Sol'], reviewedBy: ['Flash 3.8'] });
    expect(p.line).toBe('Building 60%');
    const kinds = treeLayout(tree).edges.filter((e) => e.to === p.id).map((e) => e.kind).sort();
    expect(kinds).toEqual(['make', 'make', 'rev']);
  });

  it('hangs a product from its maker’s family by a quiet line once the maker folds away', () => {
    const tree = projectTree({ tools, products, messages: [runMessage('running', outputs, tasks)] });
    const edges = treeLayout(tree).edges.filter((e) => e.to === 'prod:p1');
    expect(edges.map((e) => [e.from, e.kind])).toEqual([['fam:claude', 'quiet'], ['gemini-review', 'rev']].map(([f, k]) => (f === 'gemini-review' ? [tree.work.find((w) => w.kind === 'review').id, k] : [f, k])));
  });
});

describe('the layout', () => {
  it('centres work under its family and pushes neighbours aside, never stacking', () => {
    const tasks = ['a', 'b', 'c'].map((id) => ({ id, title: id, status: 'working' }));
    const outputs = [out('a', 'work', 'claude-sonnet-5-5', { startedAt: 1 }), out('b', 'work', 'claude-haiku-5-5', { startedAt: 2 }), out('c', 'work', 'gpt-6.2-sol', { startedAt: 3 })];
    const layout = treeLayout(projectTree({ tools, messages: [runMessage('running', outputs, tasks)] }));
    const xs = Object.entries(layout.pos).filter(([id]) => layout.kinds[id] === 'agent').map(([, p]) => p.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 1) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(BOX.agent.w);
  });

  it('keeps earlier boxes in place when a new one joins another family', () => {
    const tasks = ['a', 'b'].map((id) => ({ id, title: id, status: 'working' }));
    const one = treeLayout(projectTree({ tools, messages: [runMessage('running', [out('a', 'work', 'gpt-6.2-sol', { startedAt: 1 })], tasks)] }));
    const two = treeLayout(projectTree({ tools, messages: [runMessage('running', [out('a', 'work', 'gpt-6.2-sol', { startedAt: 1 }), out('b', 'work', 'llama-5-70b', { startedAt: 2 })], tasks)] }));
    const id = Object.keys(one.pos).find((k) => one.kinds[k] === 'agent');
    expect(two.pos[id]).toEqual(one.pos[id]);
    // The fixed layer never moves.
    expect(two.pos['fam:claude']).toEqual(one.pos['fam:claude']);
    expect(two.pos.orq).toEqual(one.pos.orq);
  });

  it('keeps a row inside the families’ span, and centres a row that is wider than it', () => {
    expect(clamp(spread([{ id: 'a', want: 60 }, { id: 'b', want: 60 }])).map((a) => a.x)).toEqual([110, 306]);
    const wide = clamp(spread(Array.from({ length: 12 }, (_, i) => ({ id: String(i), want: 720 }))));
    expect((wide[0].x + wide.at(-1).x) / 2).toBeCloseTo(720);
  });

  it('makes the families compact in a narrow panel, without moving anything else', () => {
    const wide = treeLayout(projectTree({ tools }));
    const narrow = treeLayout(projectTree({ tools }), { compact: true });
    expect(narrow.bounds.w).toBeLessThan(wide.bounds.w * 0.75);
    expect(narrow.pos.orq).toEqual(wide.pos.orq);
    expect(narrow.pos['fam:grok'].x - narrow.pos['fam:claude'].x).toBe(66);
  });

  it('draws rails to every family, dashed for families that are not connected', () => {
    const layout = treeLayout(projectTree({ tools }));
    const rails = layout.edges.filter((e) => e.from === 'orq');
    expect(rails).toHaveLength(12);
    expect(rails.filter((e) => e.kind === 'rail').map((e) => e.to)).toEqual(['fam:claude', 'fam:openai']);
    expect(layout.bounds.w).toBeGreaterThan(0);
  });
});
