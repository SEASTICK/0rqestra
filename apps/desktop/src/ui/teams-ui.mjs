// Text and choices for the Teams page, kept apart from the components so they are unit-tested.

export const LINK_TEXT = {
  linked: 'Linked on this computer',
  missing: 'Linked folder is missing',
  mismatch: 'Linked folder points elsewhere',
  unreadable: 'Linked folder cannot be read',
};

export function linkLine(link) {
  if (!link) return { text: 'Not linked on this computer', tone: 'muted' };
  return { text: LINK_TEXT[link.state] || link.state, tone: link.state === 'linked' ? 'good' : 'warn' };
}

export function repoName(repo) {
  return repo ? `${repo.owner}/${repo.name}` : '';
}

export function inviteLine(invite, now = Date.now()) {
  if (invite.state === 'used') return 'Accepted';
  if (invite.state === 'revoked') return 'Withdrawn';
  if (invite.state === 'expired') return 'Expired';
  const hours = Math.max(0, Math.round((Date.parse(invite.expiresAt) - now) / 3600000));
  return hours >= 48 ? `Waiting · expires in ${Math.round(hours / 24)} days` : `Waiting · expires in ${hours} h`;
}

// Local projects a checkout can be linked to: not already linked to another shared project.
export function projectChoices(projects, teams, sharedProjectId = null) {
  const taken = new Set();
  for (const t of teams || []) for (const p of t.projects || []) if (p.link && p.id !== sharedProjectId) taken.add(p.link.localProjectId);
  return (projects || []).filter((p) => !taken.has(p.id)).map((p) => ({ id: p.id, name: p.name }));
}

export function localName(projects, localProjectId) {
  return (projects || []).find((p) => p.id === localProjectId)?.name || 'a project that is no longer on this computer';
}

// Whether a chosen folder has a remote for the shared repository (the main process checks again).
export function selectionMatches(selection, repoKey) {
  return Boolean(selection?.remotes?.some((r) => r.identity?.key === repoKey));
}

export function signInTitle(view) {
  if (!view) return 'Teams';
  if (view.status === 'unconfigured') return 'Teams is not set up';
  if (view.status === 'signed_in') return view.username ? `Signed in as @${view.username} (${view.email})` : `Signed in as ${view.email}`;
  if (view.status === 'code_sent') return `Code sent to ${view.pendingEmail}`;
  return 'Sign in to Teams';
}

export const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---- Phase 2: Team Bridge -------------------------------------------------------------------

// The shared project this local project is linked to on this computer, with its team. Null for a
// solo project, so the tree keeps its usual layout.
// The shared projects the person is in, for AI & Billing's project budgets: id, name, team and whether they own it.
export function sharedProjectsOf(view) {
  if (!view || view.status !== 'signed_in') return [];
  return (view.teams || []).flatMap((team) => (team.projects || []).map((p) => ({ id: p.id, name: p.name, teamName: team.name, isOwner: Boolean(team.isOwner) })));
}

export function linkedTeamProject(view, localProjectId) {
  if (!view || view.status !== 'signed_in') return null;
  for (const team of view.teams || []) {
    for (const project of team.projects || []) {
      if (project.link?.localProjectId === localProjectId && project.link.state === 'linked') return { team, project };
    }
  }
  return null;
}

// A teammate's name for the bridge: their username (anything after an @ is dropped).
export function displayName(name) {
  const local = String(name || '').split('@')[0] || 'Teammate';
  return local.length > 24 ? `${local.slice(0, 23)}…` : local;
}

// One person's status on the bridge: Online (connected and active), Away (connected, computer idle) or
// Offline (disconnected, or their presence expired). Presence is about the app connection only, never
// about whether their agents are running.
export function memberStatus(view, projectId, userId) {
  const p = view?.presence?.[projectId];
  if (!p) return 'connecting';
  if (userId === view.userId) return p.publishing ? 'online' : p.connection === 'live' ? 'away' : p.connection;
  if (p.connection !== 'live') return p.connection;
  if (!p.online.includes(userId)) return 'offline';
  return (p.away || []).includes(userId) ? 'away' : 'online';
}

