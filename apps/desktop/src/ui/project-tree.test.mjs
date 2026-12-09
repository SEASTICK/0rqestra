import { describe, expect, it } from 'vitest';
import { FAMILIES, BOX, LIGHT_MS, MESSAGE_MAX, WORLD, actionsFor, addressed, chatAddress, clamp, taskTitle, familyOf, familyPositions, lightsPending, peopleFor, projectTree, spread, treeLayout, treeLights, relayout, between, WRAP } from './project-tree.mjs';

const tools = [{ provider: 'conn_orqestraai', name: 'Orqestra AI', models: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }, { id: 'gpt-6.2-sol' }] }];
const catalog = [
  { id: 'google', methods: [{ supported: true, kind: 'api' }] },
  { id: 'cohere', methods: [{ supported: false, kind: 'api' }] },
];

const runMessage = (status, outputs, tasks, extra = {}) => ({ id: 'm-run', kind: 'team', run: { status, outputs, tasks, ...extra } });
const out = (taskId, kind, model, over = {}) => ({ taskId, agentId: `${kind}-${taskId}`, kind, attempt: 1, tool: 'conn_orqestraai', model, done: false, startedAt: 10, at: 10, ...over });

describe('the families', () => {
  it('shows only the families the person has switched on, in the usual order, and every family when none is', () => {
    const tree = projectTree({ tools, catalog });
    expect(tree.families.map((f) => f.id)).toEqual(['claude', 'openai']);
    expect(tree.families.every((f) => f.connected)).toBe(true);
    // A family that is not switched on shows only while it works.
    const working = projectTree({ tools, catalog, messages: [runMessage('running', [out('a', 'work', 'deepseek-v4-pro')], [{ id: 'a', title: 'A', status: 'working' }])] });
    expect(working.families.map((f) => f.id)).toEqual(['claude', 'openai', 'deepseek']);
    // Nothing switched on: all twelve, dimmed, so the tree says what can be connected.
    const none = projectTree({ tools: [], catalog });
    expect(none.families.map((f) => f.id)).toEqual(['claude', 'openai', 'gemini', 'deepseek', 'kimi', 'mistral', 'grok', 'qwen', 'llama', 'copilot', 'perplexity', 'cohere']);
    expect(none.families.find((f) => f.id === 'deepseek').line).toBe('Not connected');
    // Only what the catalogue really supports is marked as possible to connect.
    expect(none.families.find((f) => f.id === 'gemini').available).toBe(true);
    expect(none.families.find((f) => f.id === 'cohere').available).toBe(false);
  });

  it('centres the families that are shown, up to six a row', () => {
    const four = [{ provider: 'conn_orqestraai', models: ['claude-sonnet-5-5', 'gpt-6.2-sol', 'deepseek-v4-pro', 'kimi-k3'].map((id) => ({ id })) }];
    const layout = treeLayout(projectTree({ tools: four }));
    const xs = ['claude', 'openai', 'deepseek', 'kimi'].map((f) => layout.pos[`fam:${f}`].x);
    expect((xs[0] + xs[3]) / 2).toBeCloseTo(720);
    expect(new Set(['claude', 'openai', 'deepseek', 'kimi'].map((f) => layout.pos[`fam:${f}`].y)).size).toBe(1);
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
      for (const g of FAMILIES.slice(6).filter((x) => !x.optional)) expect(Math.abs(at[f.id].x - at[g.id].x)).toBeGreaterThanOrEqual(BOX.fam.w / 2);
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
    expect(tree.work[0]).toMatchObject({ family: 'claude', state: 'work', lead: true, line: 'Writing' });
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
  // The end points of a line's path ("M x y ..." to the last "x y").
  // A path that ends with "V y" ends at the x of the point before it.
  const ends = (d) => { const n = d.match(/-?\d+(\.\d+)?/g).map(Number); const v = /V\s*-?[\d.]+\s*$/.test(d); return { from: { x: n[0], y: n[1] }, to: { x: n[n.length - (v ? 3 : 2)], y: n[n.length - 1] } }; };
  const meets = (layout) => {
    for (const e of layout.edges) {
      const { from, to } = ends(e.d);
      const a = layout.pos[e.from], b = layout.pos[e.to];
      expect(from.x).toBeCloseTo(a.x, 0);
      expect(from.y).toBeCloseTo(a.y + BOX[layout.kinds[e.from]].h / 2, 0);
      expect(to.x).toBeCloseTo(b.x, 0);
      expect(to.y).toBeCloseTo(b.y - BOX[layout.kinds[e.to]].h / 2, 0);
    }
  };
  const many = (n) => {
    const tasks = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `T${i}`, status: 'working' }));
    return projectTree({ tools, messages: [runMessage('running', tasks.map((t, i) => out(t.id, 'work', 'claude-sonnet-5-5', { startedAt: i + 1 })), tasks)] });
  };

  it('ends every line on the borders of its two boxes, also part-way through a move (the Row view while work runs)', () => {
    const before = treeLayout(many(2), { compact: true });
    const after = treeLayout(many(5), { compact: true });
    meets(after);
    for (const t of [0, 0.3, 0.7]) meets(relayout(after, between(before.pos, after.pos, t)));
  });

  it('moves boxes part-way, eased, and puts a new box at its place at once', () => {
    const from = { a: { x: 0, y: 0 } };
    const to = { a: { x: 100, y: 50 }, b: { x: 7, y: 8 } };
    const mid = between(from, to, 0.5);
    expect(mid.a.x).toBeGreaterThan(50);
    expect(mid.a.x).toBeLessThan(100);
    expect(mid.b).toEqual(to.b);
    expect(between(from, to, 1)).toBe(to);
  });

  it('routes a line to a box in a lower row beside the column, never through the box above it', () => {
    const layout = treeLayout(many(6), { compact: true });
    const lower = Object.keys(layout.pos).filter((id) => layout.kinds[id] === 'agent' && layout.via[id]);
    expect(lower.length).toBeGreaterThan(0);
    for (const id of lower) {
      const e = layout.edges.find((x) => x.to === id);
      const b = layout.pos[id];
      // The line runs down a gap beside the column: its vertical stretch is at least half a box width from the centre.
      const xs = [...e.d.matchAll(/C [^,]+, [^,]+, (-?[\d.]+) /g)].map((m) => Number(m[1]));
      expect(Math.abs(xs[0] - b.x)).toBeGreaterThan(BOX.agent.w / 2);
      // It turns in between the rows, above the box and below the box over it.
      const hook = b.y - BOX.agent.h / 2 - 16;
      const r1 = (n) => Math.round(n * 10) / 10;
      expect(e.d).toContain(`Q ${r1(b.x)} ${r1(hook)} ${r1(b.x)} ${r1(hook + 8)}`);
      expect(hook).toBeGreaterThan(b.y - WRAP + BOX.agent.h / 2);
    }
    meets(layout);
  });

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
    const two = treeLayout(projectTree({ tools, messages: [runMessage('running', [out('a', 'work', 'gpt-6.2-sol', { startedAt: 1 }), out('b', 'work', 'claude-haiku-5-5', { startedAt: 2 })], tasks)] }));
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
    // Every family shown (nothing switched on yet): the widest tree.
    const wide = treeLayout(projectTree({ tools: [] }));
    const narrow = treeLayout(projectTree({ tools: [] }), { compact: true });
    expect(narrow.bounds.w).toBeLessThan(wide.bounds.w * 0.75);
    expect(narrow.pos.orq).toEqual(wide.pos.orq);
    expect(narrow.pos['fam:grok'].x - narrow.pos['fam:claude'].x).toBe(66);
    const two = treeLayout(projectTree({ tools }), { compact: true });
    expect(two.pos['fam:openai'].x - two.pos['fam:claude'].x).toBe(132);
  });

  it('draws rails to every family shown, dashed for families that are not connected', () => {
    const layout = treeLayout(projectTree({ tools }));
    const rails = layout.edges.filter((e) => e.from === 'orq');
    expect(rails.filter((e) => e.kind === 'rail').map((e) => e.to)).toEqual(['fam:claude', 'fam:openai']);
    expect(treeLayout(projectTree({ tools: [] })).edges.filter((e) => e.from === 'orq')).toHaveLength(12);
    expect(layout.bounds.w).toBeGreaterThan(0);
  });
});

