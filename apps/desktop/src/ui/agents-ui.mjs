// Saved agents (the Agents page) and how project trees use them. Kept free of React so it is tested.
//
// A saved agent is a profile kept by the main process (main/capabilities/profile-store.ts). Its id is
// the agent's permanent key (agentKey): the key its skills are assigned to and that Computer access is
// given to per project. A tree node that uses a profile has `profileId` (equal to its agentKey); the
// profile's name, role, tool and model replace the node's own copy whenever the window reads the
// projects, so a change reaches every project at once. The node keeps what belongs to the project:
// its place, connections, priority, backups and project skill settings. Runs take the agents as they
// are when they start, so a run in progress keeps its configuration.
import { AGREED_ROLES, nextPriority } from './tree-rules.mjs';

// Every role the app offers: the Manager and each agreed specialist role (tree-rules.mjs).
export const AGENT_ROLES = ['Manager', ...AGREED_ROLES];
export const PROFILES_CACHE_KEY = 'orqestra-agent-profiles';
// Same limit as the main process (main/capabilities/profile-store.ts).
export const MAX_INSTRUCTIONS = 4000;
const isManager = (role) => role === 'Manager';

// The profile fields a linked node takes over.
export const PROFILE_FIELDS = ['name', 'role', 'agent', 'provider', 'model'];

export function readProfilesCache(storage) {
  try {
    const v = JSON.parse(storage?.getItem(PROFILES_CACHE_KEY) || '[]');
    return Array.isArray(v) ? v.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string') : [];
  } catch {
    return [];
  }
}

// One node as the project should use it now.
export function withProfile(node, byId) {
  if (!node?.profileId) return node;
  const p = byId.get(node.profileId);
  if (!p) return node;
  // A placement never switches between Manager and specialist (the Agents page refuses that change).
  if (isManager(p.role) !== isManager(node.role)) return node;
  const next = { ...node, name: p.name, role: p.role, agent: p.agent ?? null, provider: p.agent ? p.provider : undefined, model: p.agent ? p.model : undefined };
  return PROFILE_FIELDS.every((f) => next[f] === node[f]) ? node : next;
}

// The projects with every linked node resolved. Unchanged projects keep their identity.
export function withProfiles(projects, profiles) {
  if (!Array.isArray(profiles) || !profiles.length) return projects;
  const byId = new Map(profiles.map((p) => [p.id, p]));
  return projects.map((project) => {
    const nodes = project.graph?.nodes;
    if (!Array.isArray(nodes) || !nodes.some((n) => n.profileId)) return project;
    const next = nodes.map((n) => withProfile(n, byId));
    return next.every((n, i) => n === nodes[i]) ? project : { ...project, graph: { ...project.graph, nodes: next } };
  });
}

// Where a saved agent is used: one entry per project tree node linked to it.
export function placements(projects, profileId) {
  const out = [];
  for (const p of projects || []) for (const n of p.graph?.nodes || []) if (n.profileId === profileId) out.push({ projectId: p.id, projectName: p.name, nodeId: n.id });
  return out;
}

// A profile from an existing project agent: the same key, so its skills stay with it.
export function profileFromNode(node, instructions = '') {
  return { id: node.agentKey, name: String(node.name || node.role).slice(0, 48), role: node.role, agent: node.agent ?? null, provider: node.agent ? node.provider : '', model: node.agent ? node.model : '', instructions };
}

// The fields a new tree node gets from a saved agent (the "+" picker).
export function nodeFromProfile(profile) {
  return { name: profile.name, role: profile.role, agent: profile.agent ?? null, ...(profile.agent ? { provider: profile.provider, model: profile.model } : {}), agentKey: profile.id, profileId: profile.id };
}

// After "Save to Agents": every node with that agent's key (the same agent, reused in other projects)
// now follows the profile.
export function linkProfile(projects, profile) {
  return projects.map((p) => (p.graph?.nodes || []).some((n) => n.agentKey === profile.id && n.profileId !== profile.id)
    ? { ...p, graph: { ...p.graph, nodes: p.graph.nodes.map((n) => (n.agentKey === profile.id ? { ...n, profileId: profile.id } : n)) } }
    : p);
}

// Deleting a saved agent: its placements keep working as ordinary project agents with the profile's
// last settings (and the same key, so their skills stay).
export function unlinkProfile(projects, profile) {
  return projects.map((p) => (p.graph?.nodes || []).some((n) => n.profileId === profile.id)
    ? { ...p, graph: { ...p.graph, nodes: p.graph.nodes.map((n) => {
      if (n.profileId !== profile.id) return n;
      const rest = { ...withProfile(n, new Map([[profile.id, profile]])) };
      delete rest.profileId;
      return rest;
    }) } }
    : p);
}

// Linking a project's Manager to a saved Manager: the project keeps one Manager (this node), which
// takes the saved agent's identity, and keeps its place and project settings.
export function linkManager(graph, profile) {
  if (!isManager(profile?.role)) return graph;
  return { ...graph, nodes: graph.nodes.map((n) => (isManager(n.role) ? withProfile({ ...n, agentKey: profile.id, profileId: profile.id }, new Map([[profile.id, profile]])) : n)) };
}

