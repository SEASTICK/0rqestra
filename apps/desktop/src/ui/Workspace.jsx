import React, { useEffect, useState } from 'react';
import { askConfirm } from './Confirm.jsx';
import { FolderMenu } from './FolderMenu.jsx';
import { directSummary, kindLabel, locationDetail, networkFormProblem, networkProtocol, remoteFormProblem, RETENTION_CHOICES, splitAddress, usageLine, usageWarning } from './workspace-ui.mjs';

// Project → Computer access → Workspace: the places this project's files can be (its folder in
// 0rqestra, folders on this computer, GitHub checkouts, a server or a network share) and which one is
// primary, so the Manager and Work directly work there. Computer access still decides what agents may
// read and change; a primary folder without permission falls back and says why.

const errorText = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function MountPicker({ mount, setMount, busy }) {
  return (
    <div className="workspace-mount">
      <FolderMenu className="button" disabled={busy} menuLabel="Where it is mounted on this computer" onPick={(choice) => setMount(choice)}>{mount ? 'Change mounted folder…' : 'Mounted on this computer…'}</FolderMenu>
      {mount ? <span className="setup-path" title={mount.path}>{mount.path} <button type="button" className="provider-text-link" onClick={() => setMount(null)}>Clear</button></span> : <small className="agent-muted">Optional. Agents can use it only when it is mounted here and granted above.</small>}
    </div>
  );
}

function RemoteForm({ busy, onAdd }) {
  const [form, setForm] = useState({ address: '', port: '', path: '', label: '' });
  const [mount, setMount] = useState(null);
  const [primary, setPrimary] = useState(false);
  const problem = remoteFormProblem(form);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <form className="workspace-form" onSubmit={(e) => {
      e.preventDefault();
      if (problem) return;
      const { user, host } = splitAddress(form.address);
      void onAdd({ kind: 'remote', host, user, port: form.port.trim(), path: form.path.trim(), label: form.label.trim(), mountChoiceId: mount?.id || '', primary }).then((ok) => { if (ok) { setForm({ address: '', port: '', path: '', label: '' }); setMount(null); setPrimary(false); } });
    }}>
      <div className="access-command-fields">
        <label>Server<input value={form.address} onChange={set('address')} placeholder="ana@dev.example.com" maxLength={320} required/></label>
        <label>Port<input value={form.port} onChange={set('port')} placeholder="22" inputMode="numeric" maxLength={5}/></label>
        <label>Folder on the server<input value={form.path} onChange={set('path')} placeholder="/srv/app" maxLength={1024} required/></label>
        <label>Name<input value={form.label} onChange={set('label')} placeholder="Dev server" maxLength={80}/></label>
      </div>
      <MountPicker mount={mount} setMount={setMount} busy={busy}/>
      <label className="workspace-check"><input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)}/> Make it the primary location</label>
      {form.address && problem && <p className="agent-muted">{problem}</p>}
      <button type="submit" className="button primary-button" disabled={busy || Boolean(problem)}>Add server folder</button>
      <p className="agent-muted">0rqestra stores only the address and folder, never a password or key. Agents do not run on the server itself yet.</p>
    </form>
  );
}

function NetworkForm({ busy, onAdd }) {
  const [uri, setUri] = useState('');
  const [label, setLabel] = useState('');
  const [mount, setMount] = useState(null);
  const [primary, setPrimary] = useState(false);
  const problem = networkFormProblem({ uri });
  return (
    <form className="workspace-form" onSubmit={(e) => {
      e.preventDefault();
      if (problem) return;
      void onAdd({ kind: 'network', protocol: networkProtocol(uri), uri: uri.trim(), label: label.trim(), mountChoiceId: mount?.id || '', primary }).then((ok) => { if (ok) { setUri(''); setLabel(''); setMount(null); setPrimary(false); } });
    }}>
      <div className="access-command-fields">
        <label>Share<input value={uri} onChange={(e) => setUri(e.target.value)} placeholder="smb://nas/team/app" maxLength={1024} required/></label>
        <label>Name<input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Team share" maxLength={80}/></label>
      </div>
      <MountPicker mount={mount} setMount={setMount} busy={busy}/>
      <label className="workspace-check"><input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)}/> Make it the primary location</label>
      {uri && problem && <p className="agent-muted">{problem}</p>}
      <button type="submit" className="button primary-button" disabled={busy || Boolean(problem)}>Add network folder</button>
    </form>
  );
}

