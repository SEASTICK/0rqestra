// Live Sync phase 2 in the Team Bridge: what teammates' agents work on now, and the project's activity
// feed, from the Live Event Server (main/teams/live-work.ts). Teammates' agents are read-only status
// lines. When this computer is not connected, the panel says the information may be out of date.
// Shown only when a Live Event Server is configured; otherwise nothing changes. No AI calls.
import React, { useEffect, useState } from 'react';
import { activityText, agentFor, agentStatusText, freshnessText, timeText } from './live-work-ui.mjs';

const work = {};
let connection = 'off';
const listeners = new Set();
let subscribed = false;
const notify = () => listeners.forEach((fn) => fn());
function subscribe() {
  if (subscribed || !window.orqestra?.teams?.onLive) return;
  subscribed = true;
  window.orqestra.teams.onLive((m) => {
    if (m?.type === 'work' && m.projectId) work[m.projectId] = m.work;
    else if (m?.type === 'state' && m.state) connection = m.state.connection;
    else return;
    notify();
  });
  window.orqestra.teams.liveState?.().then((s) => { if (s) { connection = s.connection; notify(); } });
}

function useLiveWork(projectId) {
  const [, setTick] = useState(0);
  useEffect(() => {
    subscribe();
    const fn = () => setTick((t) => t + 1);
    listeners.add(fn);
    if (projectId && !work[projectId]) window.orqestra?.teams?.liveWork?.(projectId).then((w) => { if (w) { work[projectId] = w; notify(); } });
    return () => listeners.delete(fn);
  }, [projectId]);
  return { work: work[projectId] || null, connection };
}

// On a teammate's agent in the tree: its current task and status, or "Read-only" when nothing is known.
export function LiveAgentBadge({ projectId, userId, agentId }) {
  const { work: w, connection: c } = useLiveWork(projectId);
  const a = c !== 'off' ? agentFor(w, userId, agentId) : null;
  if (!a) return <span>Read-only</span>;
  const stale = c !== 'live' || w?.stale;
  return <span className={`live-agent-badge live-status-${a.status} ${stale ? 'is-stale' : ''}`} title={`${a.title}${a.summary ? ` — ${a.summary}` : ''}${stale ? ' (may be out of date)' : ''}`}>
    {agentStatusText(a.status)} · {a.title}{stale ? ' · may be out of date' : ''}
  </span>;
}

export function LiveWorkSection({ projectId, nameOf, selfId }) {
  const { work: w, connection: c } = useLiveWork(projectId);
  if (c === 'off') return null;
  const who = (userId) => (userId === selfId ? 'You' : `@${(nameOf && nameOf(userId)) || 'teammate'}`);
  const agents = w?.agents || [];
  const feed = [...(w?.activity || [])].reverse().slice(0, 30);
  const stale = c !== 'live' || w?.stale;
  return (
    <section className="live-work" aria-label="Teammates' agents and activity">
      <h3>Teammates' agents</h3>
      <p className={`team-muted ${stale ? 'live-work-stale' : ''}`} role="status" data-live-stale={stale ? 'true' : 'false'}>{freshnessText(w, c)}</p>
      {agents.length === 0
        ? <p className="team-muted">No teammate's agent is working in this project right now.</p>
        : <ul className="team-briefs live-work-agents">
          {agents.map((a) => <li key={`${a.userId}:${a.agentId}`} data-agent-status={a.status}>
            <strong>{a.agentName}</strong> <small>{a.role} · {who(a.userId)}</small>
            <div>{agentStatusText(a.status)}: {a.title}</div>
            {a.summary && <div className="team-muted">{a.summary}</div>}
          </li>)}
        </ul>}
      <h3>Activity</h3>
      {feed.length === 0
        ? <p className="team-muted">Nothing has happened in this project since you opened 0rqestra.</p>
        : <ol className="team-briefs live-work-feed" aria-label="Project activity">
          {feed.map((item) => <li key={item.id} data-activity={item.action}>
            <time>{timeText(item.sentAt)}</time> {activityText(item, who(item.userId))}
          </li>)}
        </ol>}
    </section>
  );
}
