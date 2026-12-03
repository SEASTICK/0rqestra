import { describe, expect, it } from 'vitest';
import { aiArms, aiBusy, aiGroups, aiLayout, hasAIView } from './tree-ai.mjs';

const node = (id, role, tool, priority = 1) => ({ id, role, name: id, priority, x: 0, y: 0, ...(tool ? { agent: { tool, model: 'm' } } : {}) });
const graph = {
  nodes: [
    node('m', 'Manager', 'claude'),
    node('b1', 'Builder', 'codex', 1),
    node('b2', 'Builder', 'claude', 2),
    node('b3', 'Builder', 'kimi', 3),
    node('r1', 'Code Reviewer', 'claude', 4),
    node('x', 'Architect', null, 5),
  ],
  edges: [{ id: 'e1', from: 'm', to: 'b1' }],
};

describe('aiGroups', () => {
  it('puts each agent under the AI it runs on, in a fixed AI order, agents without an AI last', () => {
    const groups = aiGroups(graph);
    expect(groups.map((g) => g.tool)).toEqual(['claude', 'codex', 'kimi', null]);
    expect(groups[0].nodes.map((n) => n.id)).toEqual(['b2', 'r1']);
    expect(groups[0].name).toBe('Claude Code');
  });
  it('leaves the Manager out', () => {
    expect(aiGroups(graph).flatMap((g) => g.nodes).some((n) => n.role === 'Manager')).toBe(false);
  });
});

describe('aiLayout', () => {
  const { positions, boxes, links } = aiLayout(graph);
  it('stacks Manager, AI boxes and role boxes in three rows', () => {
    expect(positions.m.y).toBeLessThan(boxes[0].y);
    expect(boxes[0].y).toBeLessThan(positions.b1.y);
    expect(new Set(['b1', 'b2', 'b3', 'r1', 'x'].map((id) => positions[id].y)).size).toBe(1);
  });
  it('centres each AI box over its own agents', () => {
    const claude = boxes.find((b) => b.tool === 'claude');
    expect(claude.x).toBe(Math.round((positions.b2.x + positions.r1.x) / 2));
    expect(boxes.find((b) => b.tool === 'codex').x).toBe(positions.b1.x);
  });
  it('links the Manager to every AI and each AI to its agents; agents without an AI hang from the Manager', () => {
    expect(links.filter((l) => l.kind === 'lead' && l.to.startsWith('ai:')).map((l) => l.to)).toEqual(['ai:claude', 'ai:codex', 'ai:kimi']);
    expect(links.filter((l) => l.kind === 'home').map((l) => `${l.from}>${l.to}`)).toEqual(['ai:claude>b2', 'ai:claude>r1', 'ai:codex>b1', 'ai:kimi>b3']);
    expect(links.some((l) => l.from === 'm' && l.to === 'x')).toBe(true);
  });
  it('places no two boxes on top of each other', () => {
    const row = Object.entries(positions).filter(([id]) => id !== 'm').map(([, p]) => p.x).sort((a, b) => a - b);
    for (let i = 1; i < row.length; i++) expect(row[i] - row[i - 1]).toBeGreaterThanOrEqual(224);
  });
  it('is empty for an empty tree', () => {
    expect(aiLayout({ nodes: [], edges: [] })).toEqual({ positions: {}, boxes: [], links: [] });
  });
});

describe('aiArms', () => {
  const run = {
    status: 'running',
    tasks: [
      { id: 't1', title: 'Page', status: 'working', agentId: 'b1' },
      { id: 't2', title: 'Styles', status: 'working', agentId: 'b2' },
      { id: 't3', title: 'Data', status: 'reviewing', agentId: 'b3' },
      { id: 't4', title: 'Old', status: 'done', agentId: 'r1' },
    ],
    outputs: [
      { taskId: 't3', agentId: 'r1', kind: 'review', at: 1 },
      { taskId: 't3', agentId: 'panel-codex', kind: 'review', at: 2 },
      { taskId: 't3', agentId: 'panel-gemini', kind: 'review', at: 3, done: true },
      { taskId: 't1', agentId: 'b1', kind: 'work', at: 1 },
    ],
  };
  const arms = aiArms(graph, run);
  it('gives every working agent an arm from its AI, all at the same time', () => {
    expect(arms.filter((a) => a.kind === 'work').map((a) => `${a.from}>${a.to}`)).toEqual(['ai:codex>b1', 'ai:claude>b2']);
  });
  it('draws an arm from each reviewing AI to the work it reviews, also for the review panel', () => {
    expect(arms.filter((a) => a.kind === 'review').map((a) => `${a.from}>${a.to}`)).toEqual(['ai:claude>b3', 'ai:codex>b3']);
    expect(arms.every((a) => a.kind !== 'review' || a.cross)).toBe(true);
  });
  it('drops an arm when that work is finished', () => {
    expect(arms.some((a) => a.to === 'r1' || a.from === 'ai:gemini')).toBe(false);
    expect(aiArms(graph, { ...run, status: 'done' })).toEqual([]);
    expect(aiArms(graph, null)).toEqual([]);
  });
  it('counts busy agents per AI', () => {
    expect(aiBusy(arms)).toEqual({ 'ai:codex': 2, 'ai:claude': 2 });
  });
});

describe('hasAIView', () => {
  it('needs at least one agent on an AI besides the Manager', () => {
    expect(hasAIView(graph)).toBe(true);
    expect(hasAIView({ nodes: [node('m', 'Manager', 'claude'), node('x', 'Builder', null)], edges: [] })).toBe(false);
  });
});