export function WorkspaceLocations({ projectId, notify }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.workspace : null;
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!api) return undefined;
    let live = true;
    const load = () => api.view(projectId).then((v) => { if (live) setView(v); }).catch((e) => notify?.(errorText(e)));
    void load();
    // Granting, revoking or allowing changes in a folder changes where the project works.
    const off = window.orqestra?.access?.subscribe?.((event) => { if (event?.projectId === projectId && event.kind === 'folders') void load(); });
    return () => { live = false; off?.(); };
  }, [projectId]);
  if (!api) return null;
  const run = async (fn) => {
    setBusy(true);
    try { const v = await fn(api); if (v?.locations) setView(v); return Boolean(v); } catch (e) { notify?.(errorText(e)); return false; } finally { setBusy(false); }
  };
  if (!view) return <p className="agent-muted">Loading…</p>;
  return (
    <div className="workspace-locations">
      <p className={`workspace-direct${view.direct.fallbackReason ? ' is-fallback' : ''}`}>{directSummary(view)}</p>
      <ul className="cap-list">
        {view.locations.map((l) => <li key={l.id} className={l.available ? '' : 'is-off'}>
          <span>
            <strong>{l.label}{l.primary && <span className="workspace-badge">Primary</span>}</strong>
            <small>{kindLabel(l.kind)} · <span className="setup-path" title={l.path || ''}>{locationDetail(l)}</span></small>
          </span>
          <span className="access-folder-actions">
            {!l.primary && <button type="button" className="provider-text-link" disabled={busy || l.kind === 'cloud'} onClick={() => run((a) => a.setPrimary(projectId, l.id))}>Make primary</button>}
            {l.kind !== 'app' && <button type="button" className="provider-text-link" disabled={busy} onClick={async () => { if (await askConfirm(`Remove ${l.label} from this project's workspace?\n\nIts files stay where they are, and Computer access is unchanged.`, { confirm: 'Remove', danger: true })) void run((a) => a.removeLocation(projectId, l.id)); }}>Remove</button>}
          </span>
        </li>)}
      </ul>
      <details className="cap-project"><summary>Add a server folder (SSH)</summary><RemoteForm busy={busy} onAdd={(input) => run((a) => a.addLocation(projectId, input))}/></details>
      <details className="cap-project"><summary>Add a network folder</summary><NetworkForm busy={busy} onAdd={(input) => run((a) => a.addLocation(projectId, input))}/></details>
      <p className="agent-muted">Folders on this computer and GitHub checkouts are added with Add folder above. 0rqestra Cloud comes later.</p>
    </div>
  );
}

