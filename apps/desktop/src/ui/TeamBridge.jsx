// The Team Bridge in the tree (Teams phase 2): Your Manager ↔ Team Bridge ↔ everyone in the shared project
// (you first), each with the team runs they have going right now, for a project linked to a shared team project. These nodes are drawn next to the tree,
// never saved into it: a teammate's Manager is read-only here and cannot be edited or run from
// this computer. Solo projects do not show any of this.
import React, { useEffect, useRef, useState } from 'react';
import { Pic } from './Avatars.jsx';
import { BRIEF_STATUS_TEXT, NODE_H, NODE_W, STATUS_TEXT, ago, bridgeLayout, briefsNotice, unsyncedBriefs, bridgeSummary, displayName, memberStatus, personBoxes, repoName, bridgeBackend, checklistProgress } from './teams-ui.mjs';

// The boxes the tree's "fit" should include, in tree coordinates.
export function overlayBoxes(graph, linked, view) {
  if (!linked) return [];
  const manager = graph.nodes.find((n) => n.role === 'Manager');
  const people = personBoxes(view, linked);
  const layout = bridgeLayout(manager, people.length, linked.saved || {}, people.map((p) => p.userId));
  return layout ? [layout.bridge, ...layout.teammates] : [];
}

function edgePath(ax, ay, bx, by) {
  const mid = (ax + bx) / 2;
  return `M ${ax} ${ay} C ${mid} ${ay}, ${mid} ${by}, ${bx} ${by}`;
}
// From the top of the lower box to the bottom of the box above it.
function upPath(ax, ay, bx, by) {
  const mid = (ay + by) / 2;
  return `M ${ax} ${ay} C ${ax} ${mid}, ${bx} ${mid}, ${bx} ${by}`;
}
// A line between two boxes: sideways when the second is beside the first, upwards when it sits above.
function link(a, b) {
  return b.y + NODE_H <= a.y ? upPath(a.x + NODE_W / 2, a.y, b.x + NODE_W / 2, b.y + NODE_H) : edgePath(a.x + NODE_W, a.y + NODE_H / 2, b.x, b.y + NODE_H / 2);
}