describe('lights run only for real events', () => {
  const people = [{ id: 'u1', name: 'Philip', you: true, presence: 'online', line: 'Online' }];

  it('runs no light when nothing happens', () => {
    const tree = projectTree({ tools, people });
    expect(treeLights(tree, treeLayout(tree), 1000)).toEqual([]);
    expect(lightsPending(tree, 1000)).toBe(false);
  });

  it('runs a gold light from the person to Orqestra and a violet one to the model when a reply starts, then stops', () => {
    const messages = [{ id: 'a1', kind: 'assistant', status: 'streaming', text: '', startedAt: 1000, working: { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5', activity: 'answering' } }];
    const tree = projectTree({ tools, people, messages });
    const layout = treeLayout(tree);
    const at = (t) => treeLights(tree, layout, t).map((l) => [l.id, l.tone]);
    expect(at(1500)).toEqual([['person:u1>orq', 'g'], ['orq>fam:claude', 'v'], ['fam:claude>chat:a1', 'v']]);
    expect(lightsPending(tree, 1500)).toBe(true);
    expect(at(1000 + LIGHT_MS + 1)).toEqual([]);
    expect(lightsPending(tree, 1000 + LIGHT_MS + 1)).toBe(false);
  });

  it('runs a gold light while a product is written and while it is reviewed', () => {
    const tasks = [{ id: 't1', title: 'Write', status: 'working', deliverables: ['r/a.md'] }, { id: 't2', title: 'Check', status: 'reviewing', deliverables: ['r/b.md'] }];
    const outputs = [out('t1', 'work', 'claude-sonnet-5-5', { startedAt: 1 }), out('t2', 'work', 'gpt-6.2-sol', { done: true, startedAt: 1 }), out('t2', 'review', 'gemini-3.8-flash', { startedAt: 1 })];
    const products = [{ id: 'p', name: 'R', kind: 'document', folder: 'r', files: [], plannedIds: [], building: true }];
    const tree = projectTree({ tools, people, messages: [runMessage('running', outputs, tasks)], products });
    const lights = treeLights(tree, treeLayout(tree), 1e12);
    expect(lights.map((l) => l.tone)).toEqual(['g', 'g']);
    expect(lights.every((l) => l.id.endsWith('>prod:p'))).toBe(true);
  });
});

describe('scale', () => {
  for (const n of [3, 20, 50]) {
    it(`keeps ${n} working agents apart and within bounds`, () => {
      const models = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt-6.2-sol', 'gemini-3.8-flash', 'deepseek-v4', 'kimi-k3', 'mistral-medium-latest'];
      const tasks = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, status: 'working' }));
      const outputs = tasks.map((t, i) => out(t.id, 'work', models[i % models.length], { startedAt: i }));
      const tree = projectTree({ tools, messages: [runMessage('running', outputs, tasks)] });
      const layout = treeLayout(tree);
      const boxes = Object.entries(layout.pos).filter(([id]) => layout.kinds[id] === 'agent').map(([, p]) => p);
      expect(boxes).toHaveLength(n);
      // Rows of at most six, each inside the families' span, never overlapping; the tree grows deeper, not wider.
      const rows = [...new Set(boxes.map((b) => b.y))].sort((a, b) => a - b);
      expect(rows.length).toBeGreaterThanOrEqual(Math.ceil(n / 6));
      for (const y of rows) {
        const row = boxes.filter((b) => b.y === y).sort((a, b) => a.x - b.x);
        expect(row.length).toBeLessThanOrEqual(6);
        for (let i = 1; i < row.length; i += 1) expect(row[i].x - row[i - 1].x).toBeGreaterThanOrEqual(BOX.agent.w);
      }
      // Each family's work stays near it: no box is more than about two columns from its family.
      for (const w of tree.work) expect(Math.abs(layout.pos[w.id].x - layout.pos[`fam:${w.family}`].x)).toBeLessThanOrEqual(2.5 * 210);
      for (let i = 1; i < rows.length; i += 1) expect(rows[i] - rows[i - 1]).toBeGreaterThanOrEqual(BOX.agent.h + 20);
      const fams = familyPositions();
      expect(layout.bounds.w).toBeLessThan(fams.cohere.x - fams.claude.x + 400);
      for (const b of boxes) {
        expect(b.x - BOX.agent.w / 2).toBeGreaterThanOrEqual(layout.bounds.x);
        expect(b.x + BOX.agent.w / 2).toBeLessThanOrEqual(layout.bounds.x + layout.bounds.w);
      }
      expect(tree.orq.line).toBe(n === 1 ? 'Sonnet 5.5 working' : `${n} models working`);
    });
  }
});