// A shared project's remote or managed workspace (Universal Workspace phase 3): where its files live
// without GitHub, Get latest / Upload my changes, and for the owner: setting it up and each member's
// access. Members never enter an address: the project's workspace comes with the project.
export function SharedWorkspace({ project, notify }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.teams : null;
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  const [managed, setManaged] = useState(false);
  const [own, setOwn] = useState('');
  const [report, setReport] = useState(null);
  const [retention, setRetention] = useState(30);
  useEffect(() => {
    if (!api?.setupWorkspace) return undefined;
    let live = true;
    api.status(false).then((v) => { if (live) setView(v); }).catch(() => {});
    api.workspaceConfig?.().then((c) => { if (live) setManaged(Boolean(c?.managed)); }).catch(() => {});
    const off = api.subscribe?.((m) => { if (live && m?.view?.status) setView(m.view); });
    return () => { live = false; off?.(); };
  }, [project.id]);
  if (!api?.setupWorkspace || view?.status !== 'signed_in') return null;
  let team = null;
  let sp = null;
  for (const t of view.teams || []) for (const p of t.projects || []) if (p.id === project.sharedProjectId || p.link?.localProjectId === project.id) { team = t; sp = p; }
  if (!sp) return null;
  const ws = sp.workspace;
  const run = async (fn) => {
    setBusy(true);
    try { const r = await fn(); if (r?.view?.status) setView(r.view); else if (r?.status) setView(r); if (r?.report) setReport(r.report); return r; } catch (e) { notify?.(errorText(e)); return null; } finally { setBusy(false); }
  };
  const summary = (r) => r ? [r.downloaded.length && `${r.downloaded.length} fetched`, r.uploaded.length && `${r.uploaded.length} uploaded`, r.removed.length && `${r.removed.length} removed`, r.conflicts.length && `${r.conflicts.length} need your attention`].filter(Boolean).join(', ') || 'Everything is up to date.' : null;
  if (!ws) {
    if (!team.isOwner) return null;
    return (
      <div className="workspace-shared">
        <p className="agent-muted">Keep this project's files on a server so everyone in it works on the same files, with or without GitHub. Members get access with their own account; you can end anyone's access.</p>
        <div className="workspace-mount">
          {managed && <button type="button" className="button primary-button" disabled={busy} onClick={() => run(() => api.setupWorkspace({ sharedProjectId: sp.id, kind: 'managed', retentionDays: retention, localProjectId: project.id }))}>Keep files in 0rqestra Cloud</button>}
          {managed && <label className="workspace-check">Keep old versions <select value={retention} onChange={(e) => setRetention(Number(e.target.value))}>{RETENTION_CHOICES.map((d) => <option key={d} value={d}>{d} days</option>)}</select></label>}
          <input className="workspace-url" value={own} onChange={(e) => setOwn(e.target.value)} placeholder="https://your-workspace-server" aria-label="Your own workspace server"/>
          <button type="button" className="button" disabled={busy || !/^https:\/\//.test(own.trim())} onClick={() => run(() => api.setupWorkspace({ sharedProjectId: sp.id, kind: 'remote', endpoint: own.trim(), localProjectId: project.id }))}>Use my own server</button>
        </div>
      </div>
    );
  }
  const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;
  const warning = usageWarning(ws.usage);
  return (
    <div className="workspace-shared">
      <p className={`workspace-direct${ws.status === 'ready' ? '' : ' is-fallback'}`}>
        Files live in {ws.kind === 'managed' ? '0rqestra Cloud' : <span className="setup-path">{ws.endpoint}</span>} · {ws.status === 'ready' ? `up to ${mb(ws.quotaBytes)}` : ws.status === 'failed' ? `setup failed: ${ws.lastError || 'unknown reason'}` : ws.status}
      </p>
      {ws.usage && <p className="agent-muted">{usageLine(ws.usage)}</p>}
      {warning && <p className={`workspace-warning is-${warning.level}`} role="status">{warning.text}</p>}
      <div className="workspace-mount">
        <button type="button" className="button" disabled={busy || ws.status !== 'ready'} onClick={() => run(() => api.pullWorkspace(sp.id))}>Get latest</button>
        <button type="button" className="button primary-button" disabled={busy || ws.status !== 'ready'} onClick={() => run(() => api.pushWorkspace(sp.id))}>Upload my changes</button>
        {team.isOwner && ws.status !== 'ready' && <button type="button" className="button" disabled={busy} onClick={() => run(() => api.setupWorkspace({ sharedProjectId: sp.id, kind: ws.kind, endpoint: ws.endpoint, localProjectId: project.id }))}>Set up again</button>}
      </div>
      {report?.full && <p className="workspace-warning is-full" role="alert">{report.full}</p>}
      {report && <p className="agent-muted">{summary(report)}{report.conflicts.length ? ` ${report.conflicts.slice(0, 3).map((c) => `${c.path}: ${c.reason}`).join(' ')}` : ''}</p>}
      {team.isOwner && <ul className="cap-list">
        {team.members.filter((m) => !m.isYou).map((m) => {
          const revoked = ws.revoked.includes(m.userId);
          return <li key={m.userId} className={revoked ? 'is-off' : ''}><span><strong>{m.name}</strong><small>{revoked ? 'No workspace access' : `Workspace access (${m.role === 'viewer' ? 'read only' : 'read and change'})`}</small></span>
            <span className="access-folder-actions"><button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.setWorkspaceAccess(sp.id, m.userId, revoked))}>{revoked ? 'Give back access' : 'End access'}</button></span></li>;
        })}
      </ul>}
    </div>
  );
}
