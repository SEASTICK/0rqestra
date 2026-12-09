// The Team Bridge in the tree: each member of a shared project has their own Manager and agents. My tree is
// the project's tree here (editable as always); the Team Bridge sits beside my Manager, and every teammate's
// own tree hangs off the bridge, read-only: it is drawn from the server (member_trees), never saved into my
// tree, and cannot be edited or run from this computer. A compact name and live status sit above each Manager.
// Solo projects do not show any of this.
import React, { useEffect, useRef, useState } from 'react';
import { Pic } from './Avatars.jsx';
import { LiveTestSection } from './LiveTest.jsx';
import { LiveAgentBadge, LiveWorkSection } from './LiveWork.jsx';
import { BRIEF_STATUS_TEXT, REGISTRY_STATUS_TEXT, sharedTaskStatus, NODE_H, NODE_W, STATUS_TEXT, ago, briefsNotice, unsyncedBriefs, bridgeSummary, displayName, memberLabel, memberStatus, personBoxes, repoName, bridgeBackend, checklistProgress, teamCanvasLayout, bridgeCoordination } from './teams-ui.mjs';

// The teammates whose trees are drawn: everyone in the project but me, with their tree from the server (null
// until they have one), plus the earlier shared tree when it is shown as a reference.
export function teammateTrees(view, linked, { showLegacy = false } = {}) {
  if (!view || !linked) return [];
  const trees = view.trees?.[linked.project.id];
  const people = (linked.team.members || []).filter((m) => m.userId !== view.userId)
    .sort((a, b) => memberLabel(view, a).localeCompare(memberLabel(view, b)))
    .map((m) => ({ userId: m.userId, member: m, graph: trees?.members?.[m.userId]?.graph || null }));
  if (showLegacy && trees?.legacy?.graph) people.push({ userId: 'legacy', legacy: true, graph: trees.legacy.graph });
  return people;
}

function layoutFor(graph, linked, view, managerAt, opts) {
  const original = graph.nodes.find((n) => n.role === 'Manager');
  if (!linked || !original) return null;
  const manager = managerAt ? managerAt(original) : original;
  const people = teammateTrees(view, linked, opts);
  return { manager, people, layout: teamCanvasLayout(manager, people, linked.saved || {}) };
}

// The boxes the tree's "fit" should include, in tree coordinates: the bridge and every teammate's tree.
export function overlayBoxes(graph, linked, view, opts = {}) {
  const l = layoutFor(graph, linked, view, null, opts);
  if (!l?.layout) return [];
  return [l.layout.bridge, ...l.layout.trees.flatMap((t) => t.nodes.map((n) => ({ x: n.x, y: n.y - 34 })))];
}

function edgePath(ax, ay, bx, by) {
  const mid = (ax + bx) / 2;
  return `M ${ax} ${ay} C ${mid} ${ay}, ${mid} ${by}, ${bx} ${by}`;
}
// Manager → its agents, the way the tree draws its own connections (from the bottom to the top).
function downPath(a, b) {
  const ax = a.x + NODE_W / 2, ay = a.y + NODE_H, bx = b.x + NODE_W / 2, by = b.y;
  const mid = (ay + by) / 2;
  return `M ${ax} ${ay} C ${ax} ${mid}, ${bx} ${mid}, ${bx} ${by}`;
}
const side = (a, b) => (b.x >= a.x ? edgePath(a.x + NODE_W, a.y + NODE_H / 2, b.x, b.y + NODE_H / 2) : edgePath(a.x, a.y + NODE_H / 2, b.x + NODE_W, b.y + NODE_H / 2));
const readiness = (node) => node.available === true ? "Ready on their computer" : node.available === false ? "Unavailable on their computer" : "Availability unknown";