describe('engine sub-agents in the tree (phase 3)', () => {
  it('hangs a sub-agent from the agent that started it, across families', () => {
    const agents = [
      { id: 'a1', parentId: null, depth: 0, name: 'Lead', kind: 'lead', lead: true, model: 'claude-sonnet-5-5', status: 'working', startedAt: 1, at: 1 },
      { id: 'a2', parentId: 'a1', depth: 1, name: 'Writer 1', kind: 'worker', model: 'gpt-6.1-sol', task: 'Draft', status: 'working', startedAt: 2, at: 2 },
      { id: 'a3', parentId: 'a2', depth: 2, name: 'Researcher 1.1', kind: 'worker', model: 'gemini-3.8-flash', task: 'Sources', status: 'working', startedAt: 3, at: 3 },
    ];
    const tree = projectTree({ messages: [{ id: 'm1', kind: 'assistant', status: 'streaming', text: '', agents: [...agents, { id: 'a4', parentId: 'a1', depth: 1, name: 'Reviewer 2', kind: 'reviewer', model: 'claude-opus-5-5', status: 'working', startedAt: 4, at: 4 }] }], now: 10 });
    const box = (id) => tree.work.find((w) => w.id === `agent:m1:${id}`);
    expect(box('a3')).toMatchObject({ family: 'gemini', parent: 'agent:m1:a2' });
    expect(box('a2')).toMatchObject({ family: 'openai', parent: 'agent:m1:a1', state: 'work' });
    expect(box('a4')).toMatchObject({ family: 'claude', state: 'review' });
    const layout = treeLayout(tree);
    expect(layout.edges.some((e) => e.from === 'agent:m1:a2' && e.to === 'agent:m1:a3')).toBe(true);
    expect(layout.pos['agent:m1:a3'].y).toBeGreaterThan(layout.pos['agent:m1:a2'].y);
  });
});

