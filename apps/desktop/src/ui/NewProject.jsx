// New project, step by step (Next / Back, Create on the last step): a name, where the files live, the
// repository, friends and team, then a summary and Create with progress per step. It is a new front for what
// already exists (folders, 0rqestra Cloud and your own server through main/workspace and main/teams, GitHub
// through gh in main/github), plus creating a repository. The rules are in new-project.mjs.
// "Add repository" on an existing project opens the same repository step (mode "repo").
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { connectFirst } from './flavor-ui.mjs';
import { FolderMenu } from './FolderMenu.jsx';
import { filterRepos } from './github-repos.mjs';
import { NEW_STATE, PLATFORMS, PROJECT_TYPES, REPO_ONLY_STEPS, STEPS, canGoNext, createPlan, drive, moveChoice, quickChoices, quickProblem, quickState, repoChoices, repoNameFrom, repoNameProblem, retryFailed, runOutcome, skipFailed, startRun, stepProblem, storageChoices, summary, syncNote, togglePlatform, projectConfig, infrastructureSummary } from './new-project.mjs';

const errorText = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// A group of cards to choose one from: arrow keys move the choice, unavailable cards stay visible with the reason.
function Cards({ label, choices, value, onChange, Icon, renderExtra }) {
  return <div className="project-kind project-kind-workspace wizard-cards" role="radiogroup" aria-label={label} onKeyDown={(e) => { const next = moveChoice(choices, value, e.key); if (next !== value) { e.preventDefault(); onChange(next); setTimeout(() => e.currentTarget.querySelector(`[data-choice="${next}"]`)?.focus(), 0); } }}>
    {choices.map((c) => <div key={c.id} className="wizard-card-wrap">
      <button type="button" role="radio" data-choice={c.id} aria-checked={value === c.id} aria-disabled={!c.available} tabIndex={value === c.id || (!value && c.available && c === choices.find((x) => x.available)) ? 0 : -1} className={`${value === c.id ? 'is-on' : ''} ${c.available ? '' : 'is-off'}`} onClick={() => c.available && onChange(c.id)}>
        <strong><Icon name={c.icon} size={15}/>{c.label}</strong>
        <small>{c.available ? c.detail : c.reason}</small>
      </button>
      {renderExtra?.(c)}
    </div>)}
  </div>;
}

function useGithub(enabled) {
  const api = typeof window !== 'undefined' ? window.orqestra?.access?.github : null;
  const [status, setStatus] = useState(null);
  const [waiting, setWaiting] = useState(null);
  const load = () => (api ? api.status().then((s) => { setStatus(s || { installed: false, signedIn: false }); return s; }).catch(() => { setStatus({ installed: false, signedIn: false }); return null; }) : (setStatus({ installed: false, signedIn: false }), Promise.resolve(null)));
  useEffect(() => { if (enabled) void load(); }, [enabled]);
  useEffect(() => {
    if (!waiting) return undefined;
    const t = setInterval(async () => { const s = await load(); if (s?.signedIn || (waiting === 'install' && s?.installed)) setWaiting(null); }, 3000);
    return () => clearInterval(t);
  }, [waiting]);
  // The existing GitHub setup: gh's own installer or sign-in in a terminal window, then checked again by itself.
  const fix = async (kind) => { try { await api?.openTerminal(kind); } catch { /* the window says what to run */ } setWaiting(kind); };
  return { api, status, waiting, fix, load };
}

