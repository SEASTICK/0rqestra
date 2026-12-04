import React, { useEffect, useState } from 'react';
import { askConfirm } from './Confirm.jsx';
import { FolderMenu } from './FolderMenu.jsx';
import { conflictText, directSummary, kindLabel, locationDetail, networkFormProblem, networkProtocol, remoteFormProblem, RETENTION_CHOICES, splitAddress, syncLine, usageLine, usageWarning, workLine } from './workspace-ui.mjs';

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

// Phase 6, New project → Network storage: the share and its folder on this computer, made the project's
// primary location (agents get changes there once it is granted in Computer access).
export function NetworkSetup({ projectId, Icon, notify, onClose }) {
  const [busy, setBusy] = useState(false);
  const add = async (input) => {
    setBusy(true);
    try {
      await window.orqestra.workspace.addLocation(projectId, { ...input, primary: true });
      notify?.('The network share is the project\u2019s primary location. Grant its folder in Computer access so agents can change files there.');
      onClose();
      return true;
    } catch (error) {
      notify?.(String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="folder" size={21}/></span><button className="icon-button" type="button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Network storage</h2>
      <p className="dialog-description">Name the share and pick where it is mounted on this computer (a mapped drive or \\server\share on Windows, /Volumes/share on macOS). 0rqestra never stores a password.</p>
      <NetworkForm busy={busy} onAdd={add}/>
    </div>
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

// A shared project's remote or managed workspace (Universal Workspace phases 3 and 4): where its files
// live without GitHub, whether this computer's copy is in sync (automatic; Sync now on request), files
// changed on both sides with a choice of which version stays, the team's recent work, and for the owner:
// setting it up and each member's access. Members never enter an address: the workspace comes with the
// project.
// Phase 6: the workspace's shared history (a file's versions, or the whole workspace at a version) and
// this computer's backups of it. Every restore is written here first and then sent like any change, so a
// teammate's newer work is never overwritten: it becomes a conflict to decide.
function WorkspaceHistory({ api, sp, nameOf, readOnly, busy, run, notify }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState('');
  const [history, setHistory] = useState(null);
  const [backups, setBackups] = useState([]);
  const [version, setVersion] = useState('');
  const load = async (rel = file) => {
    try {
      setHistory(await api.workspaceHistory(sp.id, rel.trim() || undefined));
      setBackups(await api.workspaceBackups(sp.id));
    } catch (e) {
      notify?.(errorText(e));
    }
  };
  const short = (h) => (h ? h.slice(0, 8) : 'removed');
  return (
    <details className="cap-project workspace-history" open={open} onToggle={(e) => { setOpen(e.currentTarget.open); if (e.currentTarget.open && !history) void load(''); }}>
      <summary>History and backups</summary>
      <form className="workspace-form" onSubmit={(e) => { e.preventDefault(); void load(); }}>
        <div className="access-command-fields"><label>File<input value={file} onChange={(e) => setFile(e.target.value)} placeholder="All files, or e.g. src/app.js" maxLength={400}/></label></div>
        <button type="submit" className="button" disabled={busy}>Show history</button>
      </form>
      {history && <ul className="cap-list">{history.entries.slice(0, 30).map((e) => (
        <li key={`${e.version}-${e.path}`}><span><strong className="setup-path">{e.kind === 'rename' ? `${e.from} → ${e.path}` : e.path}</strong><small>Version {e.version} · {e.kind === 'delete' ? 'removed' : e.kind === 'rename' ? 'renamed' : short(e.sha256)} · {nameOf(e.by)}</small></span>
          {!readOnly && <span className="access-folder-actions">
            {e.kind === 'put' && <button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.restoreWorkspaceFile(sp.id, e.path, e.sha256))}>Restore this version</button>}
            <button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.restoreWorkspaceVersion(sp.id, e.version))}>Restore workspace to here</button>
          </span>}</li>
      ))}</ul>}
      {history && history.oldest > 1 && <p className="agent-muted">History reaches back to version {history.oldest}.</p>}
      {!readOnly && <form className="workspace-mount" onSubmit={(e) => { e.preventDefault(); if (/^\d+$/.test(version)) void run(() => api.restoreWorkspaceVersion(sp.id, Number(version))); }}>
        <input className="workspace-url" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="Version number" aria-label="Restore the workspace to version"/>
        <button type="submit" className="button" disabled={busy || !/^\d+$/.test(version)}>Restore workspace</button>
      </form>}
      <div className="workspace-mount">
        <button type="button" className="button" disabled={busy} onClick={() => void run(async () => { await api.backupWorkspace(sp.id); setBackups(await api.workspaceBackups(sp.id)); return null; })}>Back up now</button>
      </div>
      {backups.length > 0 && <ul className="cap-list">{backups.map((b) => (
        <li key={b.id}><span><strong>{new Date(b.at).toLocaleString()}</strong><small>{b.reason} · {b.files} files{b.version !== null ? ` · version ${b.version}` : ''}</small></span>
          <span className="access-folder-actions"><button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.restoreWorkspaceBackup(sp.id, b.id))}>Restore this backup</button></span></li>
      ))}</ul>}
      <p className="agent-muted">A backup of this computer's copy is made before every restore. Restores are sent like any change: newer work from a teammate is never overwritten.</p>
    </details>
  );
}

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
  // Owners, and admins the owner authorized (phase 6), configure the workspace; the server checks it again.
  const configures = team.isOwner || sp.canConfigureWorkspace === true;
  if (!ws) {
    if (!configures) return null;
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
  const status = view.sync?.[sp.id] || null;
  const line = ws.status === 'ready' ? syncLine(status, ws) : null;
  const nameOf = (id) => team.members.find((m) => m.userId === id)?.name || (id ? 'a teammate' : 'someone');
  const log = view.workLog?.[sp.id];
  const work = (log?.entries || []).map((e) => ({ e, text: workLine(e, (id) => nameOf(id).replace(/^a/, 'A')) })).filter((x) => x.text).slice(-6).reverse();
  const versions = Object.entries(log?.versions || {}).filter(([id]) => id !== view.userId);
  return (
    <div className="workspace-shared">
      <p className={`workspace-direct${ws.status === 'ready' ? '' : ' is-fallback'}`}>
        Files live in {ws.kind === 'managed' ? '0rqestra Cloud' : <span className="setup-path">{ws.endpoint}</span>} · {ws.status === 'ready' ? `up to ${mb(ws.quotaBytes)}` : ws.status === 'failed' ? `setup failed: ${ws.lastError || 'unknown reason'}` : ws.status}
      </p>
      {ws.usage && <p className="agent-muted">{usageLine(ws.usage)}</p>}
      {warning && <p className={`workspace-warning is-${warning.level}`} role="status">{warning.text}</p>}
      {line && <p className={`workspace-sync is-${line.level}`} role="status">{line.text}</p>}
      {status?.conflicts?.length > 0 && <ul className="cap-list workspace-conflicts">
        {status.conflicts.map((c) => <li key={c.id}><span><strong className="setup-path">{c.path}</strong><small>{conflictText(c, nameOf)}</small></span>
          <span className="access-folder-actions">
            <button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.resolveWorkspaceConflict(sp.id, c.id, 'mine'))}>Keep mine</button>
            {c.remoteSha && <button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.resolveWorkspaceConflict(sp.id, c.id, 'both'))}>Keep both</button>}
            <button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.resolveWorkspaceConflict(sp.id, c.id, 'theirs'))}>{c.remoteSha ? 'Use theirs' : 'Remove it'}</button>
          </span></li>)}
      </ul>}
      <div className="workspace-mount">
        <button type="button" className="button" disabled={busy || ws.status !== 'ready'} onClick={() => run(() => (api.syncWorkspace || api.pushWorkspace)(sp.id))}>Sync now</button>
        {configures && ws.status !== 'ready' && <button type="button" className="button" disabled={busy} onClick={() => run(() => api.setupWorkspace({ sharedProjectId: sp.id, kind: ws.kind, endpoint: ws.endpoint, localProjectId: project.id }))}>Set up again</button>}
      </div>
      {report?.full && <p className="workspace-warning is-full" role="alert">{report.full}</p>}
      {report && <p className="agent-muted">{summary(report)}</p>}
      {(work.length > 0 || versions.length > 0) && <div className="workspace-worklog">
        <small className="agent-muted">Team activity{log?.unseen ? ` · ${log.unseen} while you were away` : ''}</small>
        <ul>{work.map(({ e, text }) => <li key={e.seq}>{text}</li>)}</ul>
        {versions.length > 0 && <small className="agent-muted">{versions.map(([id, v]) => `${nameOf(id)} is at version ${v}`).join(' · ')}</small>}
      </div>}
      {team.isOwner && <ul className="cap-list">
        {team.members.filter((m) => !m.isYou).map((m) => {
          const revoked = ws.revoked.includes(m.userId);
          const admin = (sp.workspaceAdmins || []).includes(m.userId);
          return <li key={m.userId} className={revoked ? 'is-off' : ''}><span><strong>{m.name}</strong><small>{revoked ? 'No workspace access' : `Workspace access (${m.role === 'viewer' ? 'read only' : 'read and change'})${admin ? ' · can configure the workspace' : ''}`}</small></span>
            <span className="access-folder-actions">
              {m.role === 'member' && !revoked && api.setWorkspaceAdmin && <button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.setWorkspaceAdmin(sp.id, m.userId, !admin))}>{admin ? 'Stop admin' : 'Make admin'}</button>}
              <button type="button" className="provider-text-link" disabled={busy} onClick={() => run(() => api.setWorkspaceAccess(sp.id, m.userId, revoked))}>{revoked ? 'Give back access' : 'End access'}</button>
            </span></li>;
        })}
      </ul>}
      {ws.status === 'ready' && api.workspaceHistory && <WorkspaceHistory api={api} sp={sp} nameOf={nameOf} readOnly={status?.readOnly === true} busy={busy} run={run} notify={notify}/>}
    </div>
  );
}
