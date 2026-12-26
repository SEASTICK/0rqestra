import React, { useEffect, useState } from 'react';
import { askConfirm } from './Confirm.jsx';
import { FolderMenu } from './FolderMenu.jsx';
import { GithubAutonomy } from './GithubAutonomy.jsx';
import { SharedWorkspace, WorkspaceLocations } from './Workspace.jsx';
import { accessLevel, agentAccessOf } from './capabilities-ui.mjs';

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
const accessOf = (view, key) => agentAccessOf(view, key) || { read: false, write: false, commands: false };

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
  const [message, setMessage] = useState(suggestion || 'Changes from the Orqestra team');
  const [done, setDone] = useState(null);
  const [pushed, setPushed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { let live = true; api.gitState?.(projectId, folderId).then((g) => { if (live) setGit(g); }).catch(() => {}); return () => { live = false; }; }, [projectId, folderId, done, pushed]);
  const act = async (fn) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  if (!git) return null;
  if (!git.repo) return git.problem ? <p className="agent-muted">{git.problem}</p> : null;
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
  if (!view.pending.length && !result) return <p className="agent-muted">No changes waiting.</p>;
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
        ) : null}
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
function ProjectOrchestration({ projectId, notify }) {
  const api = window.orqestra?.team;
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState('Database');
  const [ruleText, setRuleText] = useState('');
  const [required, setRequired] = useState('');
  const [security, setSecurity] = useState(false);
  const [mayRun, setMayRun] = useState(false);
  const [category, setCategory] = useState("decision");
  const [target, setTarget] = useState("");
  const [draftBase, setDraftBase] = useState(undefined);
  const open = Boolean(view);
  useEffect(() => {
    if (!open || !api?.subscribeOrchestration) return undefined;
    let active = true;
    const stop = api.subscribeOrchestration(() => {
      // A server refresh emits this event, so read the existing snapshot instead of refreshing again.
      void api.orchestrationSnapshot(projectId).then((value) => { if (active) setView(value); }).catch(() => undefined);
    });
    return () => { active = false; stop?.(); };
  }, [api, open, projectId]);
  async function change(action) {
    setBusy(true);
    try {
      const updated = await action();
      setView(updated ?? await api.projectOrchestration(projectId));
    } catch (error) {
      notify?.(errorText(error));
    } finally { setBusy(false); }
  }
  if (!api?.projectOrchestration) return null;
  const save = (rules) => {
    if (draftBase === undefined) setDraftBase(view.shared?.resources.find(({ key }) => key === "vf7.playbook")?.version ?? null);
    return change(() => api.changeOrchestration({ projectId, action: "playbook", version: view.playbook.version, rules }));
  };
  const context = view?.shared;
  const book = context?.resources.find(({ key }) => key === "vf7.playbook");
  const canShare = context?.status === "ready" && context.role !== "viewer";
  const baseVersion = book?.version ?? null;
  const myProposal = context?.resources.find((entry) => entry.document?.kind === "proposal" &&
    entry.owner === context.userId && entry.document.base === baseVersion);
  const draftStale = draftBase !== undefined && draftBase !== baseVersion;
  const sharedChange = (data) => change(() => api.changeOrchestration({ projectId, ...data }));
  const add = () => {
    const capabilities = required.split(',').map((value) => value.trim()).filter(Boolean);
    void save([...view.playbook.rules, { role: role.trim(), instructions: ruleText,
      capabilities, permissions: mayRun ? ['run'] : [], review: security ? ['security-review'] : [] }]);
  };
  return <section className="access-section">
    <h3>Project playbook and memory</h3>
    <button className="button" type="button" disabled={busy} onClick={() => void change(() => api.projectOrchestration(projectId))}>{view ? 'Refresh' : 'Open project context'}</button>
    {view && <>
      {context && <>
        <h4>Shared project · {context.status}</h4>
        <p className="agent-muted">{book?.status === 'active' ? 'Approved playbook v' + book.version : 'No approved shared playbook.'}</p>
        {book?.document?.kind === 'playbook' && <details><summary>Approved shared rules</summary>
          {book.document.rules.map((rule, index) => <p key={index}>{[rule.role, ...rule.capabilities, ...rule.permissions, ...rule.review, rule.instructions].filter(Boolean).join(' · ')}</p>)}
        </details>}
        {canShare && draftStale && <button className="button" type="button" disabled={busy}
          onClick={() => setDraftBase(baseVersion)}>Use current shared version as draft base</button>}
        {canShare && context.role === 'owner' && <button className="button" type="button" disabled={busy || draftStale}
          onClick={() => void sharedChange({ action: 'share-playbook', base: book?.version ?? null })}>Approve local rules for the shared project</button>}
        {canShare && context.role === 'member' && <button className="button" type="button" disabled={busy || draftStale}
          onClick={() => void sharedChange({ action: 'propose-playbook', base: baseVersion, proposalBase: myProposal?.version ?? null })}>Propose local rules</button>}
        {context.resources.filter((entry) => entry.document?.kind === 'proposal').map((entry) => <details key={entry.key}>
          <summary>{entry.document.base === (book?.version ?? null) ? 'Pending playbook proposal' : 'Outdated playbook proposal'}</summary>
          {entry.document.rules.map((rule, index) => <p key={index}>{[rule.role, ...rule.capabilities, ...rule.permissions, ...rule.review, rule.instructions].filter(Boolean).join(' · ')}</p>)}
          {canShare && context.role === 'owner' && entry.document.base === (book?.version ?? null) && <button className="button" type="button" disabled={busy}
            onClick={() => void sharedChange({ action: 'approve-proposal', key: entry.key, version: entry.version })}>Approve proposal</button>}
        </details>)}
        {context.resources.filter((entry) => entry.document?.kind !== 'proposal').slice(0, 30).map((entry) => <div key={entry.key} className="setup-actions">
          <span>{entry.document?.title || (entry.key === 'vf7.playbook' ? 'Shared Playbook' : entry.key)} · v{entry.version} · {entry.status === 'active' ? 'synchronized' : 'revoked'}</span>
          {canShare && entry.status === 'active' && (context.role === 'owner' || context.userId === entry.owner) &&
            <button type="button" className="button" disabled={busy} onClick={() => void sharedChange({
              action: 'revoke-shared', key: entry.key, base: entry.version,
            })}>Revoke shared resource</button>}
        </div>)}
        {context.tasks?.tasks?.length > 0 && <label>Dependent shared task for handoffs
          <select value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="">Choose a task</option>
            {context.tasks.tasks.map((task) => <option key={task.key} value={task.key}>{task.title} · {task.status}</option>)}
          </select>
        </label>}
      </>}
      <h4>Local playbook v{view.playbook.version}</h4>
      {view.playbook.rules.map((rule, index) => <div key={index} className="setup-actions">
        <span>{[rule.role, ...rule.capabilities, ...rule.review, ...rule.permissions, rule.instructions].filter(Boolean).join(' · ')}</span>
        <button className="button" type="button" disabled={busy} onClick={() => void save(view.playbook.rules.filter((_, n) => n !== index))}>Remove rule</button>
      </div>)}
      <div className="form-fields">
        <label>Role or * for all specialists<input value={role} onChange={(event) => setRole(event.target.value)} maxLength={40}/></label>
        <label>Required capabilities, comma-separated<input value={required} onChange={(event) => setRequired(event.target.value)} placeholder="database, test"/></label>
        <label>Workflow instruction<input value={ruleText} onChange={(event) => setRuleText(event.target.value)} maxLength={180}/></label>
        <label className="orchestration-toggle"><input type="checkbox" checked={security} onChange={(event) => setSecurity(event.target.checked)}/> Require independent security review</label>
        <label className="orchestration-toggle"><input type="checkbox" checked={mayRun} onChange={(event) => setMayRun(event.target.checked)}/> Require an agent already allowed to run checks</label>
      </div>
      <button className="button" type="button" disabled={busy || !role.trim() || (!ruleText.trim() && !required.trim() && !security && !mayRun)} onClick={add}>Add project rule</button>
      <h4>Approved decisions</h4>
      {!view.decisions.some((decision) => decision.status === 'answered') && <p className="agent-muted">No answered decisions.</p>}
      {view.decisions.some((decision) => decision.status === "answered" && decision.visibility !== "project") && <label>Category for project reuse
        <select value={category} onChange={(event) => setCategory(event.target.value)}>
          {Object.entries({ decision: "Architecture decision", api: "API contract", database: "Database contract", finding: "Finding",
            convention: "Convention", limitation: "Known limitation", bug: "Resolved bug", pattern: "Implementation pattern" })
            .map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>}
      {view.decisions.filter((decision) => decision.status === 'answered').map((decision) => <div key={decision.key} className="setup-actions">
        <span>{decision.question}</span>
        <button className="button" type="button" disabled={busy} onClick={() => void change(async () => {
          await api.changeDecision({ projectId, key: decision.key, category, action: decision.visibility === 'project' ? 'privatize' : 'share' });
        })}>{decision.visibility === 'project' ? 'Make private' : 'Approve for local reuse'}</button>
        {canShare && <button type="button" className="button" disabled={busy} onClick={() => void sharedChange({
          action: "publish-decision", key: decision.key,
        })}>Share approved decision</button>}
      </div>)}
      <h4>Project memory</h4>
      {!view.memory.length && <p className="agent-muted">No verified results are available yet.</p>}
      {view.memory.map((entry) => <div key={entry.ref} className="setup-actions">
        <span>{entry.summary} · {entry.status}</span>
        {entry.status !== 'revoked' && <button className="button" type="button" disabled={busy} onClick={() => void change(() => api.changeOrchestration({
          projectId, action: 'revoke-memory', ref: entry.ref,
        }))}>Revoke local memory</button>}
        {entry.status === "verified" && canShare && <>
          <button type="button" className="button" disabled={busy} onClick={() => void sharedChange({ action: "publish-memory", ref: entry.ref })}>Share verified memory</button>
          <button type="button" className="button" disabled={busy} onClick={() => void sharedChange({ action: "publish-assessment", ref: entry.ref })}>Share assessment</button>
          {target && <button type="button" className="button" disabled={busy} onClick={() => void sharedChange({
            action: "publish-handoff", ref: entry.ref, target,
          })}>Share handoff to selected task</button>}
        </>}
      </div>)}
    </>}
  </section>;
}

export function ComputerAccess({ project, Icon, notify, onClose, onBack, backLabel = 'Review changes' }) {
  const { api, view, busy, run, setView } = useAccess(project.id, notify);
  if (!api) return <div><h2 id="dialog-title">Computer access</h2></div>;
  const agents = agentsOf(project);
  const checkoutGranted = view?.checkout && view.folders.some((f) => f.path.toLowerCase() === view.checkout.toLowerCase());
  return (
    <div className="access-page">
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="link" size={21}/></span><button className="icon-button" type="button" aria-label="Close computer access" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Computer access · {project.name}</h2>
      
      {onBack && <div className="review-access">{backLabel==='Review changes'&&<span>When agents may change the folder the run’s files should land in, go back to the run’s changes.</span>}<button type="button" className="button" onClick={onBack}>Back to {backLabel}</button></div>}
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
        <GithubAutonomy key={`gh-${project.id}`} projectId={project.id} notify={notify}/>
        <ProjectOrchestration key={project.id} projectId={project.id} notify={notify}/>
        <section className="access-section">
          <h3>Granted folders</h3>
          {!view.folders.length && <p className="agent-muted">No folders yet.</p>}
          <ul className="cap-list">
            {view.folders.map((f) => <li key={f.id} className={f.available ? '' : 'is-off'}>
              <span><strong className="setup-path" title={f.path}>{f.path}</strong><small>{f.available ? (f.write ? 'Agents with permission may read, and apply changes you reviewed' : 'Read only') : f.problem}</small></span>
              <span className="access-folder-actions">
                <label><input type="checkbox" checked={f.write} disabled={busy} onChange={(e) => run((a) => a.setFolderWrite(project.id, f.id, e.target.checked))}/> Allow changes</label>
                <button type="button" className="provider-text-link" disabled={busy} onClick={async () => { if (await askConfirm(`Revoke access to ${f.path}?\n\nAgents can no longer read it, checks in it are removed, and a check running there stops.`, { confirm: 'Revoke', danger: true })) void run((a) => a.revokeFolder(project.id, f.id)); }}>Revoke</button>
              </span>
            </li>)}
          </ul>
        </section>
        <section className="access-section">
          <h3>Agents</h3>
          
          {!agents.length && <p className="agent-muted">No agents yet.</p>}
          {view.defaultAccess && <p className="agent-muted">Every agent starts with access to this project’s own workspace only. Once you change an agent’s ticks, they apply to every folder listed here.</p>}
          <ul className="cap-list access-agents">
            {agents.map((n) => <li key={n.agentKey}><span><strong>{n.name}</strong><small>{n.role}</small></span><AccessToggles name={n.name} access={accessOf(view, n.agentKey)} busy={busy} onChange={(next) => run((a) => a.setAgent(project.id, n.agentKey, next))}/></li>)}
          </ul>
          {(view.defaultAccess || Object.values(view.agents).some((a) => a.read)) && <button type="button" className="button danger-button" disabled={busy} onClick={async () => { if (await askConfirm('Revoke computer access for every agent in this project?\n\nA check that is running stops.', { confirm: 'Revoke all', danger: true })) void run((a) => a.revokeAgents(project.id)); }}>Revoke all agents</button>}
        </section>
        <section className="access-section">
          <h3>Agents check their own work</h3>
          <label><input type="checkbox" checked={view.localChecks === true} disabled={busy} onChange={async (e) => { const on = e.target.checked; if (!on || await askConfirm('Let team agents run this project\'s install, type check and tests on this computer when Docker is not available?\n\nThese run as you, not in a sandbox: the test and type-check scripts come from package.json, which the agents write, and tests and packages are code that can read your files and use the network. Keys and tokens are kept out of their environment, install scripts are off and each check has a time limit. With Docker the checks run in a locked container instead, whatever this setting says.', { confirm: 'Turn on local checks', danger: true })) void run((a) => a.setLocalChecks(project.id, on)); }}/> Run the project's checks on this computer when Docker is not available</label>
          <p className="agent-muted">Off by default. Without Docker and with this off, nothing runs. On: builders and testers run npm install (scripts off), the type check and the tests before review, like Claude Code runs commands — not sandboxed.</p>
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
export function ProjectEnvironment({ project, Icon, onOpen, onShare, onClose, onAddAgent, onConfigureAgent, onRemoveAgent, onGithub, onNetwork, notify, runsOn = null, localAvailable = true, onRunsOn }) {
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
    if (!await askConfirm(`Start “${wf.name}” on GitHub from the branch ${release?.branch || 'main'}?\n\nIt builds and publishes a new release of the app from what is pushed there. Changes on this computer that are not pushed are not included.\n\nThis click is also the approval: when the build is done the update goes out to everyone, with no approval issue to answer.`, { confirm: 'Publish release' })) return;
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
  const level = accessLevel(view);
  return (
    <div className="access-page environment-page">
      <div className="dialog-heading"><h2 id="dialog-title">Environment</h2><button className="icon-button" type="button" aria-label="Close Environment" onClick={onClose}><Icon name="close"/></button></div>
      {onShare&&<button type="button" className="environment-access-entry" onClick={onShare}><Icon name="user" size={18}/><span><strong>Access</strong><small>Invite friends and manage permissions</small></span><Icon name="chevron" size={14}/></button>}
      <section className="access-section">
        <h3>Workspace</h3>
        {/* The web app has only the cloud: no choice to show, only where the team works. */}
        {runsOn && onRunsOn && localAvailable && <div className="backup-mode" role="radiogroup" aria-label="Where the team works">
          <label title="On this computer, in its sandbox"><input type="radio" name="runs-on" checked={runsOn === 'local'} onChange={() => onRunsOn('local')}/> Local</label>
          <label title="In an isolated cloud container; keeps going when you close the app"><input type="radio" name="runs-on" checked={runsOn === 'cloud'} onChange={() => onRunsOn('cloud')}/> Cloud</label>
        </div>}
        {runsOn === 'cloud' && <p className="agent-muted">The team works in an isolated cloud container. You can close the app and follow the work from any device.</p>}
        {localAvailable ? (!view ? <p className="agent-muted">Loading…</p> : folders.length ? <ul className="cap-list">{folders.map(f=><li key={f.id}><span><strong title={f.path}>{lastPart(f.path)}</strong><small>{f.path}</small></span><small>{f.write?'Changes allowed':'Read only'}</small></li>)}</ul> : <p className="agent-muted">Using this project's own folder.</p>) : (!runsOn && <p className="agent-muted">Local folders and GitHub checkouts are available in the desktop app.</p>)}
        <div className="setup-actions">
          {localAvailable && <>
            <FolderMenu className="button" disabled={busy} menuLabel="Add a repository or folder" onPick={(choice) => run((a) => a.addFolder(project.id, choice.id))}><Icon name="plus" size={14}/> Add repository…</FolderMenu>
            {onOpen && <button type="button" className="button" onClick={onOpen}>Computer access</button>}
            {onGithub && <button type="button" className="button" onClick={onGithub}>Connect GitHub</button>}
            {onNetwork && <button type="button" className="button" onClick={onNetwork}>Network storage</button>}
          </>}
        </div>
        {localAvailable && <p className="agent-muted">{folders.length?level+'. ':''}Direct work, commands and Chrome access are requested for individual messages rather than enabled for the whole project.</p>}
      </section>
      {folders.length > 0 && <section className="access-section"><h3>Repository</h3><div className="setup-actions">
        {api.updateProject && <button type="button" className="button" disabled={updating} onClick={update}><Icon name="refresh" size={14}/> {updating ? 'Updating…' : 'Update'}</button>}
        {(release?.workflows || []).slice(0, 1).map(wf=><button key={wf.file} type="button" className="button" disabled={publishing} onClick={()=>void publish(wf)}><Icon name="upload" size={14}/> {publishing?'Starting…':'Publish release'}</button>)}
      </div></section>}
      <section className="access-section"><h3>Agents</h3><ul className="cap-list">{(project.graph?.nodes||[]).map(n=><li key={n.id}><span><strong>{n.name}</strong>{n.role && n.role !== n.name && <small>{n.role}</small>}</span><div className="setup-actions"><button type="button" className="button" onClick={()=>onConfigureAgent?.(n.id)}>Configure</button>{n.role!=='Manager'&&onRemoveAgent&&<button type="button" className="provider-text-link" onClick={async()=>{if(await askConfirm(`Remove ${n.name} from this project?`,{confirm:'Remove',danger:true}))onRemoveAgent(n.id);}}>Remove</button>}</div></li>)}</ul>{onAddAgent&&<button type="button" className="button" onClick={onAddAgent}><Icon name="plus" size={14}/> Add agent</button>}</section>
    </div>
  );
}