// The name above a member's Manager: their display name, or their username when they have none.
export function memberLabel(view, member) {
  if (!member) return 'Teammate';
  if (member.userId === view?.userId && view?.displayName) return view.displayName.slice(0, 40);
  const friend = (view?.friends || []).find((f) => f.userId === member.userId);
  const name = friend?.displayName || member.displayName;
  return name ? String(name).slice(0, 40) : `@${displayName(member.name)}`;
}

export const STATUS_TEXT = {
  online: 'Online',
  offline: 'Offline',
  away: 'Away',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  unavailable: 'Status unavailable',
};

export function bridgeSummary(view, team, project) {
  const p = view?.presence?.[project.id];
  if (!p || p.connection === 'connecting') return 'Connecting…';
  if (p.connection !== 'live') return STATUS_TEXT[p.connection];
  const others = team.members.filter((m) => m.userId !== view.userId);
  const online = others.filter((m) => p.online.includes(m.userId)).length;
  return others.length === 0 ? 'No teammates yet' : `${online} of ${others.length} teammate${others.length === 1 ? '' : 's'} online`;
}

// Positions next to your Manager: Manager ↔ Team Bridge ↔ each teammate's Manager.
export const NODE_W = 224;
export const NODE_H = 159;
// `saved` holds boxes the user moved or tidied: { bridge: {x,y}, [userId]: {x,y} } in tree coordinates.
export function bridgeLayout(manager, teammateCount, saved = {}, ids = []) {
  if (!manager) return null;
  const at = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null);
  const bridge = at(saved.bridge) || { x: manager.x + NODE_W + 90, y: manager.y };
  const base = { x: manager.x + NODE_W + 90 + NODE_W + 90, y: manager.y };
  const teammates = Array.from({ length: teammateCount }, (_, i) => at(saved[ids[i]]) || { x: base.x, y: base.y + i * (NODE_H + 30) });
  return { bridge, teammates };
}

// The team canvas: my tree (as it is), the Team Bridge to the right of my Manager, and each teammate's own
// tree to the right of the bridge, read-only, with their Manager on the same row as mine. Each teammate's
// tree keeps its own shape; it is only moved as a whole. `saved` holds positions the user dragged:
// { bridge: {x,y}, [userId]: {x,y} } where a userId's position is where that teammate's Manager sits.
export const TREE_GAP = 120;
export function teamCanvasLayout(manager, members = [], saved = {}) {
  if (!manager) return null;
  const at = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null);
  const bridge = at(saved.bridge) || { x: manager.x + NODE_W + 90, y: manager.y };
  let left = bridge.x + NODE_W + 90;
  const trees = members.map((m) => {
    const nodes = (m.graph?.nodes || []).filter((n) => n && typeof n.id === 'string');
    const theirManager = nodes.find((n) => n.role === 'Manager') || null;
    const xs = nodes.map((n) => (Number.isFinite(n.x) ? n.x : 0));
    const minX = xs.length ? Math.min(...xs) : 0;
    const maxX = xs.length ? Math.max(...xs) + NODE_W : NODE_W;
    const mx = theirManager && Number.isFinite(theirManager.x) ? theirManager.x : minX;
    const my = theirManager && Number.isFinite(theirManager.y) ? theirManager.y : 0;
    // Where their Manager goes: dragged there, or the next free column, level with my Manager.
    const target = at(saved[m.userId]) || { x: left + (mx - minX), y: manager.y };
    const dx = target.x - mx;
    const dy = target.y - my;
    left = Math.max(left, maxX + dx) + TREE_GAP;
    const placed = nodes.map((n) => ({ ...n, x: (Number.isFinite(n.x) ? n.x : mx) + dx, y: (Number.isFinite(n.y) ? n.y : my) + dy }));
    const managerBox = theirManager ? placed.find((n) => n.id === theirManager.id) : { id: 'manager', role: 'Manager', name: 'Manager', x: target.x, y: target.y, placeholder: true };
    const ids = new Set(placed.map((n) => n.id));
    return { userId: m.userId, nodes: theirManager ? placed : [managerBox], edges: (m.graph?.edges || []).filter((e) => ids.has(e.from) && ids.has(e.to)), manager: managerBox };
  });
  return { bridge, trees };
}