describe('working together from the tree (phase 4)', () => {
  const person = (over = {}) => ({ kind: 'person', data: { personId: 'u2', name: 'Edwin', you: false, ...over } });
  const agent = (over = {}) => ({ kind: 'agent', data: { id: 'w', name: 'Sonnet 5.5', agentName: 'Writer 1', source: 'engine', task: 'Draft', ...over } });

  it('offers a person a message and a task only in a shared project, and yourself only a task', () => {
    expect(actionsFor(person(), { shared: false })).toEqual([]);
    expect(actionsFor(person(), { shared: true }).map((a) => a.id)).toEqual(['message', 'task']);
    expect(actionsFor(person({ you: true, name: 'Philip' }), { shared: true }).map((a) => a.id)).toEqual(['task']);
  });

  it('lets a team agent take a direct request only when it can, and otherwise addresses it in the chat', () => {
    const run = agent({ source: 'run', agentId: 'n1' });
    expect(actionsFor(run, { canAsk: (id) => id === 'n1' }).map((a) => a.id)).toEqual(['ask']);
    expect(actionsFor(run, { canAsk: () => false }).map((a) => a.id)).toEqual(['chat']);
    expect(actionsFor(agent(), {}).map((a) => a.id)).toEqual(['chat']);
    // A teammate's agent runs on their computer: the message goes to the teammate, and only in a shared project.
    expect(actionsFor(agent({ source: 'partner', userId: 'u2' }), { shared: true, personName: () => 'Edwin' })[0]).toMatchObject({ id: 'message', label: 'Message Edwin about it' });
    expect(actionsFor(agent({ source: 'partner', userId: 'u2' }), { shared: false })).toEqual([]);
    expect(actionsFor({ kind: 'prod', data: {} }).map((a) => a.id)).toEqual(['open']);
    expect(actionsFor({ kind: 'orq', data: {} })).toEqual([]);
  });

  it('writes the addresses and refuses empty or overlong text', () => {
    expect(chatAddress({ name: 'Sonnet 5.5', agentName: 'Writer 1' })).toBe('To Writer 1 (Sonnet 5.5): ');
    expect(chatAddress({ name: 'Flash 3.8' })).toBe('To Flash 3.8: ');
    expect(addressed('Edwin', '  Can you check the table?  ')).toBe('@Edwin Can you check the table?');
    expect(addressed('Edwin', 'Looks good', 'Fix tests')).toBe('@Edwin (about “Fix tests”) Looks good');
    expect(addressed('Edwin', '   ')).toBeNull();
    expect(addressed('Edwin', 'x'.repeat(MESSAGE_MAX))).toBeNull();
    expect(taskTitle('  Write   the\nsummary ')).toBe('Write the summary');
    expect(taskTitle('x'.repeat(201))).toBeNull();
    expect(taskTitle('')).toBeNull();
  });

  it("keeps a product's history from the runs, newest first, with who did what", () => {
    const run = {
      id: 'r1', status: 'done',
      tasks: [{ id: 't1', title: 'Write report', status: 'done', files: [{ path: 'rapport.md' }] }],
      outputs: [
        { taskId: 't1', kind: 'work', agentId: 'n1', attempt: 1, model: 'gpt-6.1-sol', tool: 'codex', done: true, at: 100, startedAt: 90 },
        { taskId: 't1', kind: 'review', agentId: 'n2', attempt: 1, model: 'claude-sonnet-5-5', tool: 'claude', done: true, at: 200, startedAt: 150 },
      ],
    };
    const graph = { nodes: [{ id: 'n1', name: 'Writer' }, { id: 'n2', name: 'Reviewer' }] };
    const tree = projectTree({ messages: [{ id: 'm1', kind: 'team', run }], graph, products: [{ id: 'p1', name: 'Report', kind: 'document', entry: 'rapport.md', files: ['rapport.md'], updatedAt: 210 }], now: 300 });
    const h = tree.products[0].facts.history;
    expect(h.map((x) => x.what)).toEqual(['Reviewed it', 'Made it']);
    expect(h[1].who).toMatch(/Writer/);
    expect(tree.products[0].facts.changes).toBe(2);
  });
});

