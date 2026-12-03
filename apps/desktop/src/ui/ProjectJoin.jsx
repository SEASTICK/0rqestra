import React, { useState } from 'react';
import { incomingInvites, joinActions, joinLine, joinTitle, visibleJoins } from './join-ui.mjs';

// The project invitation card: Accept & Join Project or Decline, and while a join runs, where it
// stands (or which sign-in it waits for). Joining never asks for a folder, repository, branch or
// server; the window opens the project by itself once it is ready (App.jsx).

const errorText = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function ProjectJoin({ view, onView, onSignIn, notify, Icon }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.teams : null;
  const [busy, setBusy] = useState(null);
  const invites = incomingInvites(view);
  const joins = visibleJoins(view);
  if (!api?.joinProject || (!invites.length && !joins.length)) return null;
  const run = async (key, fn) => {
    setBusy(key);
    try { const r = await fn(); const v = r?.view ?? r; if (v?.status) onView(v); } catch (e) { notify?.(errorText(e)); } finally { setBusy(null); }
  };
  const act = (join, action) => {
    if (action === 'sign_in') return onSignIn?.();
    if (action === 'github') return run(join.inviteId, async () => { await window.orqestra?.access?.github?.openTerminal('signIn'); return null; });
    if (action === 'retry') return run(join.inviteId, () => api.retryJoin(join.inviteId));
    if (action === 'dismiss') return run(join.inviteId, () => api.finishJoin(join.inviteId));
    return undefined;
  };
  const label = { sign_in: 'Sign in', github: 'Sign in to GitHub', retry: 'Retry', dismiss: 'Dismiss' };
  return (
    <div className="project-join" role="region" aria-label="Project invitations">
      {invites.map((i) => (
        <div key={i.id} className="project-join-card">
          <div className="project-join-text">
            <strong>{i.projectName}</strong>
            <small>{i.displayName || `@${i.username}`} invited you to this project.</small>
          </div>
          <div className="project-join-actions">
            <button type="button" className="button primary-button" disabled={busy !== null} onClick={() => run(i.id, () => api.joinProject(i.id))}>Accept &amp; Join Project</button>
            <button type="button" className="button" disabled={busy !== null} onClick={() => run(i.id, () => api.respondProjectInvite(i.id, false))}>Decline</button>
          </div>
        </div>
      ))}
      {joins.map((j) => {
        const checkout = j.sharedProjectId ? view?.checkouts?.[j.sharedProjectId] : null;
        const actions = joinActions(j);
        return (
          <div key={j.inviteId} className={`project-join-card is-${j.state}`} aria-live="polite">
            <div className="project-join-text">
              <strong>{j.state === 'working' && Icon ? <span className="project-join-spin" aria-hidden="true"/> : null}{joinTitle(j)}</strong>
              <small>{joinLine(j, checkout)}</small>
            </div>
            {actions.length > 0 && <div className="project-join-actions">
              {actions.map((a, n) => <button key={a} type="button" className={`button${n === 0 && a !== 'dismiss' ? ' primary-button' : ''}`} disabled={busy !== null} onClick={() => act(j, a)}>{label[a]}</button>)}
            </div>}
          </div>
        );
      })}
    </div>
  );
}