export const TEAM_GAP = 40;
// "Arrange": the bridge right above the Manager, and everyone in a row above the bridge, centred on the
// Manager. `rows` is how many rows the team takes above the Manager (always 2).
export const TEAM_ROWS = 2;
export function arrangeAbove(manager, ids) {
  const step = NODE_W + 48;
  const left = manager.x + NODE_W / 2 - (ids.length * step - 48) / 2;
  const saved = { bridge: { x: manager.x, y: manager.y - NODE_H - TEAM_GAP } };
  ids.forEach((id, i) => { saved[id] = { x: Math.round(left + i * step), y: manager.y - 2 * (NODE_H + TEAM_GAP) }; });
  return saved;
}

// Everyone in the shared project as a box on the bridge: you first, then the others by name, each with the
// approved work they run right now (their active briefs). Your own runs that the server does not have yet are
// included from this computer, marked as not synced. Only titles and states: never prompts or chat.
export const MAX_WORK_SHOWN = 2;
export function personBoxes(view, linked) {
  if (!view || !linked) return [];
  const { team, project } = linked;
  const me = view.userId;
  const active = (b) => b.status === 'in_progress' || b.status === 'blocked';
  const briefs = (project.briefs || []).filter(active);
  const known = new Set(briefs.map((b) => b.runId));
  const local = (view.localBriefs?.[project.id] || []).filter((b) => active(b) && !known.has(b.runId))
    .map((b) => ({ id: `local-${b.runId}`, runId: b.runId, title: b.title, status: b.status, authorId: me, updatedAt: b.updatedAt, unsynced: b.sync !== 'synced' }));
  const all = [...briefs, ...local];
  const time = (b) => (typeof b.updatedAt === 'number' ? b.updatedAt : Date.parse(b.updatedAt) || 0);
  const people = [...(team.members || [])].sort((a, b) => Number(b.userId === me) - Number(a.userId === me) || String(a.name).localeCompare(String(b.name)));
  return people.map((m) => {
    const work = all.filter((b) => b.authorId === m.userId).sort((a, b) => time(b) - time(a));
    return {
      userId: m.userId,
      name: displayName(m.name),
      you: m.userId === me,
      owner: m.role === 'owner',
      status: memberStatus(view, project.id, m.userId),
      work: work.slice(0, MAX_WORK_SHOWN).map((b) => ({ id: b.id, title: b.title, status: b.status, unsynced: Boolean(b.unsynced) })),
      more: Math.max(0, work.length - MAX_WORK_SHOWN),
    };
  });
}

// ---- Phase 3: work briefs -------------------------------------------------------------------

export const BRIEF_STATUS_TEXT = { in_progress: 'In progress', blocked: 'Blocked', completed: 'Completed', stopped: 'Stopped', failed: 'Failed' };
// Live Sync phase 3: the shared task register's open statuses.
export const REGISTRY_STATUS_TEXT = { planned: 'Planned', waiting: 'Waiting', active: 'Working' };

