import React, { useEffect, useState } from 'react';
import { askConfirm } from './Confirm.jsx';

// Project → Computer access → GitHub: what the team may do in the linked repository after a finished run
// (main/github/broker.ts). Level 1 is the default. Level 2 applies only to the repository named in the confirmation.
// Nothing is ever merged; the person reviews and merges every pull request.
const errorText = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
export const AUTONOMY_LEVELS = [
  { level: 0, name: 'Off', text: 'The team never writes to GitHub.' },
  { level: 1, name: 'Ask first', text: 'Each finished run is committed on its own branch. You are asked before it is pushed and a pull request opens.' },
  { level: 2, name: 'Open pull requests', text: 'Each finished run is pushed on its own branch with a pull request, without asking. You still review and merge.' },
];

export function GithubAutonomy({ projectId, notify }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.access?.github : null;
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!api?.autonomy) return undefined;
    let live = true;
    api.autonomy(projectId).then((s) => { if (live) setState(s); }).catch((e) => notify?.(errorText(e)));
    return () => { live = false; };
  }, [projectId]);
  if (!api?.autonomy || !state) return null;
  const choose = async (level) => {
    if (level === state.effective) return;
    let approved = false;
    if (level === 2) {
      if (!state.repo) { notify?.('Link a GitHub repository to the project first.'); return; }
      approved = await askConfirm(`Let the team push and open pull requests in ${state.repo} without asking?\n\nOnly ${state.repo} is approved. Every run gets its own branch, workflows and secrets are never committed, and nothing is merged: you review and merge each pull request yourself.`, { confirm: `Approve ${state.repo}` });
      if (!approved) return;
    }
    setBusy(true);
    try { await api.setAutonomy(projectId, level, approved); setState(await api.autonomy(projectId)); } catch (e) { notify?.(errorText(e)); } finally { setBusy(false); }
  };
  return <section className="access-section">
    <h3>GitHub</h3>
    <p className="agent-muted">{state.repo ? `Linked to ${state.repo}.` : 'No GitHub repository is linked. Link one under Workspace to let the team publish its work there.'}</p>
    <div className="autonomy-levels" role="radiogroup" aria-label="What the team may do on GitHub">
      {AUTONOMY_LEVELS.map((l) => <label key={l.level} className={l.level === state.effective ? 'is-on' : ''}>
        <input type="radio" name={`autonomy-${projectId}`} checked={l.level === state.effective} disabled={busy || (l.level === 2 && !state.repo)} onChange={() => void choose(l.level)}/>
        <span><strong>{l.name}</strong><small>{l.text}</small></span>
      </label>)}
    </div>
  </section>;
}
