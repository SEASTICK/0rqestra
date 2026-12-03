import React, { useEffect, useState } from 'react';
import { FolderMenu } from './FolderMenu.jsx';
import { SharedWorkspace, WorkspaceLocations } from './Workspace.jsx';

// Project → Computer access: the folders on this computer that this project's agents may use, what
// each agent may do there, the checks they may run, and reviewing agent changes before they reach a
// real folder. Everything here stays on this computer. The main process enforces it; this page only
// shows it and asks for changes.

const errorText = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function useAccess(projectId, notify) {
  const api = typeof window !== 'undefined' ? window.orqestra?.access : null;
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!api) return undefined;
    let live = true;
    const load = () => api.view(projectId).then((v) => { if (live) setView(v); }).catch((e) => notify?.(errorText(e)));
    void load();
    const off = api.subscribe?.((event) => { if (event?.projectId === projectId) void load(); });
    return () => { live = false; off?.(); };
  }, [projectId]);
  const run = async (fn) => {
    setBusy(true);
    try { const v = await fn(api); if (v && v.folders) setView(v); return v; } catch (e) { notify?.(errorText(e)); return null; } finally { setBusy(false); }
  };
  return { api, view, busy, run, setView };
}

const agentsOf = (project) => (project.graph?.nodes || []).filter((n) => n.role !== 'Manager' && n.agentKey);
const accessOf = (view, key) => view?.agents?.[key] || { read: false, write: false, commands: false };

export function AccessToggles({ access, busy, onChange, name }) {
  const set = (patch) => {
    const next = { ...access, ...patch };
    if (patch.read === false) { next.write = false; next.commands = false; }
    onChange(next);
  };
  return (
    <span className="access-toggles" role="group" aria-label={`Computer access for ${name}`}>
      <label><input type="checkbox" checked={access.read} disabled={busy} onChange={(e) => set({ read: e.target.checked })}/> Read</label>
      <label><input type="checkbox" checked={access.write} disabled={busy} onChange={(e) => set({ write: e.target.checked })}/> Apply reviewed changes</label>
      <label><input type="checkbox" checked={access.commands} disabled={busy} onChange={(e) => set({ commands: e.target.checked })}/> Run approved checks</label>
    </span>
  );
}

function CommandForm({ view, busy, onAdd }) {
  const [label, setLabel] = useState('');
  const [command, setCommand] = useState('');
  const [folderId, setFolderId] = useState(view.folders[0]?.id || '');
  const [cwd, setCwd] = useState('');
  const folder = view.folders.find((f) => f.id === folderId);
  const where = folder ? (cwd.trim() ? `${folder.path}\\${cwd.trim().replace(/\//g, '\\')}` : folder.path) : '';
  return (
    <form className="access-command-form" onSubmit={(e) => { e.preventDefault(); void onAdd({ label, command, folderId, cwd }).then((ok) => { if (ok) { setLabel(''); setCommand(''); setCwd(''); } }); }}>
      <div className="access-command-fields">
        <label>Name<input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Tests" maxLength={40} required/></label>
        <label>Command<input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npm test" maxLength={300} required/></label>
        <label>Folder<select value={folderId} onChange={(e) => setFolderId(e.target.value)}>{view.folders.map((f) => <option key={f.id} value={f.id}>{f.path}</option>)}</select></label>
        <label>Subfolder <span className="optional">Optional</span><input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="apps/web"/></label>
      </div>
      {command.trim() && folder && <p className="access-approve-line">Agents with “Run approved checks” may run <code>{command.trim()}</code> in <span className="setup-path">{where}</span>. It runs without your keys or tokens and stops after 10 minutes.</p>}
      <button type="submit" className="button primary-button" disabled={busy || !label.trim() || !command.trim() || !folder}>Approve command</button>
    </form>
  );
}

