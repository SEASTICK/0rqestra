import { publicMemberTree } from '../main/teams/multiplayer/public-member-tree.ts';

// Each member publishes a display tree. The private configuration remains on their own computer.
export function sharedTree(graph) {
  return publicMemberTree(graph) ?? { nodes: [], edges: [] };
}
// A stable text for comparing trees (key order does not matter).
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

export function treeKey(tree) {
  const t = sharedTree(tree);
  return stable({ nodes: [...t.nodes].sort((a, b) => a.id.localeCompare(b.id)), edges: [...t.edges].sort((a, b) => edgeId(a).localeCompare(edgeId(b))) });
}

const edgeId = (e) => (typeof e.id === 'string' ? e.id : `${e.from}->${e.to}`);

// Three-way merge by id: what I changed since the last tree we agreed on (base) is laid over what is on
// the server now (remote). Something only one side changed keeps that change; when both changed the same
// node, mine wins for that node (theirs is kept for every other one). Removed on one side and unchanged
// on the other: removed. Edges to nodes that no longer exist are dropped.
export function mergeTrees(base, local, remote) {
  const b = sharedTree(base);
  const l = sharedTree(local);
  const r = sharedTree(remote);
  const mergeList = (bl, ll, rl, idOf) => {
    const bm = new Map(bl.map((x) => [idOf(x), x]));
    const lm = new Map(ll.map((x) => [idOf(x), x]));
    const rm = new Map(rl.map((x) => [idOf(x), x]));
    const out = [];
    const ids = [...new Set([...rl.map(idOf), ...ll.map(idOf)])];
    for (const key of ids) {
      const was = bm.get(key);
      const mine = lm.get(key);
      const theirs = rm.get(key);
      const iChanged = was ? (!mine || stable(mine) !== stable(was)) : Boolean(mine);
      const theyChanged = was ? (!theirs || stable(theirs) !== stable(was)) : Boolean(theirs);
      let pick;
      if (iChanged && !theyChanged) pick = mine;
      else if (!iChanged && theyChanged) pick = theirs;
      else if (iChanged && theyChanged) pick = mine ?? theirs; // a removal against an edit keeps the edit
      else pick = theirs ?? mine;
      if (pick) out.push(pick);
    }
    return out;
  };
  const nodes = mergeList(b.nodes, l.nodes, r.nodes, (n) => n.id);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = mergeList(b.edges, l.edges, r.edges, edgeId).filter((e) => (e.from === undefined || ids.has(e.from)) && (e.to === undefined || ids.has(e.to)));
  return { nodes, edges };
}

// Puts a tree from the server into this computer's graph, keeping what stays local.
export function applyTree(graph, tree) {
  const t = sharedTree(tree);
  const old = new Map((graph?.nodes || []).map((n) => [n.id, n]));
  const nodes = t.nodes.map((node) => {
    const n = { ...node };
    delete n.available;
    const mine = old.get(n.id);
    if (!mine) return n;
    return { ...mine, ...n, ...(mine.capabilities ? { capabilities: mine.capabilities } : {}) };
  });
  return { ...(graph || {}), nodes, edges: t.edges };
}

// The local project id 0rqestra uses for a shared project it opened itself (see openSharedProject).
export function sharedProjectLocalId(sharedProjectId) {
  return `shared-${sharedProjectId}`;
}