// What a role change on a saved agent does to the projects that use it, before it is applied.
// `blocked` explains a change that cannot be made; `affected` lists each project and what changes.
export function roleChangeImpact(projects, profile, newRole) {
  const used = placements(projects, profile.id);
  if (!used.length || newRole === profile.role) return { blocked: null, affected: [] };
  if (isManager(newRole) !== isManager(profile.role)) {
    const names = [...new Set(used.map((u) => u.projectName))].join(', ');
    return {
      blocked: isManager(profile.role)
        ? `${profile.name} is the Manager of ${names}. A project needs its Manager, so make a new saved agent for the other role instead (Duplicate, then change the role).`
        : `${profile.name} is placed in ${names}. Each project has exactly one Manager, so a placed specialist cannot become a Manager. Remove it from those trees first, or duplicate it.`,
      affected: [],
    };
  }
  const affected = [];
  for (const p of projects || []) {
    const nodes = p.graph?.nodes || [];
    const mine = nodes.filter((n) => n.profileId === profile.id);
    if (!mine.length) continue;
    const problems = [];
    for (const n of mine) {
      problems.push(`${n.name} becomes a ${newRole} with priority ${nextPriority(p.graph, newRole, n.id)}.`);
      if ((n.backups || []).length) problems.push(`Its backup agents (${profile.role}s) are cleared.`);
      const backing = nodes.filter((o) => o.id !== n.id && (o.backups || []).includes(n.id));
      if (backing.length) problems.push(`It stops being a backup for ${backing.map((o) => o.name).join(', ')}.`);
      const sameRoleLeft = nodes.filter((o) => o.role === profile.role && o.id !== n.id && !mine.includes(o));
      if (!sameRoleLeft.length) problems.push(profile.role === 'Planner' ? 'The project has no Planner left, so the Manager plans on its own.' : `The project has no ${profile.role} left: tasks for that role cannot start until you add one.`);
    }
    affected.push({ projectId: p.id, projectName: p.name, problems });
  }
  return { blocked: null, affected };
}

// Applies a role change to the stored projects: each linked node gets the new role, a free priority
// in it, and no backups of the old role; other agents stop using it as their backup.
export function applyRoleChange(projects, profileId, newRole) {
  return projects.map((p) => {
    const nodes = p.graph?.nodes || [];
    const mine = new Set(nodes.filter((n) => n.profileId === profileId).map((n) => n.id));
    if (!mine.size) return p;
    let graph = p.graph;
    for (const nid of mine) {
      const priority = nextPriority(graph, newRole, nid);
      graph = { ...graph, nodes: graph.nodes.map((n) => (n.id === nid ? { ...n, role: newRole, priority, backups: [] } : n)) };
    }
    graph = { ...graph, nodes: graph.nodes.map((n) => (!mine.has(n.id) && (n.backups || []).some((b) => mine.has(b)) ? { ...n, backups: n.backups.filter((b) => !mine.has(b)) } : n)) };
    return { ...p, graph };
  });
}

// Search and the role filter on the Agents page.
export function searchProfiles(profiles, query = '', role = '') {
  const q = String(query).trim().toLowerCase();
  return (profiles || [])
    .filter((p) => !role || p.role === role)
    .filter((p) => !q || [p.name, p.role, p.provider, p.model, p.instructions].some((f) => String(f || '').toLowerCase().includes(q)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// Saved agents the tree's "+" picker offers: specialists not already in this tree.
export function savedSpecialists(profiles, graph) {
  const here = new Set((graph?.nodes || []).map((n) => n.agentKey).filter(Boolean));
  return (profiles || []).filter((p) => !isManager(p.role) && !here.has(p.id)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export function savedManagers(profiles) {
  return (profiles || []).filter((p) => isManager(p.role)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// A short line about what a saved agent runs on.
export function runsOnText(profile) {
  if (!profile?.agent) return 'No AI chosen yet';
  if (profile.agent.tool === 'auto') return 'Auto';
  return [profile.provider, profile.model].filter(Boolean).join(' · ') || profile.agent.tool;
}

// Rows for a saved agent's skills: enabled and switched off, with names from the library.
export function profileSkillRows(library, installed, disabled) {
  const byId = new Map((library || []).map((s) => [s.id, s]));
  const row = (id, on) => ({ id, on, name: byId.get(id)?.name || id, description: byId.get(id)?.description || '' });
  return [...(installed || []).map((id) => row(id, true)), ...(disabled || []).map((id) => row(id, false))].filter((r) => byId.has(r.id));
}

// Tool changes made from the tree or the chat to nodes that follow a saved agent (Use connected tools,
// Use both tools, the chat's AI picker): they belong to the profile, or the profile would undo them.
// Returns the profiles to save.
export function profileEdits(before, after, profiles) {
  const byId = new Map((profiles || []).map((p) => [p.id, p]));
  const prev = new Map((before?.nodes || []).map((n) => [n.id, n]));
  const out = new Map();
  for (const n of after?.nodes || []) {
    const p = n.profileId && byId.get(n.profileId);
    const old = prev.get(n.id);
    if (!p || !old) continue;
    if (JSON.stringify(n.agent ?? null) === JSON.stringify(old.agent ?? null)) continue;
    out.set(p.id, { ...p, agent: n.agent ?? null, provider: n.agent ? n.provider || '' : '', model: n.agent ? n.model || '' : '' });
  }
  return [...out.values()];
}

// The same node, no longer following its saved agent in this project only (keeps its settings and key).
export function detachNode(graph, nodeId, profiles) {
  const byId = new Map((profiles || []).map((p) => [p.id, p]));
  return { ...graph, nodes: graph.nodes.map((n) => {
    if (n.id !== nodeId || !n.profileId) return n;
    const rest = { ...withProfile(n, byId) };
    delete rest.profileId;
    return rest;
  }) };
}