export function TeamOverlay({ graph, linked, view, onOpen, onPerson, managerAt, team, Icon, unread = 0 }) {
  if (!linked) return null;
  const original = graph.nodes.find((n) => n.role === 'Manager');
  if (!original) return null;
  const manager = managerAt ? managerAt(original) : original;
  // Everyone in the project, you included, hangs on the bridge with the work they run now.
  const people = personBoxes(view, linked);
  const raw = bridgeLayout(manager, people.length, linked.saved || {}, people.map((p) => p.userId));
  // A box being dragged follows the pointer.
  const place = (key, pos) => (team ? team.at(key, pos) : pos);
  const layout = { bridge: place('bridge', raw.bridge), teammates: raw.teammates.map((t, i) => place(people[i].userId, t)) };
  const { bridge } = layout;
  const midY = (n) => n.y + NODE_H / 2;
  // A click opens the Team Bridge; dragging a box moves it (the position is kept for this project).
  const open = (e) => { e.stopPropagation(); if (team?.wasDragged()) return; onOpen(); };
  // A person's box opens that person's loggbok; the bridge box opens the Team Bridge.
  const openPerson = (p) => (e) => { e.stopPropagation(); if (team?.wasDragged()) return; if (onPerson) onPerson(p); else onOpen(); };
  const grab = (key, pos) => (team ? { onPointerDown: (e) => { e.stopPropagation(); team.down(e, key, pos); }, onPointerMove: team.move, onPointerUp: (e) => { e.stopPropagation(); team.up(); } } : { onPointerDown: (e) => e.stopPropagation() });
  return (
    <>
      <svg className="edges team-edges" width="5000" height="4000" aria-hidden="true">
        <path className="edge-line team-edge" d={link(manager, bridge)}/>
        {layout.teammates.map((t, i) => <path key={i} className="edge-line team-edge" d={link(bridge, t)}/>)}
      </svg>
      <div className="agent-node team-node team-bridge-node" style={{ left: bridge.x, top: bridge.y }} role="button" tabIndex={0} aria-label={`Team Bridge for ${linked.team.name}. Open project context.`}
        {...grab('bridge', bridge)} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') open(e); }}>
        <div className="node-heading"><span className="node-avatar team-bridge-avatar"><Icon name="link" size={19}/></span><div><span className="node-role">Team Bridge</span><strong>{linked.team.name}</strong></div></div>
        <div className="node-model">{linked.project.repo ? `github.com/${repoName(linked.project.repo)}` : 'Shared project'}{linked.project.briefs?.length ? ` · ${linked.project.briefs.length} active` : ''}</div>
        {unread > 0 && <div className="team-unread" aria-label={`${unread} new team ${unread === 1 ? 'message' : 'messages'}`}>{unread} new {unread === 1 ? 'message' : 'messages'}</div>}
        <div className="node-bottom"><span><span className={`status-dot team-dot-${view.presence?.[linked.project.id]?.connection || 'connecting'}`}/>{bridgeSummary(view, linked.team, linked.project)}</span><span className="node-bottom-actions"><span>Open</span></span></div>
      </div>
      {people.map((p, i) => {
        const at = layout.teammates[i];
        return (
          <div key={p.userId} className={`agent-node team-node team-person-node ${p.you ? 'is-you' : 'team-remote-node'}`} style={{ left: at.x, top: at.y }} role="button" tabIndex={0}
            aria-label={`${p.you ? 'You' : p.name}, ${STATUS_TEXT[p.status] || p.status}. ${p.work.length ? `Working on ${p.work.map((w) => w.title).join(', ')}` : 'No active work'}. Open the loggbok.`}
            {...grab(p.userId, at)} onClick={openPerson(p)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openPerson(p)(e); }}>
            <div className="node-heading"><Pic userId={p.userId} text={p.name.slice(0, 1).toUpperCase()} className="node-avatar team-person-avatar"/><div><span className="node-role">{p.you ? 'You' : 'Teammate'}{p.owner ? ' · owner' : ''}</span><strong>@{p.name}</strong></div></div>
            <ul className="team-person-work">
              {p.work.length === 0 && <li className="team-person-idle">No team run right now</li>}
              {p.work.map((w) => <li key={w.id} className={`team-work-${w.status}`} title={w.title}><span className="team-work-dot"/><span className="team-work-title">{w.title}</span>{w.unsynced && <em>not synced</em>}</li>)}
              {p.more > 0 && <li className="team-person-more">and {p.more} more</li>}
            </ul>
            <div className="node-bottom"><span><span className={`status-dot team-dot-${p.status}`}/>{STATUS_TEXT[p.status] || p.status}</span><span className="node-bottom-actions"><span>Loggbok ›</span></span></div>
          </div>
        );
      })}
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
      {messages.length === 0 && <li className="team-muted">No messages yet. Write what you want done; your teammates and their Managers see it.</li>}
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
          <p className="team-muted">{bridgeBackend(view.server)}. Each person runs their own Manager and agents; only presence, run briefs and the team chat are shared here.</p>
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
          <p className="team-muted">Online means their 0rqestra is open, signed in and they have used their computer in the last 10 minutes. Going offline never changes their work.</p>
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
            : <p className="team-muted">No files are reserved right now.</p>}
          <p className="team-muted">A team run reserves the files it will write before it starts; a run that overlaps them waits. This covers writes made through 0rqestra's team runs only: edits you make by hand or with other tools are not coordinated.</p>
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
            : <p className="team-muted">Nobody is running approved work in this project right now. When a teammate starts a team run, its brief shows here.</p>}
        </section>
      </div>
    </aside>
  );
}

// An informational Teams message in the Manager chat (catch-up or teammate status). It is not sent
// to the model as conversation and has no actions: it never starts any work.
export function TeamInfoMessage({ m, Icon }) {
  return (
    <div className="message message-manager team-info-message" role="note">
      <div className="message-author"><span className="mini-avatar green"><Icon name="tree" size={14}/></span>Manager<span>{m.infoType === 'catch-up' ? 'Team catch-up' : 'Team status'}</span></div>
      <div className="message-body team-info-body">{m.text}</div>
    </div>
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