// After files were applied: commit exactly those files with a message (the run's goal to start with),
// then push the branch. Only these buttons do it; agents never commit or push.
function GitBox({ api, projectId, folderId, files, suggestion, notify, onView }) {
  const [git, setGit] = useState(null);
  const [message, setMessage] = useState(suggestion || 'Changes from the 0rqestra team');
  const [done, setDone] = useState(null);
  const [pushed, setPushed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { let live = true; api.gitState?.(projectId, folderId).then((g) => { if (live) setGit(g); }).catch(() => {}); return () => { live = false; }; }, [projectId, folderId, done, pushed]);
  const act = async (fn) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  if (!git) return null;
  if (!git.repo) return git.problem ? <p className="agent-muted">{git.problem}</p> : <p className="agent-muted">This folder is not a git repository, so there is nothing to commit.</p>;
  return <div className="git-box">
    <div className="git-head"><strong>Commit to git</strong><span className="git-branch">{git.branch ? `on ${git.branch}` : 'no branch checked out'}</span></div>
    {!done && files.length > 0 && <>
      <p className="agent-muted">Commits only the {files.length === 1 ? 'file' : `${files.length} files`} you applied: {files.join(', ')}.</p>
      <textarea aria-label="Commit message" rows={2} maxLength={5000} value={message} onChange={(e) => setMessage(e.target.value)} />
      <div className="setup-actions"><button type="button" className="button primary-button" disabled={busy || !message.trim()} onClick={() => act(async () => {
        const r = await api.commit(projectId, folderId, files, message);
        setDone(r.result); setGit(r.git); onView?.(r.view);
        notify?.(`Committed ${r.result.commit}${r.result.branch ? ` on ${r.result.branch}` : ''}.`);
      })}>{busy ? 'Committing…' : 'Commit'}</button></div>
    </>}
    {done && <p className="git-done">Committed <code>{done.commit}</code>{done.branch ? ` on ${done.branch}` : ''}.</p>}
    {(done || git.ahead > 0) && !pushed && (git.upstream || git.remote) && git.branch && <div className="setup-actions">
      <button type="button" className="button primary-button" disabled={busy} onClick={() => act(async () => {
        const r = await api.push(projectId, folderId);
        setPushed(r.result); setGit(r.git); onView?.(r.view);
        notify?.(`Pushed ${r.result.branch}.`);
      })}>{busy ? 'Pushing…' : `Push ${git.branch} to ${git.upstream || 'origin'}`}</button>
      <small className="agent-muted">{git.ahead > 0 ? `${git.ahead} commit${git.ahead === 1 ? '' : 's'} not pushed yet.` : 'Sends the commit to the remote with your own git sign-in.'}</small>
    </div>}
    {pushed && <p className="git-done">Pushed {pushed.branch}.</p>}
    {error && <div className="setup-error" role="alert"><span>{error}</span></div>}
  </div>;
}