describe('GitHub in the tree', () => {
  const run = (id, github, status = 'done') => ({ id, kind: 'team', run: { id: `r-${id}`, status, startedAt: 1, endedAt: 2, tasks: [{ id: 't1', title: 'Booking API', status: 'done', deliverables: ['api.py'] }], outputs: [{ taskId: 't1', kind: 'work', agentId: 'a1', model: 'claude-sonnet-5-5', tool: 'claude', done: true, at: 2 }], ...(github ? { github } : {}) } });
  it('shows nothing until something really happened on GitHub', () => {
    expect(projectTree({ messages: [run('m1')] }).github).toEqual([]);
    expect(projectTree({ messages: [{ kind: 'githubRepo', status: 'ask', name: 'x' }] }).github).toEqual([]);
  });
  it('one box per repository, with its newest state and where it came from', () => {
    const tree = projectTree({ messages: [
      { id: 'c', kind: 'githubRepo', status: 'created', repo: 'philip-s/bokning', url: 'https://github.com/philip-s/bokning' },
      run('m1', { state: 'ask', repo: 'philip-s/bokning', branch: 'orqestra/r-m1/booking', detail: '' }),
    ] });
    expect(tree.github).toHaveLength(1);
    expect(tree.github[0]).toMatchObject({ id: 'gh:philip-s/bokning', state: 'ask', line: 'Waiting for your yes', branch: 'orqestra/r-m1/booking', runKey: 'm1' });
    expect(tree.github[0].history.map((h) => h.state)).toEqual(['ask', 'created']);
    const pr = projectTree({ messages: [run('m1', { state: 'pr', repo: 'philip-s/bokning', branch: 'b', url: 'https://github.com/philip-s/bokning/pull/7' })] });
    expect(actionsFor({ kind: 'gh', data: pr.github[0] })).toEqual([{ id: 'github', kind: 'button', label: 'Open the pull request', hint: '' }]);
  });
  it('places the box below the work and draws its line from the run', () => {
    const m = run('m1', { state: 'pr', repo: 'a/b', branch: 'b', url: 'https://github.com/a/b/pull/1' }, 'running');
    m.run.tasks[0].status = 'working';
    m.run.outputs[0].done = false;
    const tree = projectTree({ messages: [m] });
    const layout = treeLayout(tree);
    expect(layout.kinds['gh:a/b']).toBe('gh');
    expect(layout.edges.some((e) => e.to === 'gh:a/b')).toBe(true);
    const work = Object.entries(layout.kinds).filter(([, k]) => k === 'agent').map(([id]) => layout.pos[id].y);
    expect(layout.pos['gh:a/b'].y).toBeGreaterThan(Math.max(...work));
  });
});

describe('family rows', () => {
  const ids = (n) => FAMILIES.slice(0, n).map((f) => f.id);
  for (const n of [7, 8, 9, 10, 11, 12]) {
    it(`${n} families: rows as even as can be, and the second row in the first row's gaps`, () => {
      const p = Object.values(familyPositions(100, ids(n)));
      const top = p.filter((x) => x.row === 0).map((x) => x.x);
      const low = p.filter((x) => x.row === 1).map((x) => x.x);
      expect(Math.abs(top.length - low.length)).toBeLessThanOrEqual(1);
      expect(top.length).toBeGreaterThanOrEqual(low.length);
      for (const x of low) expect(Math.min(...top.map((t) => Math.abs(t - x)))).toBeGreaterThanOrEqual(25);
      // Each row is centred (up to the quarter-column stagger).
      const centre = (xs) => (Math.min(...xs) + Math.max(...xs)) / 2;
      expect(Math.abs(centre(top) - centre(low))).toBeLessThanOrEqual(50);
    });
  }
});