// Universal Workspace phase 5: a shared task's status line in the Team Bridge (who holds it).
// Phase 8.8: the Team Bridge's coordination line, from the shared task registry only (no AI, no private data):
// who works, what waits for another team, what is blocked, what is under review or done. stale: the connection to
// the project is not live, so this is the last known state, not the current one.
export function bridgeCoordination(view, project) {
  const tasks = project?.sharedTasks?.tasks || [];
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const others = (t) => (t.blockedBy || []).some((b) => { const d = byKey.get(b.key); return !d || !d.mine; });
  const counts = {
    working: tasks.filter((t) => t.status === 'claimed' && !(t.blockedBy || []).length && t.verification !== 'blocked').length,
    waitingOnOthers: tasks.filter((t) => (t.status === 'open' || t.status === 'claimed') && t.mine && others(t)).length,
    blocked: tasks.filter((t) => t.verification === 'blocked' || (t.status !== 'done' && t.status !== 'cancelled' && (t.blockers || []).length)).length,
    failed: tasks.filter((t) => t.verification === 'failed').length,
    done: tasks.filter((t) => t.status === 'done').length,
    verified: tasks.filter((t) => t.status === 'done' && t.verification === 'passed').length,
  };
  const connection = view?.presence?.[project?.id]?.connection || 'connecting';
  const stale = connection !== 'live';
  const parts = [];
  if (counts.working) parts.push(`${counts.working} working`);
  if (counts.waitingOnOthers) parts.push(`${counts.waitingOnOthers} waiting for another team`);
  if (counts.blocked) parts.push(`${counts.blocked} blocked`);
  if (counts.failed) parts.push(`${counts.failed} failed checks`);
  if (counts.done) parts.push(`${counts.done} done${counts.verified < counts.done ? ` (${counts.verified} verified)` : ''}`);
  const line = parts.length ? parts.join(' · ') : 'No shared tasks right now';
  return { ...counts, stale, line: stale && tasks.length ? `${line} · last known, not live` : line };
}

export function sharedTaskStatus(t) {
  if (t.status === 'claimed') return t.mine ? 'Yours' : `Held by ${t.owner || 'a teammate'}`;
  if (t.status === 'expired') return `${t.owner || 'A teammate'}'s claim ran out`;
  if (t.status === 'done') return t.owner ? `Done by ${t.owner}` : 'Done';
  if (t.status === 'cancelled') return 'Withdrawn';
  return t.blockedBy?.length ? 'Blocked' : 'Open';
}