function ApplyChanges({ api, projectId, view, notify, onView, suggestion }) {
  const writable = view.folders.filter((f) => f.write && f.available);
  const [folderId, setFolderId] = useState(writable[0]?.id || '');
  const [preview, setPreview] = useState(null);
  const [chosen, setChosen] = useState(new Set());
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn) => { setBusy(true); try { await fn(); } catch (e) { notify?.(errorText(e)); } finally { setBusy(false); } };
  if (!view.pending.length && !result) return <p className="agent-muted">No agent changes are waiting. Files agents deliver stay in the project workspace until you apply them here.</p>;
  const show = () => act(async () => {
    const p = await api.previewApply(projectId, folderId);
    setPreview(p);
    setResult(null);
    setChosen(new Set(p.items.filter((i) => i.status === 'ready').map((i) => i.path)));
  });
  return (
    <div className="access-apply">
      {!preview && <>
        <ul className="cap-list">{view.pending.map((f) => <li key={f.path}><span><strong>{f.path}</strong><small>From {f.agent} · task {f.taskId}</small></span></li>)}</ul>
        {writable.length ? (
          <div className="teams-inline">
            <select aria-label="Folder to apply to" value={folderId} onChange={(e) => setFolderId(e.target.value)}>{writable.map((f) => <option key={f.id} value={f.id}>{f.path}</option>)}</select>
            <button type="button" className="button primary-button" disabled={busy || !folderId} onClick={show}>Review changes</button>
          </div>
        ) : <p className="agent-muted">To apply changes, allow changes in one of the folders above first.</p>}
      </>}
      {preview && <>
        <p className="provider-line">Changes for <span className="setup-path">{preview.folder}</span>. Nothing is written until you apply.</p>
        <ul className="access-diff-list">
          {preview.items.map((i) => <li key={i.path} className={`access-diff is-${i.status}`}>
            <label>
              <input type="checkbox" disabled={i.status !== 'ready'} checked={chosen.has(i.path)} onChange={(e) => { const next = new Set(chosen); if (e.target.checked) next.add(i.path); else next.delete(i.path); setChosen(next); }}/>
              <strong>{i.path}</strong> <small>{i.isNew ? 'new file' : 'changed'} · by {i.agent}</small>
            </label>
            {i.status === 'blocked' && <div className="setup-error" role="alert"><span>Blocked: {i.reason}</span></div>}
            {i.status === 'same' && <small className="agent-muted">Already the same on disk.</small>}
            {i.diff && <pre className="access-diff-text">{i.diff}</pre>}
          </li>)}
        </ul>
        <div className="setup-actions">
          <button type="button" className="button primary-button" disabled={busy || !chosen.size} onClick={() => act(async () => {
            const r = await api.apply(projectId, preview.previewId, [...chosen]);
            setResult({ ...r.result, folderId: preview.folderId || folderId }); setPreview(null); onView(r.view);
            notify?.(r.result.applied.length ? `Applied ${r.result.applied.length} file${r.result.applied.length === 1 ? '' : 's'} to your folder.` : 'Nothing was applied.');
          })}>Apply {chosen.size} file{chosen.size === 1 ? '' : 's'}</button>
          <button type="button" className="button" onClick={() => setPreview(null)}>Cancel</button>
        </div>
      </>}
      {result && <div className="access-result" role="status">
        {result.applied.length > 0 && <p>Applied: {result.applied.join(', ')}</p>}
        {result.applied.length > 0 && result.folderId && <GitBox api={api} projectId={projectId} folderId={result.folderId} files={result.applied} suggestion={suggestion} notify={notify} onView={onView} />}
        {result.conflicts.map((c) => <div key={c.path} className="setup-error" role="alert"><span>Conflict in {c.path}: {c.reason}</span></div>)}
        {result.blocked.map((c) => <div key={c.path} className="setup-error" role="alert"><span>Not applied, {c.path}: {c.reason}</span></div>)}
      </div>}
    </div>
  );
}

