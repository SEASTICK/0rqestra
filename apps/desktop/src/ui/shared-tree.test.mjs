import { describe, expect, it } from 'vitest';
import { applyTree, mergeTrees, sharedTree, treeKey } from './shared-tree.mjs';

const m = { id: 'manager', name: 'Manager', role: 'Manager', x: 0, y: 0 };
const a = { id: 'a', name: 'Builder', role: 'Builder', x: 10, y: 10 };
const b = { id: 'b', name: 'Tester', role: 'Tester', x: 20, y: 20 };
const e = (from, to) => ({ id: `${from}-${to}`, from, to });

describe('shared tree', () => {
  it('shares nodes and edges only, without saved-agent links', () => {
    const t = sharedTree({ nodes: [m, { ...a, profileId: 'p1', agent: { apiKey: 'secret' }, instructions: 'private', skills: ['private'] }], edges: [e('manager', 'a')], skills: ['x'] });
    expect(t).toEqual({ nodes: [m, a], edges: [e('manager', 'a')] });
  });

  it('compares trees regardless of order', () => {
    expect(treeKey({ nodes: [m, a], edges: [] })).toBe(treeKey({ nodes: [{ ...a }, m], edges: [] }));
    expect(treeKey({ nodes: [m], edges: [] })).not.toBe(treeKey({ nodes: [m, a], edges: [] }));
  });

  it('keeps both people\'s additions', () => {
    const base = { nodes: [m], edges: [] };
    const mine = { nodes: [m, a], edges: [e('manager', 'a')] };
    const theirs = { nodes: [m, b], edges: [e('manager', 'b')] };
    const out = mergeTrees(base, mine, theirs);
    expect(out.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'manager']);
    expect(out.edges.map((x) => x.id).sort()).toEqual(['manager-a', 'manager-b']);
  });

  it('takes their edit of a node I did not touch, and mine of one I did', () => {
    const base = { nodes: [m, a, b], edges: [] };
    const mine = { nodes: [m, { ...a, name: 'Mine' }, b], edges: [] };
    const theirs = { nodes: [{ ...m, name: 'Lead' }, a, { ...b, name: 'Theirs' }], edges: [] };
    const out = mergeTrees(base, mine, theirs);
    expect(Object.fromEntries(out.nodes.map((n) => [n.id, n.name]))).toEqual({ manager: 'Lead', a: 'Mine', b: 'Theirs' });
  });

  it('removes what one side removed and the other left alone, with its edges', () => {
    const base = { nodes: [m, a], edges: [e('manager', 'a')] };
    const theirs = { nodes: [m], edges: [] };
    expect(mergeTrees(base, base, theirs)).toEqual({ nodes: [m], edges: [] });
  });

  it('keeps an edit when the other side removed the node', () => {
    const base = { nodes: [m, a], edges: [] };
    const mine = { nodes: [m, { ...a, name: 'Kept' }], edges: [] };
    const out = mergeTrees(base, mine, { nodes: [m], edges: [] });
    expect(out.nodes.find((n) => n.id === 'a')?.name).toBe('Kept');
  });

  it('applies a server tree and keeps local-only fields', () => {
    const graph = { nodes: [{ ...a, profileId: 'p1' }], edges: [], skills: ['s'] };
    const out = applyTree(graph, { nodes: [{ ...a, name: 'New' }, b], edges: [e('a', 'b')] });
    expect(out).toEqual({ nodes: [{ ...a, name: 'New', profileId: 'p1' }, b], edges: [e('a', 'b')], skills: ['s'] });
  });
});
