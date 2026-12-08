import React, { useState } from 'react';
import { validRepoName } from './github-intent.mjs';

// The person's yes to a new private GitHub repository for the project (github-intent.mjs). Created on the signed-in
// account only on the click, then cloned and linked: the team's finished runs are published there through the broker.
const errorText = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function GithubRepoCard({ m, projectId, onChange, onOpenLink }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.access?.github : null;
  const [name, setName] = useState(m.name || '');
  const create = async () => {
    if (!validRepoName(name)) { onChange({ status: 'ask', name, error: 'Use letters, digits, - _ and . (at most 100).' }); return; }
    onChange({ status: 'creating', name, error: null });
    try {
      const r = await api.createRepo(projectId, name, m.description || '');
      onChange({ status: 'created', name, repo: r.repo, url: r.url, error: null });
    } catch (e) {
      onChange({ status: 'ask', name, error: errorText(e) });
    }
  };
  if (m.status === 'dismissed') return <div className="message-auto">No GitHub repository was created.</div>;
  if (m.status === 'created') return <div className="github-repo-card is-done" role="status">
    <span>Created the private repository <strong>{m.repo}</strong> and linked it to the project. The team’s finished work goes there on its own branch with a pull request.</span>
    {m.url && onOpenLink && <button type="button" className="run-line-link" onClick={() => onOpenLink(m.url)}>Open on GitHub</button>}
  </div>;
  if (!api?.createRepo) return <div className="message-auto">Creating a GitHub repository needs the desktop app.</div>;
  const busy = m.status === 'creating';
  return <div className="github-repo-card" role="group" aria-label="New GitHub repository">
    <strong>Create a private GitHub repository for this project?</strong>
    <small>It is created on the GitHub account you signed in to with GitHub CLI. Only you can see it. The team never merges anything.</small>
    <label className="github-repo-name"><span>Name</span><input value={name} disabled={busy} maxLength={100} onChange={(e) => setName(e.target.value.replace(/\s+/g, '-'))} aria-label="Repository name"/></label>
    {m.error && <p className="github-repo-error" role="alert">{m.error}</p>}
    <div className="setup-actions">
      <button type="button" className="button primary-button" disabled={busy || !validRepoName(name)} onClick={create}>{busy ? 'Creating…' : 'Create private repository'}</button>
      <button type="button" className="button" disabled={busy} onClick={() => onChange({ status: 'dismissed' })}>Not now</button>
    </div>
  </div>;
}