// The compact label above a Manager: the person's name and a live status, always with text.
function ManagerLabel({ at, name, status, you, title, onClick }) {
  return (
    <div className={`manager-label ${you ? 'is-you' : ''} ${onClick ? 'is-clickable' : ''}`} style={{ left: at.x, top: at.y - 30, width: NODE_W }} title={title || undefined}
      {...(onClick ? { role: 'button', tabIndex: 0, 'aria-label': `${name}: open the logbook`, onPointerDown: (e) => e.stopPropagation(), onClick, onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') onClick(e); } } : {})}>
      <span className={`status-dot team-dot-${status}`} aria-hidden="true"/>
      <span className="manager-label-name">{name}</span>
      <span className="manager-label-status">{STATUS_TEXT[status] || status}</span>
    </div>
  );
}

export function TeamOverlay({ graph, linked, view, onOpen, onPerson, managerAt, team, Icon, unread = 0, showLegacy = false }) {
  const [inspect, setInspect] = useState(null);
  const l = layoutFor(graph, linked, view, managerAt, { showLegacy });
  if (!l?.layout) return null;
  const { manager, people } = l;
  // A dragged bridge or tree follows the pointer (the position is kept for this project).
  const place = (key, pos) => (team ? team.at(key, pos) : pos);
  const bridge = place('bridge', l.layout.bridge);
  const trees = l.layout.trees.map((t) => {
    const to = place(t.userId, { x: t.manager.x, y: t.manager.y });
    const dx = to.x - t.manager.x, dy = to.y - t.manager.y;
    const move = (n) => ({ ...n, x: n.x + dx, y: n.y + dy });
    return { ...t, nodes: t.nodes.map(move), manager: move(t.manager) };
  });
  const open = (e) => { e.stopPropagation(); if (team?.wasDragged()) return; onOpen(); };
  // A person's box opens that person's loggbok; the bridge box opens the Team Bridge.
  const openPerson = (p) => (e) => { e.stopPropagation(); if (team?.wasDragged()) return; if (onPerson) onPerson(p); else onOpen(); };
  const grab = (key, pos) => (team ? { onPointerDown: (e) => { e.stopPropagation(); team.down(e, key, pos); }, onPointerMove: team.move, onPointerUp: (e) => { e.stopPropagation(); team.up(); } } : { onPointerDown: (e) => e.stopPropagation() });
  const me = (linked.team.members || []).find((m) => m.userId === view.userId) || { userId: view.userId, name: view.username || 'you' };
  const work = Object.fromEntries(personBoxes(view, linked).map((p) => [p.userId, p]));
  const workText = (userId) => { const p = work[userId]; return p?.work.length ? `Working on ${p.work.map((w) => w.title).join(', ')}${p.more ? ` and ${p.more} more` : ''}` : 'No team run right now'; };
  const shown = inspect && trees.find((t) => t.userId === inspect.userId)?.nodes.find((n) => n.id === inspect.nodeId);
  const owner = inspect && people.find((p) => p.userId === inspect.userId);
  return (
    <>
      <svg className="edges team-edges" width="5000" height="4000" aria-hidden="true">
        <path className="edge-line team-edge" d={side(manager, bridge)}/>
        {trees.map((t) => (
          <g key={t.userId}>
            {!people.find((p) => p.userId === t.userId)?.legacy && <path className="edge-line team-edge" d={side(bridge, t.manager)}/>}
            {t.edges.map((e) => { const a = t.nodes.find((n) => n.id === e.from); const b = t.nodes.find((n) => n.id === e.to); return a && b ? <path key={e.id || `${e.from}-${e.to}`} className="edge-line team-remote-edge" d={downPath(a, b)}/> : null; })}
          </g>
        ))}
      </svg>
      <ManagerLabel at={manager} you name={`${memberLabel(view, me)} (you)`} status={memberStatus(view, linked.project.id, view.userId)} title={workText(view.userId)} onClick={openPerson({ userId: view.userId, name: memberLabel(view, me), you: true })}/>
      <div className="agent-node team-node team-bridge-node" style={{ left: bridge.x, top: bridge.y }} role="button" tabIndex={0} aria-label={`Team Bridge for ${linked.project.name}. Open project context.`}
        {...grab('bridge', bridge)} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') open(e); }}>
        <div className="node-heading"><span className="node-avatar team-bridge-avatar"><Icon name="link" size={19}/></span><div><span className="node-role">Team Bridge</span><strong>{linked.project.name}</strong></div></div>
        <div className="node-model">{linked.project.repo ? `github.com/${repoName(linked.project.repo)}` : 'Shared project'}{linked.project.briefs?.length ? ` · ${linked.project.briefs.length} active` : ''}</div>
        {(() => { const c = bridgeCoordination(view, linked.project); return <div className={`node-model team-coordination ${c.stale ? 'is-stale' : ''}`} title="Shared tasks across every team in this project (read-only)">{c.line}</div>; })()}
        {unread > 0 && <div className="team-unread" aria-label={`${unread} new team ${unread === 1 ? 'message' : 'messages'}`}>{unread} new {unread === 1 ? 'message' : 'messages'}</div>}
        <div className="node-bottom"><span><span className={`status-dot team-dot-${view.presence?.[linked.project.id]?.connection || 'connecting'}`}/>{bridgeSummary(view, linked.team, linked.project)}</span><span className="node-bottom-actions"><span>Open</span></span></div>
      </div>
      {trees.map((t) => {
        const who = people.find((p) => p.userId === t.userId);
        const name = who?.legacy ? 'Earlier shared tree' : memberLabel(view, who?.member);
        const status = who?.legacy ? 'reference' : memberStatus(view, linked.project.id, t.userId);
        return (
          <React.Fragment key={t.userId}>
            {who?.legacy
              ? <div className="manager-label is-reference" style={{ left: t.manager.x, top: t.manager.y - 30, width: NODE_W }}><span className="manager-label-name">Earlier shared tree</span><span className="manager-label-status">Read-only</span></div>
              : <ManagerLabel at={t.manager} name={name} status={status} title={workText(t.userId)} onClick={openPerson({ userId: t.userId, name })}/>}
            {t.nodes.map((n) => {
              const isManager = n.id === t.manager.id;
              const label = n.placeholder ? `${name}'s Manager (no tree yet)` : `${n.name || n.role}${isManager ? '' : ` (${n.role})`}`;
              return (
                <div key={n.id} className={`agent-node team-node team-remote-agent ${isManager ? 'team-remote-manager' : ''} ${who?.legacy ? 'is-reference' : ''} ${n.placeholder ? 'is-placeholder' : ''}`} style={{ left: n.x, top: n.y }}
                  role="button" tabIndex={0} aria-label={`${label}, in ${name}'s tree. Read-only.`}
                  {...(isManager && !who?.legacy ? grab(t.userId, t.manager) : { onPointerDown: (e) => e.stopPropagation() })}
                  onClick={(e) => { e.stopPropagation(); if (team?.wasDragged()) return; if (!n.placeholder) setInspect({ userId: t.userId, nodeId: n.id }); }}
                  onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !n.placeholder) { e.preventDefault(); setInspect({ userId: t.userId, nodeId: n.id }); } }}>
                  <div className="node-heading">{isManager && !who?.legacy ? <Pic userId={t.userId} text={String(name || '?').slice(0, 1).toUpperCase()} className="node-avatar team-person-avatar"/> : <span className="node-avatar team-person-avatar">{String(n.name || n.role || '?').slice(0, 1).toUpperCase()}</span>}<div><span className="node-role">{n.role || 'Agent'}</span><strong>{n.placeholder ? 'Not set up yet' : (n.name || n.role)}</strong></div></div>
                  <div className="node-model">{n.placeholder ? `${name} has not opened this project yet.` : readiness(n)}</div>
                  <div className="node-bottom">{who?.legacy || n.placeholder ? <span>Read-only</span> : <LiveAgentBadge projectId={linked.project.id} userId={t.userId} agentId={n.id}/>}<span className="node-bottom-actions"><span>{who?.legacy ? 'Reference' : 'Their tree'}</span></span></div>
                </div>
              );
            })}
          </React.Fragment>
        );
      })}
      {shown && (
        <div className="team-inspect" style={{ left: shown.x + NODE_W + 12, top: shown.y }} role="dialog" aria-label={`${shown.name || shown.role}, read-only`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <div className="team-inspect-head"><strong>{shown.name || shown.role}</strong><button type="button" className="icon-button" aria-label="Close" onClick={() => setInspect(null)}><Icon name="close" size={13}/></button></div>
          <dl>
            <dt>Belongs to</dt><dd>{owner?.legacy ? 'Nobody (earlier shared tree)' : memberLabel(view, owner?.member)}</dd>
            <dt>Role</dt><dd>{shown.role || '—'}</dd>
            <dt>Availability</dt><dd>{readiness(shown)}</dd><dt>Capabilities</dt><dd>{shown.capabilities?.join(", ") || "No shared capability metadata."}</dd>
            {shown.effort && <><dt>Effort</dt><dd>{shown.effort}</dd></>}
            {Number.isFinite(shown.priority) && <><dt>Priority</dt><dd>{shown.priority}</dd></>}
          </dl>
          <p className="team-muted">{owner?.legacy ? 'A reference from before each person had their own tree. It belongs to nobody and cannot be changed.' : 'Read-only. Only its owner can change or run it; their Manager gives it work.'}</p>
        </div>
      )}
    </>
  );
}

// The team chat of a shared project: everyone in it reads it, and each one's Manager reads the latest
// messages too, so it can sort what people ask for (main/teams/team-now.ts).
function TeamChat({ chat, view, onSend, onSort }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const list = useRef(null);
  const messages = chat?.messages || [];
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [messages.length]);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true); setError(null);
    try { await onSend(body); setText(''); } catch (e) { setError(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } finally { setBusy(false); }
  };
  if (chat?.needsUpdate) return <p className="team-muted team-sync-problem" role="note">{chat.problem}</p>;
  return <div className="team-chat">
    <ol className="team-chat-list" ref={list} aria-label="Team chat">
      {messages.length === 0 && <li className="team-muted">No messages yet.</li>}
      {messages.map((m) => <li key={m.id} className={`team-chat-msg ${m.authorId === view.userId ? 'is-you' : ''} ${m.kind === 'summary' ? 'is-summary' : ''}`}>
        <div className="team-chat-head"><strong>{m.authorId === view.userId ? 'You' : `@${displayName(m.authorName)}`}</strong>{m.kind === 'summary' && <em>Manager summary</em>}<time>{ago(m.createdAt)}</time></div>
        <div className="team-chat-body">{m.body}</div>
      </li>)}
    </ol>
    {chat?.problem && <p className="team-muted" role="status">{chat.problem}</p>}
    {error && <div className="setup-error" role="alert"><span>{error}</span></div>}
    <form className="team-chat-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <textarea rows={2} maxLength={4000} aria-label="Message to the team" placeholder="Message the team…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}/>
      <div className="team-chat-actions">
        {onSort && messages.length > 0 && <button type="button" className="button" onClick={onSort}>Ask my Manager to sort this</button>}
        <button type="submit" className="button primary-button" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</button>
      </div>
    </form>
  </div>;
}