// onBack: opened from a run's Review changes; returns there with the same run.
export function ComputerAccess({ project, Icon, notify, onClose, onBack }) {
  const { api, view, busy, run, setView } = useAccess(project.id, notify);
  if (!api) return <div><h2 id="dialog-title">Computer access</h2><p className="dialog-description">Computer access works in the installed app.</p></div>;
  const agents = agentsOf(project);
  const checkoutGranted = view?.checkout && view.folders.some((f) => f.path.toLowerCase() === view.checkout.toLowerCase());
  return (
    <div className="access-page">
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="link" size={21}/></span><button className="icon-button" type="button" aria-label="Close computer access" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Computer access · {project.name}</h2>
      <p className="dialog-description">Folders on this computer that agents in this project may read, and where they may apply changes you reviewed. Access is given per agent, stays on this computer and is never shared with your team. Nothing is allowed until you allow it.</p>
      {onBack && <div className="review-access"><span>When agents may change the folder the run’s files should land in, go back to the run’s changes.</span><button type="button" className="button primary-button" onClick={onBack}>Back to Review changes</button></div>}
      <div className="setup-actions">
        <FolderMenu className="button primary-button" disabled={busy} menuLabel="Add a folder agents may read" onPick={(choice) => run((a) => a.addFolder(project.id, choice.id))}><Icon name="plus" size={14}/> Add folder</FolderMenu>
        <button type="button" className="button" disabled={busy} onClick={() => run(async (a) => { await a.openProjectFolder(project.id); return null; })}><Icon name="folder" size={14}/> Open project folder</button>
        {view?.checkout && !checkoutGranted && <button type="button" className="button" disabled={busy} onClick={() => run((a) => a.addCheckout(project.id))}>Add this computer’s checkout</button>}
      </div>
      {!view ? <p className="agent-muted">Loading…</p> : <>
        <section className="access-section">
          <h3>Workspace</h3>
          <SharedWorkspace project={project} notify={notify}/>
          <WorkspaceLocations projectId={project.id} notify={notify}/>
        </section>
        <section className="access-section">
          <h3>Granted folders</h3>
          {!view.folders.length && <p className="agent-muted">No folders yet. Agents cannot read anything on this computer.</p>}
          <ul className="cap-list">
            {view.folders.map((f) => <li key={f.id} className={f.available ? '' : 'is-off'}>
              <span><strong className="setup-path" title={f.path}>{f.path}</strong><small>{f.available ? (f.write ? 'Agents with permission may read, and apply changes you reviewed' : 'Read only') : f.problem}</small></span>
              <span className="access-folder-actions">
                <label><input type="checkbox" checked={f.write} disabled={busy} onChange={(e) => run((a) => a.setFolderWrite(project.id, f.id, e.target.checked))}/> Allow changes</label>
                <button type="button" className="provider-text-link" disabled={busy} onClick={() => { if (window.confirm(`Revoke access to ${f.path}? Agents can no longer read it, checks in it are removed, and a check running there stops.`)) void run((a) => a.revokeFolder(project.id, f.id)); }}>Revoke</button>
              </span>
            </li>)}
          </ul>
        </section>
        <section className="access-section">
          <h3>Agents</h3>
          <p className="agent-muted">Skills follow an agent to every project; these permissions are for this project only. You can also set them under the agent’s Capabilities.</p>
          {!agents.length && <p className="agent-muted">This project has no agents yet.</p>}
          <ul className="cap-list access-agents">
            {agents.map((n) => <li key={n.agentKey}><span><strong>{n.name}</strong><small>{n.role}</small></span><AccessToggles name={n.name} access={accessOf(view, n.agentKey)} busy={busy} onChange={(next) => run((a) => a.setAgent(project.id, n.agentKey, next))}/></li>)}
          </ul>
          {Object.keys(view.agents).length > 0 && <button type="button" className="button danger-button" disabled={busy} onClick={() => { if (window.confirm('Revoke computer access for every agent in this project? A check that is running stops.')) void run((a) => a.revokeAgents(project.id)); }}>Revoke all agents</button>}
        </section>
        <section className="access-section">
          <h3>Approved checks</h3>
          <ul className="cap-list">
            {view.commands.map((c) => <li key={c.id}><span><strong>{c.label}</strong><small><code>{c.command}</code> in <span className="setup-path">{c.cwdPath}</span></small></span><button type="button" className="provider-text-link" disabled={busy} onClick={() => run((a) => a.removeCommand(project.id, c.id))}>Remove</button></li>)}
          </ul>
          {view.folders.length ? <details className="cap-project"><summary>Add a check (lint, typecheck, tests)</summary><CommandForm view={view} busy={busy} onAdd={async (cmd) => Boolean(await run((a) => a.addCommand(project.id, cmd)))}/></details> : <p className="agent-muted">Add a folder first.</p>}
        </section>
        <section className="access-section">
          <h3>Agent changes</h3>
          <ApplyChanges api={api} projectId={project.id} view={view} notify={notify} onView={setView} suggestion={[...(project.messages || [])].reverse().find((m) => m.kind === 'team' && m.run?.goal)?.run.goal}/>
        </section>
        {view.recent.length > 0 && <section className="access-section">
          <h3>Recent activity</h3>
          <ul className="access-log">{view.recent.map((e, i) => <li key={`${e.at}-${i}`} className={e.allowed ? '' : 'is-refused'}><small>{new Date(e.at).toLocaleTimeString()}</small> {e.agent} · {e.action} · <span className="setup-path">{e.target}</span> · {e.allowed ? e.detail : `refused: ${e.detail}`}</li>)}</ul>
        </section>}
      </>}
    </div>
  );
}

