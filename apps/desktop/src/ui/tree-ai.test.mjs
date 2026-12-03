import { describe, expect, it } from 'vitest';
import { aiActivity, aiLayout, aiList, hasAIView, tiedToOwnAI } from './tree-ai.mjs';

const node = (id, role, tool, priority = 1, extra = {}) => ({ id, role, name: id, priority, x: 0, y: 0, ...(tool ? { agent: { tool, model: 'm' } } : {}), ...extra });
const graph = {
  nodes: [
    node('m', 'Manager', 'claude'),
    node('b1', 'Builder', 'codex', 1),
    node('b2', 'Builder', 'claude', 2),
    node('r1', 'Code Reviewer', 'claude', 1),
    node('x', 'Architect', null, 1),
  ],
  edges: [{ id: 'e1', from: 'm', to: 'b1' }],
};
const tools = [{ provider: 'codex' }, { provider: 'claude' }, { provider: 'gemini' }, { provider: 'kimi' }];

describe('aiList', () => {
  it('shows every AI that can work, in a fixed order, whatever the agents are set to', () => {
    expect(aiList(graph, tools).map((a) => a.tool)).toEqual(['claude', 'codex', 'gemini', 'kimi']);
    expect(aiList(graph, tools)[0].name).toBe('Claude Code');
  });
  it('adds an AI connection an agent is tied to, and falls back to the agents\' AIs when none is signed in', () => {
    const tied = { nodes: [...graph.nodes, node('c', 'Builder', 'conn_abcdef12345', 3, { provider: 'My Mistral' })], edges: [] };
    expect(aiList(tied, tools).map((a) => a.name)).toContain('My Mistral');
    expect(tiedToOwnAI(tied, tied.nodes.at(-1))).toBe(true);
    expect(tiedToOwnAI(tied, graph.nodes[1])).toBe(false);
    expect(aiList(graph, []).map((a) => a.tool)).toEqual(['claude', 'codex']);
  });
});

describe('aiLayout', () => {
  const { positions, boxes, links } = aiLayout(graph, tools);
  it('stacks Manager, the AIs and the jobs in three rows', () => {
    expect(positions.m.y).toBeLessThan(boxes[0].y);
    expect(boxes[0].y + 92).toBeLessThan(positions.b1.y);
    expect(new Set(['b1', 'b2', 'r1', 'x'].map((id) => positions[id].y)).size).toBe(1);
    expect(new Set(boxes.map((b) => b.y)).size).toBe(1);
  });
  it('has no fixed arms: only the Manager leads to each AI', () => {
    expect(links.map((l) => `${l.from}>${l.to}`)).toEqual(['m>ai:claude', 'm>ai:codex', 'm>ai:gemini', 'm>ai:kimi']);
  });
  it('places no two boxes in a row on top of each other', () => {
    const xs = ['b1', 'b2', 'r1', 'x'].map((id) => positions[id].x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(224);
  });
  it('is empty for an empty tree', () => {
    expect(aiLayout({ nodes: [], edges: [] }, tools)).toEqual({ positions: {}, boxes: [], links: [] });
  });
});

describe('aiActivity', () => {
  const run = {
    status: 'running',
    tasks: [
      { id: 't1', title: 'Page', status: 'working', agentId: 'b1' },
      { id: 't2', title: 'Styles', status: 'working', agentId: 'b1' },
      { id: 't3', title: 'Data', status: 'reviewing', agentId: 'r1' },
      { id: 't4', title: 'Old', status: 'done', agentId: 'b2' },
    ],
    outputs: [
      // The same Builder job on two AIs at once, neither of them the one it is set to.
      { taskId: 't1', agentId: 'b1', tool: 'gemini', kind: 'work', attempt: 1, at: 1 },
      { taskId: 't2', agentId: 'b1', tool: 'kimi', kind: 'work', attempt: 1, at: 2 },
      { taskId: 't3', agentId: 'b2', tool: 'codex', kind: 'work', attempt: 1, at: 1, done: true },
      { taskId: 't3', agentId: 'r1', tool: 'claude', kind: 'review', attempt: 1, at: 3 },
      { taskId: 't3', agentId: 'panel-codex', tool: 'codex', kind: 'review', attempt: 1, at: 4 },
      { taskId: 't4', agentId: 'b2', tool: 'claude', kind: 'work', attempt: 1, at: 1 },
    ],
  };
  const { arms, busy, nowOn } = aiActivity(graph, run);
  const list = (kind) => arms.filter((a) => a.kind === kind).map((a) => `${a.from}>${a.to}`);
  it('draws an arm from the AI that does the work to the job, wherever the AI is', () => {
    expect(list('work')).toEqual(['ai:gemini>b1', 'ai:kimi>b1', 'ai:claude>r1']);
  });
  it('draws a review arm from each reviewing AI to the author, also for the review panel', () => {
    expect(list('review')).toEqual(['ai:claude>b2', 'ai:codex>b2']);
  });
  it('drops arms of finished work and of a run that is not going on', () => {
    expect(arms.some((a) => a.task === 'Old')).toBe(false);
    expect(aiActivity(graph, { ...run, status: 'done' }).arms).toEqual([]);
    expect(aiActivity(graph, null).arms).toEqual([]);
  });
  it('counts the requests going on per AI and says which AI each job is on now', () => {
    expect(busy).toEqual({ 'ai:gemini': 1, 'ai:kimi': 1, 'ai:claude': 1, 'ai:codex': 1 });
    expect(nowOn.r1).toBe('claude');
  });
  it('uses the agent\'s own AI for a run from before the window knew the AI', () => {
    const old = { status: 'running', tasks: [{ id: 't1', title: 'Page', status: 'working', agentId: 'b1' }], outputs: [{ taskId: 't1', agentId: 'b1', kind: 'work', attempt: 1, at: 1 }] };
    expect(aiActivity(graph, old).arms.map((a) => a.from)).toEqual(['ai:codex']);
  });
});

describe('hasAIView', () => {
  it('needs an AI that can work or an agent with an AI', () => {
    expect(hasAIView(graph, tools)).toBe(true);
    expect(hasAIView({ nodes: [node('m', 'Manager', 'claude'), node('x', 'Builder', null)], edges: [] }, [])).toBe(false);
  });
});


it('behåller alla produktkort under agenter och AI-rutor utan att ändra identiteten', async () => {
  const { aiProducts } = await import('./tree-ai.mjs');
  const products = [{ id: 'report', name: 'Report' }, { id: 'app', name: 'App' }];
  const result = aiProducts(products, [{ x: 100, y: 200 }], [{ x: 0, y: 400 }]);
  expect(result.map(p => p.id)).toEqual(['report', 'app']);
  expect(result.every(p => p.y > 492)).toBe(true);
  expect(result[0].x).not.toBe(result[1].x);
  expect(products[0].x).toBeUndefined();
});