function SharedPlaybookStatus({ localProjectId }) {
  const [shared, setShared] = useState(null);
  useEffect(() => {
    const api = window.orqestra?.team;
    if (!localProjectId || !api?.projectOrchestration) return undefined;
    let active = true;
    const show = (value) => { if (active) setShared(value?.shared ?? null); };
    void api.projectOrchestration(localProjectId).then(show).catch(() => undefined);
    const stop = api.subscribeOrchestration?.(() => {
      void api.orchestrationSnapshot(localProjectId).then(show).catch(() => undefined);
    });
    return () => { active = false; stop?.(); };
  }, [localProjectId]);
  if (!shared) return null;
  const book = shared.resources.find(({ key, status }) => key === "vf7.playbook" && status === "active");
  return <p className="team-muted" role="status">{book ? "Shared playbook v" + book.version : "Shared playbook"} · {shared.status}</p>;
}

export function BridgePanel({ linked, view, onClose, Icon, onSend, onSort, onChecklist }) {
  const { team, project } = linked;
  const presence = view.presence?.[project.id];
  const nameOf = (userId) => displayName(team.members.find((m) => m.userId === userId)?.name);
  const notice = briefsNotice(view, project.id);
  const unsynced = unsyncedBriefs(view, project.id);
  return (
    <aside className="task-drawer team-bridge-panel" aria-label={`Team Bridge for ${team.name}`}>
      <div className="task-drawer-top"><div><span className="eyebrow">TEAM BRIDGE</span><h2>{team.name}</h2></div><button className="icon-button" title="Close Team Bridge" aria-label="Close Team Bridge" onClick={onClose}><Icon name="close"/></button></div>
      <div className="task-drawer-scroll team-bridge-body">
        {onChecklist && (() => {
          const pr = checklistProgress(view, project.id);
          return <section className="bridge-checklist">
            <h3>Checklist</h3>
            <p><strong>{pr.done} of {pr.total} done</strong>{view.checklist?.[project.id]?.needsUpdate ? <span className="team-muted"> · not on this server yet</span> : null}</p>
            <button type="button" className="button" onClick={onChecklist}>Open checklist</button>
          </section>;
        })()}
        <LiveTestSection projectId={project.id} nameOf={nameOf}/>
        <LiveWorkSection projectId={project.id} nameOf={nameOf} selfId={view.userId}/>
        {onSend && <section>
          <h3>Team chat</h3>
          <TeamChat chat={view.chat?.[project.id]} view={view} onSend={onSend} onSort={onSort}/>
        </section>}
        <section>
          <h3>Shared repository</h3>
          <p><strong>{project.name}</strong><br/><span className="team-muted">{project.repo ? `github.com/${repoName(project.repo)}` : "Shared project"}</span></p>
          {project.link?.branch && <p className="team-muted">Your checkout is on branch {project.link.branch}.</p>}
        </section>
        <section>
          <h3>Connected through</h3>
          <p className="team-muted">{bridgeBackend(view.server)}. Each person runs their own Manager and agents. This project shares coordination and approved resources.</p>
          <SharedPlaybookStatus key={project.id} localProjectId={project.link?.localProjectId}/>
        </section>
        <section>
          <h3>People</h3>
          {presence && presence.connection !== 'live' && <p className="team-muted" role="status">{presence.connection === 'unavailable' ? (presence.problem || 'Status unavailable.') : STATUS_TEXT[presence.connection]}</p>}
          <ul className="team-people">
            {team.members.map((m) => {
              const status = memberStatus(view, project.id, m.userId);
              return <li key={m.userId}><span className={`status-dot team-dot-${status}`}/><span>@{m.name}{m.userId === view.userId ? ' (you)' : ''}</span><small>{STATUS_TEXT[status]}</small></li>;
            })}
          </ul>
          
        </section>
        <section>
          <h3>Reserved files</h3>
          {project.reservations?.length
            ? <ul className="team-briefs">{project.reservations.map((r) => (
                <li key={r.id}>
                  <div className="team-brief-head"><strong>{r.task || 'Team run'}</strong><span className="team-brief-status">until {new Date(r.expiresAt).toLocaleTimeString()}</span></div>
                  <small>{r.name || nameOf(r.userId)}{r.userId === view.userId ? ' (you)' : ''}{r.branch ? ` · branch ${r.branch}` : ''}</small>
                  <small className="team-brief-paths" title={r.paths.join('\n')}>{r.paths.slice(0, 5).join(', ')}{r.paths.length > 5 ? ` and ${r.paths.length - 5} more` : ''}</small>
                </li>
              ))}</ul>
            : <p className="team-muted">No files reserved.</p>}
          
        </section>
        {/* Universal Workspace phase 5: shared tasks, who holds each one, and what blocks it. */}
        {project.sharedTasks?.tasks?.length > 0 && (
          <section>
            <h3>Shared tasks</h3>
            <ul className="team-briefs">{project.sharedTasks.tasks.map((t) => (
              <li key={t.key}>
                <div className="team-brief-head"><strong>{t.title || t.key}</strong><span className={`team-brief-status team-shared-${t.status}`}>{sharedTaskStatus(t)}</span></div>
                {t.blockedBy.length > 0 && <small className="team-muted">Waiting for {t.blockedBy.map((b) => `${b.title || b.key}${b.owner ? ` (${b.owner})` : b.status === 'open' ? ' (not claimed yet)' : ''}`).join(', ')}</small>}
                {t.paths.length > 0 && <small className="team-brief-paths" title={t.paths.join('\n')}>{t.paths.slice(0, 4).join(', ')}{t.paths.length > 4 ? ` and ${t.paths.length - 4} more` : ''}</small>}
              </li>
            ))}</ul>
            <p className="team-muted">A run claims its tasks before it starts. A task held by someone else, or waiting for an unfinished task, cannot start.</p>
          </section>
        )}
        {/* Live Sync phase 3: every Manager's planned, waiting and active tasks in this project. */}
        <section>
          <h3>Task register</h3>
          {project.registry?.length
            ? <ul className="team-briefs">{project.registry.map((r) => (
                <li key={r.id}>
                  <div className="team-brief-head"><strong>{r.title || 'Task'}</strong><span className={`team-brief-status team-registry-${r.status}`}>{REGISTRY_STATUS_TEXT[r.status] || r.status}</span></div>
                  <small>{r.name || nameOf(r.userId)}{r.userId === view.userId ? ' (you)' : ''} · updated {ago(r.updatedAt)}</small>
                  {r.paths.length > 0 && <small className="team-brief-paths" title={r.paths.join('\n')}>{r.paths.slice(0, 4).join(', ')}{r.paths.length > 4 ? ` and ${r.paths.length - 4} more` : ''}</small>}
                  {r.areas.length > 0 && <small className="team-muted">Areas: {r.areas.map((a) => a.replace(/^(folder|product):/, '')).join(', ')}</small>}
                </li>
              ))}</ul>
            : <p className="team-muted">No planned or active tasks right now.</p>}
          <p className="team-muted">Each Manager's plan is checked against this list before it is assigned: a reserved file makes the plan wait, a shared file or area is shown so you can split the work.</p>
        </section>
        <section>
          <h3>Active work</h3>
          {notice && <p className="team-muted team-stale" role="status">{notice}</p>}
          {unsynced.length > 0 && (
            <div className="team-sync-problem" role="alert">
              {unsynced.map((b) => <p key={b.runId}><strong>Your brief “{b.title}” ({BRIEF_STATUS_TEXT[b.status] || b.status}) {b.sync === 'failed' ? 'has not synced' : 'is being sent'}.</strong> {b.sync === 'failed' ? `It is sent again automatically when the connection works.${b.error ? ` (${b.error})` : ''}` : ''}{b.outcome && ['completed', 'stopped', 'failed'].includes(b.status) ? ` Outcome: ${b.outcome}` : ''}</p>)}
            </div>
          )}
          {project.briefs?.length
            ? <ul className="team-briefs">{project.briefs.map((b) => (
                <li key={b.id}>
                  <div className="team-brief-head"><strong>{b.title}</strong><span className={`team-brief-status team-brief-${b.status}`}>{BRIEF_STATUS_TEXT[b.status] || b.status}</span></div>
                  <small>{b.authorName || nameOf(b.authorId)}{b.authorId === view.userId ? ' (you)' : ''}{b.branch ? ` · branch ${b.branch}` : ''} · updated {ago(b.updatedAt)}</small>
                  {b.paths?.length > 0 && <small className="team-brief-paths" title={b.paths.join('\n')}>{b.paths.slice(0, 4).join(', ')}{b.paths.length > 4 ? ` and ${b.paths.length - 4} more` : ''}</small>}
                </li>
              ))}</ul>
            : <p className="team-muted">Nobody is working right now.</p>}
        </section>
      </div>
    </aside>
  );
}