// The agent's own Computer access, in Agent → Capabilities.
export function AgentComputerAccess({ node, projectId, notify }) {
  const { api, view, busy, run } = useAccess(projectId, notify);
  if (!api || !node.agentKey) return null;
  const access = accessOf(view, node.agentKey);
  return (
    <section>
      <h4>Computer access in this project</h4>
      <p className="agent-muted">{view?.folders.length ? `Folders granted to this project: ${view.folders.map((f) => f.path).join(', ')}.` : 'No folders are granted to this project yet. Add one under the project’s ⋯ menu → Computer access.'} What {node.name} may do here:</p>
      <AccessToggles name={node.name} access={access} busy={busy || !view} onChange={(next) => run((a) => a.setAgent(projectId, node.agentKey, next))}/>
      {(access.read || access.write || access.commands) && <button type="button" className="provider-text-link" disabled={busy} onClick={() => run((a) => a.setAgent(projectId, node.agentKey, { read: false, write: false, commands: false }))}>Revoke {node.name}’s access</button>}
    </section>
  );
}

const lastPart = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');

// A strip under the project title, like Claude's Environment: the folder or repository this project
// works in on this computer, so it is clear at a glance what the agents can see.
export function ProjectEnvironment({ project, Icon, onOpen, direct = false, onDirect, commands = false, onCommands, browser = false, onBrowser, notify }) {
  const { api, view, busy, run } = useAccess(project.id, notify);
  // Publish release: the repository's own release workflow, started on GitHub from the checkout's branch.
  const [release, setRelease] = useState(null);
  const [publishing, setPublishing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const folderKey = (view?.folders || []).map((f) => f.path).join('|');
  useEffect(() => {
    if (!api?.releaseWorkflows || !folderKey) { setRelease(null); return undefined; }
    let live = true;
    api.releaseWorkflows(project.id).then((r) => { if (live) setRelease(r); }).catch(() => { if (live) setRelease(null); });
    return () => { live = false; };
  }, [project.id, folderKey]);
  const publish = async (wf) => {
    if (!window.confirm(`Start “${wf.name}” on GitHub from the branch ${release?.branch || 'main'}?\n\nIt builds and publishes a new release of the app from what is pushed there. Changes on this computer that are not pushed are not included.\n\nThis click is also the approval: when the build is done the update goes out to everyone, with no approval issue to answer.`)) return;
    setPublishing(true);
    try {
      const r = await api.publishRelease(project.id, wf.file);
      notify?.(`${r.name} started from ${r.branch}.${r.url ? ` Follow it: ${r.url}` : ' Follow it under Actions on GitHub.'}`);
    } catch (e) { notify?.(errorText(e)); } finally { setPublishing(false); }
  };
  // Update: brings the folder up to date with GitHub (what friends pushed) and reads the shared
  // project's loggbok and status again.
  const update = async () => {
    setUpdating(true);
    try {
      const r = await api.updateProject(project.id);
      void window.orqestra?.teams?.status?.(true)?.catch?.(() => {});
      notify?.(r.message);
    } catch (e) { notify?.(errorText(e)); } finally { setUpdating(false); }
  };
  if (!api) return null;
  const folders = view?.folders || [];
  const agents = Object.values(view?.agents || {});
  const level = agents.some((a) => a.write) ? 'Can propose changes' : agents.some((a) => a.read) ? 'Read only' : 'No agent has access yet';
  return (
    <div className="environment-strip" role="group" aria-label="Environment">
      <span className="environment-label">Environment</span>
      {!view ? <span className="environment-muted">Looking…</span>
        : folders.length ? <>
          {folders.map((f) => <button type="button" key={f.path} className="environment-chip" title={`${f.path}\nOpen computer access`} onClick={onOpen}><Icon name="folder" size={13}/><strong>{lastPart(f.path)}</strong></button>)}
          <button type="button" className="environment-muted environment-level" onClick={onOpen}>{level}</button>
        </> : <span className="environment-muted" title="Files the team and Work directly make or download are kept in this project's own folder in 0rqestra (⋯ → Open folder).">{direct ? 'Works in the project’s own folder' : 'No folder connected: the project’s own folder in 0rqestra'}</span>}
      {onDirect && view && (folders.some((f) => f.write) || !folders.length) && <label className={`environment-direct ${direct ? 'is-on' : ''}`} title="When on, Claude Code reads and edits this folder itself when you write, like a developer in a terminal. It runs no commands. Check the changes in git.">
        <input type="checkbox" role="switch" checked={direct} onChange={(e) => onDirect(e.target.checked)}/>
        <span className="environment-switch" aria-hidden="true"/>
        Work directly
      </label>}
      {direct && onCommands && (folders.some((f) => f.write) || !folders.length) && <label className={`environment-direct ${commands ? 'is-on is-strong' : ''}`} title="When on, it may also run commands in this folder: tests, builds, git commit and push to the branch. Claude Code or Codex does the work, whichever has more usage left (or the one you picked in the message box). Force pushes, history rewrites, releases, sudo and downloads stay blocked.">
        <input type="checkbox" role="switch" checked={commands} onChange={(e) => {
          if (e.target.checked && !window.confirm('Let Claude Code run commands in this folder on your computer?\n\nIt can run tests, type checks and builds and fix what fails, like a developer in a terminal. It cannot push, publish, use sudo, download or rewrite git history, and it gets no API keys. Commands can still change or delete files in the folder, so keep your work committed.')) return;
          onCommands(e.target.checked);
        }}/>
        <span className="environment-switch" aria-hidden="true"/>
        Run commands
      </label>}
      {direct && onBrowser && (folders.some((f) => f.write) || !folders.length) && <label className={`environment-direct ${browser ? 'is-on' : ''}`} title="Claude Code uses your own Chrome through the Claude in Chrome extension, where you are signed in (Canvas and other sites): it opens pages, reads them and downloads what the task needs. Chrome must be open with the extension installed and signed in to the same Claude account.">
        <input type="checkbox" role="switch" checked={browser} onChange={(e) => {
          if (e.target.checked && !window.confirm('Let Claude Code use your Chrome?\n\nIt works in your own Chrome through the Claude in Chrome extension, with the sites you are signed in to (like Canvas): it opens pages, reads them, clicks through and downloads the files the task needs. It is told never to submit, post, buy or type passwords, and Chrome asks you before it acts on a new site.\n\nChrome must be open, with the Claude extension installed and signed in to the same Claude account as Claude Code.')) return;
          onBrowser(e.target.checked);
        }}/>
        <span className="environment-switch" aria-hidden="true"/>
        Use Chrome
      </label>}
      {folders.length > 0 && !folders.some((f) => f.write) && view && <button type="button" className="environment-add" disabled={busy} title={`Lets the Manager and Work directly read and edit ${folders[0].path}. Each change is still reviewed.`} onClick={() => run((a) => a.setFolderWrite(project.id, folders[0].id, true))}>Allow changes in {lastPart(folders[0].path)}</button>}
      {folders.length > 0 && api.updateProject && <button type="button" className="environment-update" disabled={updating} title="Brings this folder up to date with GitHub: what your friends have pushed. It only adds their new work and never changes or discards yours." onClick={update}><Icon name="refresh" size={13}/> {updating ? 'Updating…' : 'Update'}</button>}
      <FolderMenu className="environment-add" disabled={busy} menuLabel="Add a repository or folder" onPick={(choice) => run((a) => a.addFolder(project.id, choice.id, true))}><Icon name="plus" size={13}/> Add repository…</FolderMenu>
      {(release?.workflows || []).slice(0, 1).map((wf) => <button key={wf.file} type="button" className="environment-publish" disabled={publishing} title={`Runs ${wf.name} on GitHub from ${release.branch || 'the current branch'}`} onClick={() => void publish(wf)}><Icon name="upload" size={13}/> {publishing ? 'Starting…' : 'Publish release'}</button>)}
      <button type="button" className="environment-edit" onClick={onOpen}>Manage</button>
    </div>
  );
}