export function NewProjectWizard({ mode = 'new', project = null, web = false, commercial = false, teamsStatus = null, teamReady = false, Icon, onSignIn, onBegin, onStorage, onTeam, onFinish, onClose }) {
  const repoOnly = mode === 'repo';
  const steps = repoOnly ? REPO_ONLY_STEPS : STEPS;
  const [index, setIndex] = useState(0);
  // New project: one step, a name. "Advanced options" opens the full steps, with the safe choices already picked.
  const [advanced, setAdvanced] = useState(false);
  const quick = !repoOnly && !advanced;
  const [s, setS] = useState(() => (repoOnly ? { ...NEW_STATE, name: project?.name || '', storage: 'local', repoName: repoNameFrom(project?.name) } : quickState()));
  const set = (patch) => setS((x) => ({ ...x, ...patch }));
  const step = steps[index];
  const access = typeof window !== 'undefined' ? window.orqestra?.access : null;
  const gh = useGithub(!web && (step.id === 'repo' || repoOnly));
  const [owners, setOwners] = useState(null);
  const [repos, setRepos] = useState(null);
  const [query, setQuery] = useState('');
  const [defaultPath, setDefaultPath] = useState(null);
  const [run, setRun] = useState(null);
  const pid = useRef(project?.id || null);
  const created = useRef(null);
  const heading = useRef(null);
  const ctx = { teams: teamsStatus, github: gh.status, repoOnly, defaultPath, web };

  // A new project's id exists from the start, so its default folder can be shown with its full path.
  useEffect(() => {
    if (!pid.current) pid.current = crypto.randomUUID();
    access?.defaultFolder?.(pid.current).then((f) => setDefaultPath(f?.path || null)).catch(() => {});
    // Add repository: is the project's folder already a checkout?
    if (repoOnly) access?.github?.detectCheckout?.(pid.current).then((c) => { if (c?.isRepo) set({ folder: { path: null, git: true, repo: c.fullName } }); }).catch(() => {});
  }, []);
  useEffect(() => { heading.current?.focus(); }, [index]);
  useEffect(() => { if (gh.status?.signedIn && !owners) gh.api?.owners().then((o) => { setOwners(o); setS((x) => (x.owner ? x : { ...x, owner: o[0]?.login || null })); }).catch(() => setOwners([])); }, [gh.status?.signedIn]);
  useEffect(() => { if (s.repo === 'existing' && !s.folder?.repo && gh.status?.signedIn && !repos) gh.api?.repos().then(setRepos).catch(() => setRepos([])); }, [s.repo, gh.status?.signedIn]);
  // The repository name follows the project's name until it is edited.
  useEffect(() => { if (!s.repoNameTouched && !repoOnly) set({ repoName: repoNameFrom(s.name) }); }, [s.name]);
  // Is the name free? Asked again, a moment after typing stops.
  useEffect(() => {
    if (s.repo !== 'new-github' || !s.owner || repoNameProblem(s.repoName) || !gh.api) return undefined;
    set({ nameFree: null });
    let live = true;
    const t = setTimeout(() => gh.api.nameFree(s.owner, s.repoName).then((free) => { if (live) set({ nameFree: free }); }).catch(() => { if (live) set({ nameFree: null }); }), 400);
    return () => { live = false; clearTimeout(t); };
  }, [s.repo, s.owner, s.repoName]);

  const problem = step.id === 'create' ? null : stepProblem(step.id, s, ctx);
  const next = () => { if (canGoNext(steps, index, s, ctx)) setIndex(index + 1); };
  const back = () => setIndex(Math.max(0, index - 1));
  const plan = useMemo(() => createPlan(s, ctx), [s, repoOnly]);

  // Create: one step at a time, in order; a failure stops and offers Retry or Continue without it.
  const exec = async (st) => {
    const id = pid.current;
    const github = access?.github;
    if (st.id === 'folder') { if (s.folder?.id) await access.setupFolder(id, s.folder.id); else await access.defaultFolder(id, true); return null; }
    if (st.id === 'storage') { await onStorage(id, s); return null; }
    if (st.id === 'repo') {
      if (s.repo === 'new-github') { created.current = await github.createEmpty(s.owner, s.repoName, s.visibility, s.description); return created.current.url; }
      if (s.repo === 'existing' && s.existing?.kind === 'remote') { const r = await github.useRemote(id); return r.remote; }
      if (s.repo === 'existing') { const r = await github.clone(id, s.existing.fullName); return r?.folder || null; }
      if (s.repo === 'local-git') { const r = await github.gitInit(id); return r.created ? r.folder : 'The folder already had version history.'; }
    }
    if (st.id === 'push') { const r = await github.firstPush(id, created.current?.fullName || `${s.owner}/${s.repoName}`); return `Pushed ${r.branch} to ${r.url}`; }
    if (st.id === 'team') { onTeam(id); return null; }
    if (st.id === 'invites') return 'The invite dialog opens when you continue.';
    return null;
  };
  const go = async (start) => {
    const current = await drive(start, exec, setRun);
    if (current.done) onFinish(pid.current, { invite: s.invite, outcome: runOutcome(current), state: s });
  };
  const create = () => {
    if (!repoOnly) onBegin(pid.current, s);
    void go(startRun(plan));
  };

  const openAdvanced = () => { setIndex(0); setAdvanced(true); };
  const shownRepos = useMemo(() => filterRepos(repos, query), [repos, query]);
  const storage = storageChoices({ teams: teamsStatus, web });
  const repoCards = repoChoices({ github: gh.status, storage: s.storage || 'local', folder: s.folder, web });
  const ghFixButton = (c) => !c.available && c.fix ? <div className="wizard-fix"><button type="button" className="button" disabled={gh.waiting === c.fix} onClick={() => gh.fix(c.fix)}>{gh.waiting === c.fix ? (c.fix === 'install' ? 'Waiting for the install…' : 'Waiting for the sign-in…') : c.fix === 'install' ? 'Install GitHub CLI' : 'Sign in to GitHub'}</button><button type="button" className="provider-text-link" onClick={gh.load}>Check again</button></div> : null;

  // Type and platforms: asked with the name. Neither limits what can be built later.
  const kind = <>
    <label>Project type <span className="optional">Optional</span><select value={s.type} onChange={(e) => set({ type: e.target.value })}><option value="">Not sure yet</option>{Object.entries(PROJECT_TYPES).map(([id, type]) => <option key={id} value={id}>{type.label}</option>)}</select></label>
    <fieldset className="wizard-platforms"><legend>Platforms</legend>{Object.entries(PLATFORMS).map(([id, label]) => <label key={id}><input type="checkbox" checked={s.platforms.includes(id)} onChange={() => set({ platforms: togglePlatform(s.platforms, id) })}/> {label}</label>)}</fieldset>
    {s.type && <p className="wizard-gets">{infrastructureSummary(projectConfig(s)).join(' ')}</p>}
  </>;

  if (run) {
    const failed = run.steps.find((x) => x.status === 'failed');
    return <div className="new-project-wizard" aria-live="polite">
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="folder" size={21}/></span></div>
      <h2 id="dialog-title" tabIndex={-1} ref={heading}>{failed ? 'One step did not work' : run.done ? 'Done' : repoOnly ? 'Adding the repository…' : 'Creating the project…'}</h2>
      <ol className="wizard-progress">
        {run.steps.map((x) => <li key={x.id} className={`is-${x.status}`}>
          <span className="wizard-progress-mark" aria-hidden="true">{x.status === 'done' ? '✓' : x.status === 'failed' ? '!' : x.status === 'running' ? <span className="setup-spinner"/> : x.status === 'skipped' ? '–' : ''}</span>
          <span><strong>{x.label}</strong><small>{x.status === 'running' ? 'Working…' : x.status === 'pending' ? 'Waiting' : x.status === 'skipped' ? (x.message || 'Skipped') : x.message || (x.status === 'done' ? 'Done' : '')}</small></span>
        </li>)}
      </ol>
      {failed && <div className="setup-error" role="alert"><span>“{failed.label}” failed. Everything before it is kept{repoOnly ? '' : ': the project exists'}. Retry it, or continue without it.</span></div>}
      <div className="dialog-footer">
        {failed && <button className="button" type="button" onClick={() => void go(skipFailed(run))}>Continue without it</button>}
        {failed && <button className="button primary-button" type="button" onClick={() => void go(retryFailed(run))}>Retry</button>}
      </div>
    </div>;
  }

  if (quick) {
    const bad = quickProblem(s);
    return <form className="new-project-wizard new-project-quick" onSubmit={(e) => { e.preventDefault(); if (!bad) create(); }}>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="folder" size={21}/></span><button className="icon-button" type="button" aria-label="Close new project" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title" tabIndex={-1} ref={heading}>Room for your next idea.</h2>
      <div className="form-fields">
        <label>Project name<input value={s.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Padel booking" maxLength={50} required autoFocus/></label>
        <label>Short description <span className="optional">Optional</span><input value={s.description} onChange={(e) => set({ description: e.target.value })} placeholder="What it is, in a sentence" maxLength={200}/></label>
        {kind}
      </div>
      <button type="button" className="quick-options" onClick={openAdvanced} title="Change where the files are saved, connect GitHub or add teammates. You can also do it later from the project’s ⋯ menu.">
        <span className="quick-options-icon"><Icon name="settings" size={16}/></span>
        <span className="quick-options-text"><strong>Advanced options</strong><small>{quickChoices(web, teamsStatus === 'signed_in')}</small></span>
        <Icon name="chevron" size={15} className="quick-options-chevron"/>
      </button>
      <div className="dialog-footer">
        <button className="button" type="button" onClick={onClose}>Cancel</button>
        <button className="button primary-button" type="submit" disabled={Boolean(bad)}>Create project</button>
      </div>
    </form>;
  }

  return <form className="new-project-wizard" onSubmit={(e) => { e.preventDefault(); if (step.id === 'create') create(); else next(); }}>
    <div className="dialog-heading"><span className="dialog-icon"><Icon name="folder" size={21}/></span><button className="icon-button" type="button" aria-label={repoOnly ? 'Close Add repository' : 'Close new project'} onClick={onClose}><Icon name="close"/></button></div>
    <ol className="wizard-steps" aria-label="Steps">{steps.map((x, i) => <li key={x.id} className={i === index ? 'is-current' : i < index ? 'is-done' : ''} aria-current={i === index ? 'step' : undefined} title={x.short ? x.title : undefined}><span>{i < index ? '✓' : i + 1}</span>{x.short || x.title}</li>)}</ol>
    <h2 id="dialog-title" tabIndex={-1} ref={heading}>{repoOnly && step.id === 'repo' ? `Add a repository to ${project?.name}` : step.id === 'name' ? 'Room for your next idea.' : step.title}</h2>

    {step.id === 'name' && <div className="form-fields">
      <label>Project name<input value={s.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Padel booking" maxLength={50} required autoFocus/></label>
      <label>Short description <span className="optional">Optional</span><input value={s.description} onChange={(e) => set({ description: e.target.value })} placeholder="What it is, in a sentence" maxLength={200}/></label>
      {kind}
    </div>}

    {step.id === 'storage' && <div className="form-fields">
      <Cards label="Where your work is saved" choices={storage} value={s.storage} onChange={(v) => set({ storage: v, ...(v !== 'local' ? { folder: null } : {}) })} Icon={Icon} renderExtra={(c) => (!c.available && c.signIn ? <div className="wizard-fix"><button type="button" className="button" onClick={onSignIn}>Sign in</button></div> : null)}/>
      {s.storage === 'local' && !web && <div className="wizard-folder">
        <span><small>Saved in</small><code title={s.folder?.path || defaultPath || ''}>{s.folder?.path || defaultPath || 'Orqestra’s projects folder'}</code>{s.folder?.git && <em>GitHub project{s.folder.repo ? ` ${s.folder.repo}` : ''}</em>}</span>
        <FolderMenu className="button" menuLabel="Choose the project's folder" onPick={(choice) => set({ folder: choice, ...(s.repo === 'new-github' && choice.repo ? { repo: null } : {}), existing: null })}>Change folder…</FolderMenu>
        {s.folder && <button type="button" className="provider-text-link" onClick={() => set({ folder: null, existing: null })}>Use the default</button>}
      </div>}
      {s.storage === 'server' && <label>Workspace server<input value={s.endpoint} onChange={(e) => set({ endpoint: e.target.value })} placeholder="https://workspace.example.com" maxLength={200}/></label>}
      {(s.storage === 'cloud' || s.storage === 'server') && <p className="agent-muted">You become the project's owner. Only you, and admins you authorize, can change where its files live. Teammates you add join it automatically.</p>}
    </div>}

    {step.id === 'repo' && <div className="form-fields">
      <Cards label="Repository" choices={repoCards} value={s.repo} onChange={(v) => set({ repo: v, existing: v === 'existing' && s.folder?.repo ? { kind: 'remote', fullName: s.folder.repo } : null })} Icon={Icon} renderExtra={ghFixButton}/>
      {syncNote(s.storage) && <p className="agent-muted wizard-note">{syncNote(s.storage)}</p>}
      {s.repo === 'new-github' && <div className="wizard-repo-form">
        <div className="field-row">
          <label>Account or organization<select value={s.owner || ''} onChange={(e) => set({ owner: e.target.value })} disabled={!owners}>{!owners && <option value="">Loading…</option>}{(owners || []).map((o) => <option key={o.login} value={o.login}>{o.login}{o.kind === 'org' ? ' (organization)' : ' (you)'}</option>)}</select></label>
          <label>Repository name<input value={s.repoName} onChange={(e) => set({ repoName: e.target.value.trim(), repoNameTouched: true })} maxLength={100} spellCheck={false} aria-invalid={Boolean(repoNameProblem(s.repoName)) || s.nameFree === false}/></label>
        </div>
        <p className={`wizard-name-check ${s.nameFree === false || repoNameProblem(s.repoName) ? 'is-bad' : s.nameFree ? 'is-ok' : ''}`} role="status">{repoNameProblem(s.repoName) || (s.nameFree === true ? `✓ github.com/${s.owner}/${s.repoName} is free` : s.nameFree === false ? `${s.owner}/${s.repoName} already exists. Choose another name.` : s.owner ? 'Checking the name…' : '')}</p>
        <div className="wizard-visibility" role="radiogroup" aria-label="Visibility (choose one)">
          {[['private', 'Private', 'Only you and people you add can see it.'], ['public', 'Public', 'Anyone on the internet can see it.']].map(([v, l, d]) => <label key={v} className={`folder-option ${s.visibility === v ? 'is-on' : ''}`}><input type="radio" name="visibility" value={v} checked={s.visibility === v} onChange={() => set({ visibility: v })}/><span><strong>{l}</strong><small>{d}</small></span></label>)}
        </div>
      </div>}
      {s.repo === 'existing' && s.folder?.repo && <p className="agent-muted">The folder is a checkout of <strong>{s.folder.repo}</strong>; it becomes the project’s repository as it is.</p>}
      {s.repo === 'existing' && !s.folder?.repo && <div className="wizard-repo-list">
        <input className="github-search" type="search" placeholder="Search repositories" aria-label="Search repositories" value={query} onChange={(e) => setQuery(e.target.value)}/>
        {!repos ? <p className="agent-muted">Loading…</p> : <ul className="github-list" role="listbox" aria-label="Your repositories">
          {shownRepos.length === 0 && <li className="agent-muted github-empty">{repos.length ? 'No repository matches.' : 'No repositories found for this account.'}</li>}
          {shownRepos.slice(0, 60).map((r) => <li key={r.fullName}><button type="button" role="option" aria-selected={s.existing?.fullName === r.fullName} className={s.existing?.fullName === r.fullName ? 'is-on' : ''} onClick={() => set({ existing: { kind: 'clone', fullName: r.fullName } })}><span className="github-repo"><strong>{r.fullName}</strong>{r.private && <em>Private</em>}<small>{r.description}</small></span><span className="github-go">{s.existing?.fullName === r.fullName ? '✓ Chosen' : 'Choose'}</span></button></li>)}
        </ul>}
      </div>}
    </div>}

    {step.id === 'team' && <div className="form-fields">
      <label className="folder-option"><input type="checkbox" checked={s.invite} disabled={teamsStatus !== 'signed_in'} onChange={(e) => set({ invite: e.target.checked })}/><span><strong>Add a teammate</strong><small>{teamsStatus === 'signed_in' ? 'The invite dialog opens when the project is ready: choose friends and what they may do.' : 'Sign in to your Orqestra account to add a teammate. You can do it later from the project’s ⋯ menu → Add a teammate.'}</small></span></label>
      <div className="wizard-visibility" role="radiogroup" aria-label="Starting team">
        <label className={`folder-option ${s.team === 'none' ? 'is-on' : ''}`}><input type="radio" name="team" checked={s.team === 'none'} onChange={() => set({ team: 'none' })}/><span><strong>Just the Manager</strong><small>Chat with the Manager; add a team any time.</small></span></label>
        <label className={`folder-option ${s.team === 'starter' ? 'is-on' : ''} ${teamReady ? '' : 'is-off'}`}><input type="radio" name="team" disabled={!teamReady} checked={s.team === 'starter'} onChange={() => set({ team: 'starter' })}/><span><strong>A starting team</strong><small>{teamReady ? `A Planner, two Builders and a Reviewer on ${commercial ? 'Orqestra AI' : 'your connected AIs'}.` : connectFirst(commercial)}</small></span></label>
      </div>
      <p className="agent-muted">Optional: press Next to skip.</p>
    </div>}

    {step.id === 'create' && <div className="form-fields">
      <dl className="wizard-summary">{summary(s, ctx).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {s.repo === 'new-github' && <p className="agent-muted">Nothing is created on GitHub until you press {repoOnly ? 'Add repository' : 'Create'}.</p>}
    </div>}

    {problem && step.id !== 'name' && <p className="agent-muted wizard-problem" role="status">{problem}</p>}
    <div className="dialog-footer">
      {index > 0 ? <button className="button" type="button" onClick={back}>Back</button> : <button className="button" type="button" onClick={onClose}>Cancel</button>}
      {step.id === 'create'
        ? <button className="button primary-button" type="submit">{repoOnly ? 'Add repository' : 'Create'}</button>
        : <button className="button primary-button" type="submit" disabled={Boolean(problem)} aria-describedby={problem ? undefined : undefined}>Next</button>}
    </div>
  </form>;
}