// An informational Teams message in the Manager chat (catch-up or teammate status). It is not sent
// to the model as conversation and has no actions: it never starts any work.
export function TeamInfoMessage({ m }) {
  // Routine team composition is already visible in the workspace and the plan.
  // Keep the original event in saved history, but do not insert an extra message for it.
  if (m.infoType === 'team') return null;
  return (
    <details className="team-info-message chat-team-note">
      <summary>{m.infoType === 'catch-up' ? 'Team catch-up' : 'Team status'}</summary>
      <div className="team-info-body">{m.text}</div>
    </details>
  );
}

// "What is [name] working on?" for each teammate, above the message box of a linked project.
// Shown whether the teammate is online or not.
export function TeamAskBar({ linked, view, busy, onAsk }) {
  const teammates = linked.team.members.filter((m) => m.userId !== view.userId);
  if (!teammates.length) return null;
  return (
    <div className="team-ask-bar" aria-label="Ask about teammates">
      {teammates.map((m) => (
        <button key={m.userId} type="button" className="team-ask-chip" disabled={busy} onClick={() => onAsk(m)}>
          <span className={`status-dot team-dot-${memberStatus(view, linked.project.id, m.userId)}`}/>What is {displayName(m.name)} working on?
        </button>
      ))}
    </div>
  );
}
