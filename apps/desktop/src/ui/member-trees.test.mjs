import { describe, expect, it } from 'vitest';
import { NODE_W, STATUS_TEXT, TREE_GAP, memberLabel, memberStatus, teamCanvasLayout } from './teams-ui.mjs';

const ME = 'me-id';
const ED = 'ed-id';
const SEA = 'sea-id';
const P = 'project-1';

describe('member status above each Manager', () => {
  const view = (p) => ({ userId: ME, presence: { [P]: p } });
  it('is Online, Away or Offline for a teammate, from presence only', () => {
    const v = view({ connection: 'live', online: [ED, SEA], away: [SEA], publishing: true });
    expect(memberStatus(v, P, ED)).toBe('online');
    expect(memberStatus(v, P, SEA)).toBe('away');
    expect(memberStatus(v, P, 'gone')).toBe('offline');
    expect([STATUS_TEXT.online, STATUS_TEXT.away, STATUS_TEXT.offline]).toEqual(['Online', 'Away', 'Offline']);
  });
  it('is Away for me while connected but idle, and follows the connection otherwise', () => {
    expect(memberStatus(view({ connection: 'live', online: [], away: [], publishing: false }), P, ME)).toBe('away');
    expect(memberStatus(view({ connection: 'live', online: [], away: [], publishing: true }), P, ME)).toBe('online');
    expect(memberStatus(view({ connection: 'reconnecting', online: [], away: [], publishing: false }), P, ED)).toBe('reconnecting');
  });
  it('accepts presence from an older app without the away list', () => {
    expect(memberStatus(view({ connection: 'live', online: [ED], publishing: true }), P, ED)).toBe('online');
  });
});

describe('member label', () => {
  it('shows the display name, else the username', () => {
    const v = { userId: ME, displayName: 'Edwin', friends: [{ userId: SEA, displayName: 'Sea Stick' }] };
    expect(memberLabel(v, { userId: ME, name: 'edwin_l' })).toBe('Edwin');
    expect(memberLabel(v, { userId: SEA, name: 'seastick' })).toBe('Sea Stick');
    expect(memberLabel(v, { userId: 'x', name: 'other_user' })).toBe('@other_user');
    expect(memberLabel({ userId: ME, friends: [] }, { userId: ME, name: 'edwin_l' })).toBe('@edwin_l');
  });
});

describe('team canvas layout', () => {
  const manager = { id: 'manager', role: 'Manager', x: 400, y: 100 };
  const tree = (dx) => ({ nodes: [{ id: 'manager', role: 'Manager', x: 400 + dx, y: 75 }, { id: 'a', role: 'Builder', x: 200 + dx, y: 300 }, { id: 'b', role: 'Tester', x: 600 + dx, y: 300 }], edges: [{ id: 'e1', from: 'manager', to: 'a' }, { id: 'e2', from: 'manager', to: 'b' }, { id: 'e3', from: 'manager', to: 'gone' }] });

  it('puts the bridge beside my Manager and each teammate tree to its right, Managers level with mine', () => {
    const l = teamCanvasLayout(manager, [{ userId: ED, graph: tree(0) }, { userId: SEA, graph: tree(5000) }]);
    expect(l.bridge).toEqual({ x: manager.x + NODE_W + 90, y: 100 });
    const [ed, sea] = l.trees;
    expect(ed.manager.y).toBe(100);
    expect(sea.manager.y).toBe(100);
    // Their tree keeps its shape: the Manager is still 200 to the right of their left-most agent.
    expect(ed.manager.x - ed.nodes.find((n) => n.id === 'a').x).toBe(200);
    // The whole tree is right of the bridge, and the second tree does not overlap the first.
    expect(Math.min(...ed.nodes.map((n) => n.x))).toBeGreaterThan(l.bridge.x + NODE_W);
    expect(Math.min(...sea.nodes.map((n) => n.x))).toBe(Math.max(...ed.nodes.map((n) => n.x)) + NODE_W + TREE_GAP);
    // Connections to nodes that are not in the tree are dropped.
    expect(ed.edges.map((e) => e.id)).toEqual(['e1', 'e2']);
  });

  it('uses positions the user dragged', () => {
    const l = teamCanvasLayout(manager, [{ userId: ED, graph: tree(0) }], { bridge: { x: 10, y: 20 }, [ED]: { x: 3000, y: 900 } });
    expect(l.bridge).toEqual({ x: 10, y: 20 });
    expect(l.trees[0].manager).toMatchObject({ x: 3000, y: 900 });
    expect(l.trees[0].nodes.find((n) => n.id === 'a')).toMatchObject({ x: 2800, y: 1125 });
  });

  it('shows a placeholder Manager for a teammate without a tree yet', () => {
    const l = teamCanvasLayout(manager, [{ userId: ED, graph: null }]);
    expect(l.trees[0].nodes).toEqual([expect.objectContaining({ role: 'Manager', placeholder: true, y: 100 })]);
  });

  it('is empty without my Manager', () => {
    expect(teamCanvasLayout(null, [])).toBeNull();
  });
});