export function ago(then, now = Date.now()) {
  const t = typeof then === 'number' ? then : Date.parse(then);
  if (!Number.isFinite(t)) return 'unknown';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

// The shown briefs may be old when the live connection is not up: say so, with their age.
export function briefsNotice(view, projectId, now = Date.now()) {
  const conn = view?.presence?.[projectId]?.connection;
  const at = view?.briefsAt?.[projectId];
  if (conn === 'live') return null;
  if (!at) return 'Active work has not been loaded yet.';
  return `Shown as of ${ago(at, now)}. It may be out of date until the connection is back.`;
}

// This computer's briefs that the server does not have yet.
export function unsyncedBriefs(view, projectId) {
  return (view?.localBriefs?.[projectId] || []).filter((b) => b.sync !== 'synced');
}

// ---- Friends and team invitations ------------------------------------------------------------

export function friendGroups(view) {
  const all = view?.status === 'signed_in' ? view.friends || [] : [];
  const byName = (a, b) => a.username.localeCompare(b.username);
  return {
    incoming: all.filter((f) => f.state === 'incoming').sort(byName),
    outgoing: all.filter((f) => f.state === 'outgoing').sort(byName),
    friends: all.filter((f) => f.state === 'friend').sort(byName),
  };
}

// A person's name in friends lists: the display name with the username, or the username alone
// when the display name adds nothing. Never an email address.
export function friendLabel(person) {
  const username = String(person?.username || 'unknown');
  const shown = String(person?.displayName || '').trim();
  return shown && shown.toLowerCase() !== username.toLowerCase() ? { name: shown, handle: `@${username}` } : { name: `@${username}`, handle: '' };
}

// What a found person's card says, and which action it offers: "send", "accept" (they asked you
// first) or none.
export function candidateState(candidate) {
  switch (candidate?.relation) {
    case 'self': return { text: 'That is your own username.', action: null };
    case 'friend': return { text: 'You are already friends.', action: null };
    case 'outgoing': return { text: 'Your request is waiting for their answer.', action: null };
    case 'incoming': return { text: 'They already sent you a friend request.', action: 'accept' };
    default: return { text: '', action: 'send' };
  }
}

// The message after "Send request", by what the server did.
export function sendOutcomeText(outcome, username) {
  const at = `@${username}`;
  switch (outcome) {
    case 'already_pending': return { tone: 'info', text: `You already sent ${at} a request. It is waiting for their answer.` };
    case 'already_friends': return { tone: 'info', text: `You and ${at} are already friends.` };
    case 'incoming_pending': return { tone: 'info', text: `${at} already sent you a request. Accept it to become friends.` };
    case 'accepted': return { tone: 'ok', text: `You and ${at} are now friends.` };
    default: return { tone: 'ok', text: `Friend request sent to ${at}.` };
  }
}

export function incomingTeamInvites(view) {
  return view?.status === 'signed_in' ? (view.teamInvites || []).filter((i) => i.direction === 'incoming') : [];
}

// Friends the owner can still invite to this team: not a member, no invitation waiting.
export function invitableFriends(view, team) {
  const waiting = new Set((view?.teamInvites || []).filter((i) => i.direction === 'outgoing' && i.teamId === team.id).map((i) => i.userId));
  const members = new Set(team.members.map((m) => m.userId));
  return friendGroups(view).friends.filter((f) => !members.has(f.userId) && !waiting.has(f.userId));
}

export function outgoingTeamInvites(view, team) {
  return (view?.teamInvites || []).filter((i) => i.direction === 'outgoing' && i.teamId === team.id);
}

// What waits for an answer from this person: friend requests and team invitations.
export function waitingCount(view) {
  return friendGroups(view).incoming.length + incomingTeamInvites(view).length;
}

// ---- Team chat --------------------------------------------------------------------------------

// Messages from others since the person last opened the Team Bridge (seen: ms, or 0 for never).
export function unreadCount(view, projectId, seen) {
  const messages = view?.chat?.[projectId]?.messages || [];
  return messages.filter((m) => m.authorId !== view.userId && Date.parse(m.createdAt) > (Number(seen) || 0)).length;
}

export const SORT_REQUEST = 'Sort what the team asked for in the team chat: who wants what, where it overlaps with what I want, and who should do which part in what order. Do not start any work yet.';

// ---- Starting a project together (Friends) ---------------------------------------------------

// Pending project invitations with this friend, in one direction.
export function projectInvitesWith(view, userId, direction) {
  return view?.status === 'signed_in' ? (view.projectInvites || []).filter((i) => i.userId === userId && i.direction === direction) : [];
}

export function incomingProjectInvites(view) {
  return view?.status === 'signed_in' ? (view.projectInvites || []).filter((i) => i.direction === 'incoming') : [];
}

// Shared projects I could invite this friend to. Team membership opens every project of a team, so
// only a project that is alone in a team I own can be offered; the others say why not.
export function togetherChoices(view, friendUserId) {
  if (view?.status !== 'signed_in') return [];
  const waiting = new Set(projectInvitesWith(view, friendUserId, 'outgoing').map((i) => i.projectId));
  const out = [];
  for (const t of view.teams || []) {
    if (!t.isOwner) continue;
    for (const p of t.projects || []) {
      const member = t.members.some((m) => m.userId === friendUserId);
      const reason = member ? 'Already in this project' : waiting.has(p.id) ? 'Invitation pending' : t.projects.length > 1 ? `Shares the team ${t.name} with other projects` : null;
      if (member) continue;
      out.push({ id: p.id, name: p.name, repo: p.repo, teamName: t.name, linked: Boolean(p.link), ok: !reason, reason });
    }
  }
  return out.sort((a, b) => Number(b.ok) - Number(a.ok) || a.name.localeCompare(b.name));
}

// Shared projects both of us are in, with my own checkout's state on this computer.
export function projectsTogether(view, friendUserId) {
  if (view?.status !== 'signed_in') return [];
  return (view.teams || []).flatMap((t) => (t.members.some((m) => m.userId === friendUserId) ? t.projects.map((p) => ({ project: p, team: t })) : []));
}

// Membership, presence and checkout readiness are separate facts about a teammate in a project.
export function togetherStatus(view, project, userId) {
  const online = (view?.presence?.[project.id]?.online || []).includes(userId);
  const live = view?.presence?.[project.id]?.connection === 'live';
  return {
    presence: live ? (online ? 'online' : 'offline') : 'unknown',
    myCheckout: project.link?.state === 'linked' ? 'ready' : project.link ? 'needs attention' : 'needs setup',
  };
}

// The backend the Team Bridge runs through, for the bridge panel (host only, never a key).
export function bridgeBackend(server) {
  try {
    const host = new URL(String(server || '')).host;
    if (!host) return 'No 0rqestra server configured';
    return /\.supabase\.(co|in)$/.test(host) ? `Supabase (${host.split('.')[0]})` : host;
  } catch {
    return 'No 0rqestra server configured';
  }
}

// ---- Shared checklist ---------------------------------------------------------------------------

export const CHECKLIST_STATUS_TEXT = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', done: 'Done' };
const CHECKLIST_ORDER = { blocked: 0, in_progress: 1, todo: 2, done: 3 };

// Done out of all active (not archived) items.
export function checklistProgress(view, projectId) {
  const items = (view?.checklist?.[projectId]?.items || []).filter((i) => !i.archived);
  return { done: items.filter((i) => i.status === 'done').length, total: items.length };
}

// The items to show: active or archived, optionally only mine; blocked first, then in progress, to
// do and done, each newest change first.
export function checklistItems(view, projectId, { mine = false, archived = false } = {}) {
  const me = view?.userId;
  const time = (i) => Date.parse(i.updatedAt) || 0;
  return (view?.checklist?.[projectId]?.items || [])
    .filter((i) => i.archived === archived && (!mine || i.assigneeId === me))
    .sort((a, b) => CHECKLIST_ORDER[a.status] - CHECKLIST_ORDER[b.status] || time(b) - time(a));
}

const LOCAL_RUN_TEXT = { running: 'Running', done: 'Finished', failed: 'Did not finish', stopped: 'Stopped' };

// What the linked run did: this computer's own run if it is here, else its work brief from the
// server. finished: the run ended well, so "Mark done" is offered (the person decides).
export function checklistRunState(item, localRuns = []) {
  if (!item?.runId) return null;
  const local = localRuns.find((r) => r.id === item.runId);
  if (local) return { label: LOCAL_RUN_TEXT[local.status] || local.status, outcome: local.outcome || null, finished: local.status === 'done', title: local.goal || '' };
  if (item.run) return { label: BRIEF_STATUS_TEXT[item.run.status] || item.run.status, outcome: item.run.outcome || null, finished: item.run.status === 'completed', title: item.run.title || '' };
  return { label: 'Run not shared yet', outcome: null, finished: false, title: '' };
}

// The text "Plan with Manager" puts in the message box. The Manager plans; Start still asks first.
export function planPrompt(item) {
  const notes = String(item?.notes || '').trim();
  return `Plan this task from our shared checklist: ${String(item?.title || '').trim()}${notes ? `\n\nNotes: ${notes}` : ''}`;
}

// The message after a claim, naming who has the item when someone else got it first.
export function claimText(result, nameOf) {
  if (result?.outcome === 'claimed') return 'It is yours now.';
  if (result?.outcome === 'yours') return 'It was already yours.';
  if (result?.outcome === 'archived') return 'That item is archived.';
  return `${nameOf(result?.assigneeId) || 'Someone else'} claimed it first.`;
}

// ---- Friends page layout ------------------------------------------------------------------------

// One or two letters for an avatar: from the display name, else the username.
export function initialsOf(person) {
  const shown = String(person?.displayName || '').trim();
  const words = (shown || String(person?.username || '?')).replace(/^@/, '').split(/[\s_.-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2);
  return letters.toUpperCase();
}

// What waits for me on each tab: incoming friend requests, and incoming project or team invitations.
export function friendsTabCounts(view) {
  const groups = friendGroups(view);
  return {
    friends: 0,
    requests: groups.incoming.length,
    invites: incomingProjectInvites(view).length + incomingTeamInvites(view).length,
  };
}

// The page uses two columns when its own width allows a list and a detail column side by side.
export const FRIENDS_TWO_COLUMNS_AT = 760;
export const friendsLayout = (width) => (width >= FRIENDS_TWO_COLUMNS_AT ? 'two' : 'one');

// A friend's status from friends' presence: 'online', 'idle', 'away' or 'offline', or, while my own
// connection is not live, 'checking' (loading) or 'unavailable', so a connection problem never makes
// every friend look Offline. Always with text.
export const FRIEND_STATUS_TEXT = { online: 'Online', idle: 'Idle', away: 'Away', offline: 'Offline' };
export function friendStatus(view, userId) {
  const p = view?.friendsPresence;
  if (!p || p.connection === 'off') return { state: 'checking', text: 'Status loading…' };
  if (p.connection === 'unavailable') return { state: 'unavailable', text: 'Status unavailable' };
  if (p.connection !== 'live') return { state: 'checking', text: p.connection === 'reconnecting' ? 'Reconnecting…' : 'Status loading…' };
  const state = p.statuses?.[userId] || ((p.online || []).includes(userId) ? 'online' : 'offline');
  return { state, text: FRIEND_STATUS_TEXT[state] || 'Offline' };
}

// The "Add friend or team…" dialog for one local project: whether it is shared yet, who has access,
// which friends can be invited (and why not), and which teams it could be shared with.
export function shareOptions(view, localProjectId) {
  if (view?.status !== 'signed_in') return null;
  let linked = null;
  for (const team of view.teams || []) for (const project of team.projects || []) if (project.link?.localProjectId === localProjectId) linked = { team, project };
  const pending = linked ? (view.projectInvites || []).filter((i) => i.direction === 'outgoing' && i.projectId === linked.project.id) : [];
  const pendingIds = new Set(pending.map((i) => i.userId));
  const memberIds = new Set((linked?.team.members || []).map((m) => m.userId));
  const blocked = !linked ? null
    : !linked.team.isOwner ? `Only the owner of ${linked.team.name} can invite people to it.`
    : linked.team.projects.length > 1 ? `${linked.team.name} has other projects too, so a friend would see them. Share this project with a team of its own instead.`
    : null;
  const friends = friendGroups(view).friends.map((f) => ({
    ...f,
    member: memberIds.has(f.userId),
    pending: pendingIds.has(f.userId),
    reason: memberIds.has(f.userId) ? 'Already has access' : pendingIds.has(f.userId) ? 'Pending' : blocked,
  }));
  const teams = (view.teams || []).filter((t) => t.isOwner && (!linked || t.id !== linked.team.id)).map((t) => ({
    id: t.id, name: t.name,
    gaining: t.members.filter((m) => !m.isYou),
    otherProjects: t.projects.map((p) => p.name),
  }));
  return { linked, pending, friends, teams };
}

// ---- Friends list: search, Online filter, pins, unread, notes ----------------------------------

// Friends matching the search (username or display name), optionally only those with a live session,
// pinned ones first, then by name.
export function visibleFriends(view, { query = '', onlineOnly = false, pins = [] } = {}) {
  const q = String(query).trim().replace(/^@/, '').toLowerCase();
  const pinned = new Set(pins);
  return friendGroups(view).friends
    .filter((f) => !q || f.username.toLowerCase().includes(q) || String(f.displayName || '').toLowerCase().includes(q))
    .filter((f) => !onlineOnly || ['online', 'idle', 'away'].includes(friendStatus(view, f.userId).state))
    .sort((a, b) => Number(pinned.has(b.userId)) - Number(pinned.has(a.userId)) || a.username.localeCompare(b.username));
}

export function togglePin(pins, userId) {
  return pins.includes(userId) ? pins.filter((p) => p !== userId) : [...pins, userId].slice(-50);
}

// "Active 20 min ago" for an offline friend who shares it (the server rounds it to 5 minutes).
export function lastActiveText(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 5) return 'Active just now';
  if (min < 60) return `Active ${Math.round(min / 5) * 5} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `Active ${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'Active yesterday' : d < 30 ? `Active ${d} days ago` : 'Active over a month ago';
}

// Unread: items not marked seen yet. Requests are incoming friend requests; invites are incoming
// project and team invitations.
export function unreadItems(view, seen = { requests: [], invites: [] }) {
  const s = { requests: new Set(seen.requests || []), invites: new Set(seen.invites || []) };
  const requests = friendGroups(view).incoming.map((f) => f.requestId).filter((id) => !s.requests.has(id));
  const invites = [...incomingProjectInvites(view).map((i) => i.id), ...incomingTeamInvites(view).map((i) => i.id)].filter((id) => !s.invites.has(id));
  return { requests, invites };
}

// Notes between me and this friend, newest first, and the ones from them I have not read.
export function notesWith(view, friendId) {
  const me = view?.userId;
  return (view?.notes || []).filter((n) => (n.senderId === friendId && n.recipientId === me) || (n.senderId === me && n.recipientId === friendId));
}
export function unreadNotesFrom(view, friendId) {
  return notesWith(view, friendId).filter((n) => n.senderId === friendId && !n.readAt);
}
export function projectName(view, projectId) {
  for (const t of view?.teams || []) for (const p of t.projects || []) if (p.id === projectId) return p.name;
  return 'a project you no longer share';
}

// Projects a team shares that this computer has no linked checkout of yet. A teammate sees these
// in the sidebar and on the project page, so they know the work is shared and can link their copy.
export function unlinkedShared(view) {
  if (!view || view.status !== 'signed_in') return [];
  // A project being joined (Accept & Join Project) shows in the join card instead.
  const joining = new Set((view.joins || []).map((j) => j.sharedProjectId).filter(Boolean));
  const out = [];
  for (const team of view.teams || []) for (const project of team.projects || []) if (!project.link && !joining.has(project.id)) out.push({ team, project });
  return out;
}

// The loggbok: one person's work in a shared project as short lines grouped by day, newest first.
// An item is a work brief: its title, its outcome (a short summary) and when it last changed.
const LOG_STATUS = { in_progress: 'Working on', blocked: 'Blocked', completed: 'Finished', stopped: 'Stopped', failed: 'Failed' };
const startOfDay = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export function logbookEntries(items, now = Date.now()) {
  const rows = (items || [])
    .map((i) => {
      const at = Date.parse(i.finishedAt || i.updatedAt) || 0;
      const outcome = typeof i.outcome === 'string' ? i.outcome.replace(/\s+/g, ' ').trim() : '';
      const title = String(i.title || '').replace(/\s+/g, ' ').trim();
      return { id: i.id || i.runId, at, status: i.status, statusText: LOG_STATUS[i.status] || i.status, title: title.length > 120 ? `${title.slice(0, 117)}…` : title, summary: outcome.length > 200 ? `${outcome.slice(0, 197)}…` : outcome };
    })
    .sort((a, b) => b.at - a.at);
  const days = [];
  for (const r of rows) {
    const key = startOfDay(r.at);
    let day = days.find((d) => d.key === key);
    if (!day) {
      const diff = Math.round((startOfDay(now) - key) / 86_400_000);
      day = { key, label: diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : new Date(r.at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' }), entries: [] };
      days.push(day);
    }
    day.entries.push({ ...r, time: new Date(r.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) });
  }
  return days;
}
