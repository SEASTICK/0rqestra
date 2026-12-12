// The Agents page: agents you name and set up once (role, AI, model, instructions and skills) and then
// place in any project's tree, without opening a project first. The profiles live in the main process
// (main/capabilities/profile-store.ts); a profile's id is the agent's permanent key, so its skills are
// the ones Capabilities assigns to that key. agents-ui.mjs has the rules for linking profiles to trees.
import React, { useEffect, useMemo, useState } from 'react';
import { AgentRunsOn, TryAgent } from './AgentRuntime.jsx';
import { SkillPicker } from './Capabilities.jsx';
import { useHelpToggle } from './HelpToggle.jsx';
import { agentFieldsToSave, agentTarget, runProblem } from './live-chat.mjs';
import { agentWarning } from './chat-agents.mjs';
import { AGENT_ROLES, MAX_INSTRUCTIONS, placements, profileSkillRows, roleChangeImpact, runsOnText, searchProfiles } from './agents-ui.mjs';

const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const ROLE_HINT = {
  Manager: 'Talks with you, decides what the team does and hands work out. A project has one Manager.',
  Planner: 'Turns the Manager’s brief into a plan of tasks.',
  Developer: 'Writes and changes code and pages.',
  Builder: 'Writes and changes the files (the same as a Developer).',
  Researcher: 'Finds, compares and sums up facts and sources.',
  Reviewer: 'Reviews code before it is accepted.',
  Database: 'Designs schemas, queries and migrations.',
  'Code Reviewer': 'Checks other agents’ work before it is accepted.',
  Debugger: 'Finds and fixes what is broken.',
  Tester: 'Checks that the work does what it should.',
  'Security Reviewer': 'Looks for security problems in the work.',
};
const blank = (role = 'Builder') => ({ id: null, name: '', role, agent: null, provider: '', model: '', instructions: '' });

// Skills of one saved agent, through the same skill store and picker as an agent's Capabilities tab.
function ProfileSkills({ profile, Icon, notify }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities : null;
  const [library, setLibrary] = useState([]);
  const [installed, setInstalled] = useState([]);
  const [disabled, setDisabled] = useState([]);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const help = useHelpToggle('agents-skills-help', Icon);
  const load = () => api?.skills(profile.id).then((r) => { setLibrary(r.skills || []); setInstalled(r.installed || []); setDisabled(r.disabled || []); }).catch((e) => notify?.(errorText(e)));
  useEffect(() => { void load(); }, [profile.id]);
  const run = async (fn) => { setBusy(true); try { return await fn(); } catch (e) { notify?.(errorText(e)); return undefined; } finally { setBusy(false); } };
  if (!api) return <p className="agents-muted">Skills work in the installed app.</p>;
  const rows = profileSkillRows(library, installed, disabled);
  const node = { agentKey: profile.id, name: profile.name };
  return <section className="agents-section" aria-labelledby="agents-skills-title">
    <div className="agents-section-head">
      <div className="agents-section-title"><h3 id="agents-skills-title">Skills <span className="agents-count">{installed.length}</span></h3>{help.button}</div>
      <button type="button" className="agents-secondary" aria-expanded={picker} onClick={() => setPicker(!picker)}><Icon name="plus" size={14}/> Add skill</button>
    </div>
    {help.text(<p className="agents-muted">{profile.name} sees a short list of its skills and loads a skill’s full instructions only when a task needs it. Skills never widen a project’s file or tool permissions.</p>)}
    {picker && <SkillPicker api={api} node={node} library={library} installed={[...installed, ...disabled]} busy={busy} run={run} onClose={() => setPicker(false)}
      onAdded={(list, name) => { setInstalled(list); setPicker(false); void load(); notify?.(`${name} is on ${profile.name} in every project that uses it.`); }}/>}
    <ul className="agents-skill-rows" aria-label={`Skills of ${profile.name}`}>
      {rows.map((r) => <li key={r.id} className={r.on ? '' : 'is-off'}>
        <span><strong>{r.name}</strong>{r.description && <small>{r.description}</small>}</span>
        <span className={`agents-pill ${r.on ? 'is-on' : ''}`}>{r.on ? 'On' : 'Off'}</span>
        <button type="button" className="agents-link" disabled={busy} onClick={() => run(async () => { await api.setEnabled(r.id, profile.id, !r.on); await load(); notify?.(r.on ? `${r.name} is off for ${profile.name}. It stays attached.` : `${r.name} is on again for ${profile.name}.`); })}>{r.on ? 'Turn off' : 'Turn on'}<span className="agents-sr"> {r.name}</span></button>
        <button type="button" className="agents-link agents-danger" disabled={busy} onClick={() => run(async () => { await api.unassign(r.id, profile.id); await load(); notify?.(`${r.name} removed from ${profile.name}. Other agents keep it.`); })}>Remove<span className="agents-sr"> {r.name}</span></button>
      </li>)}
      {!rows.length && <li className="agents-empty">No skills yet. Add one, for example a review checklist or an accessibility guide.</li>}
    </ul>
  </section>;
}

function Editor({ profile, profiles, projects, statuses, modelsOff = null, tools, Icon, notify, onTest, onSaved, onDeleted, onDuplicated, onOpenProject, onBack }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.profiles : null;
  const isNew = !profile.id;
  const usedHelp = useHelpToggle('agents-used-help', Icon);
  const [name, setName] = useState(profile.name);
  const [role, setRole] = useState(profile.role);
  const [instructions, setInstructions] = useState(profile.instructions || '');
  const [run, setRun] = useState(() => agentTarget(profile) || { provider: 'none', model: null, effort: null });
  const [impact, setImpact] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const used = isNew ? [] : placements(projects, profile.id);
  const projectsUsing = [...new Map(used.map((u) => [u.projectId, u])).values()];
  const toolStatus = tools.find((t) => t.provider === run.provider);
  const nameClash = profiles.some((p) => p.id !== profile.id && p.name.trim().toLowerCase() === name.trim().toLowerCase());
  const act = async (fn) => { setBusy(true); try { return await fn(); } catch (e) { notify?.(errorText(e)); return undefined; } finally { setBusy(false); } };

  const save = (confirmed = false) => act(async () => {
    if (!api) throw new Error('Saved agents work in the installed app.');
    if (!name.trim()) throw new Error('Give the agent a name.');
    if (run.provider === 'auto' && role !== 'Manager') throw new Error('Only a Manager can be set to Auto. Choose an AI for this agent.');
    if (!isNew && role !== profile.role) {
      const check = roleChangeImpact(projects, profile, role);
      if (check.blocked) { setImpact(check); return; }
      if (check.affected.length && !confirmed) { setImpact(check); return; }
    }
    const fields = agentFieldsToSave(profile.agent ? profile : null, run, toolStatus, role);
    const saved = await api.save({ id: profile.id, name: name.trim(), role, agent: fields.agent, provider: fields.provider || '', model: fields.model || '', instructions });
    setImpact(null);
    onSaved(saved, profile);
    notify?.(isNew ? `${saved.name} is saved. Add it to any project from the tree’s + button${role === 'Manager' ? ' or the Manager’s settings' : ''}.` : projectsUsing.length ? `${saved.name} is updated. ${projectsUsing.length === 1 ? 'Its project uses' : `All ${projectsUsing.length} projects use`} the change from their next request.` : `${saved.name} is updated.`);
  });

  return <form className="agents-editor" onSubmit={(e) => { e.preventDefault(); void save(false); }} aria-labelledby="agents-editor-title">
    <div className="agents-editor-head">
      <button type="button" className="agents-back" onClick={onBack}><Icon name="chevron" size={13} style={{ transform: 'rotate(180deg)' }}/> All agents</button>
      <h2 id="agents-editor-title">{isNew ? 'New agent' : profile.name}</h2>
      {!isNew && <span className="agents-role-chip">{profile.role}</span>}
    </div>
    <div className="agents-fields">
      <label>Name<input maxLength={48} required value={name} placeholder={role === 'Manager' ? 'e.g. Martin' : role === 'Code Reviewer' ? 'e.g. Fresh Eyes' : 'e.g. Frontend Builder'} onChange={(e) => setName(e.target.value)}/>{nameClash && <small className="tone-warn">Another saved agent has this name. Both stay separate.</small>}</label>
      <label>Role<select value={role} onChange={(e) => { setRole(e.target.value); setImpact(null); if (e.target.value !== 'Manager' && run.provider === 'auto') setRun({ provider: 'none', model: null, effort: null }); }}>
        {AGENT_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
      </select><small>{ROLE_HINT[role] || ''}</small></label>
      <AgentRunsOn run={run} onChange={setRun} tools={tools} canAuto={role === 'Manager'} problem={runProblem(run, statuses, profile.agent?.tool === run.provider ? profile.provider : '')} savedName={profile.agent?.tool === run.provider ? profile.provider : ''}/>
      {agentWarning(profile, statuses, modelsOff) && <p className="agent-model-off" role="note">{agentWarning(profile, statuses, modelsOff)}</p>}
      {toolStatus && onTest && <TryAgent run={run} onTest={onTest}/>}
      <label>Custom instructions <span className="optional">Optional</span>
        <textarea rows={6} maxLength={MAX_INSTRUCTIONS} value={instructions} placeholder={role === 'Code Reviewer' ? 'e.g. Read the change as someone new to the code. Flag anything unclear before style issues.' : 'How this agent should work, in every project it is in.'} onChange={(e) => setInstructions(e.target.value)}/>
        <small>{instructions.length}/{MAX_INSTRUCTIONS} · given to {name.trim() || 'this agent'} with every request. They never change a project’s file or tool permissions.</small>
      </label>
    </div>
    {impact && <div className={`agents-impact ${impact.blocked ? 'is-blocked' : ''}`} role="alert">
      {impact.blocked ? <p>{impact.blocked}</p> : <>
        <p><strong>Changing the role to {role} affects {impact.affected.length} {impact.affected.length === 1 ? 'project' : 'projects'}:</strong></p>
        <ul>{impact.affected.map((a) => <li key={a.projectId}><strong>{a.projectName}</strong><ul>{a.problems.map((x, i) => <li key={i}>{x}</li>)}</ul></li>)}</ul>
        <div className="agents-actions"><button type="button" className="agents-primary" disabled={busy} onClick={() => void save(true)}>Change the role in {impact.affected.length === 1 ? 'this project' : `all ${impact.affected.length}`}</button><button type="button" className="agents-secondary" onClick={() => { setRole(profile.role); setImpact(null); }}>Keep {profile.role}</button></div>
      </>}
    </div>}
    <div className="agents-actions">
      <button type="submit" className="agents-primary" disabled={busy || !name.trim()}>{isNew ? 'Save agent' : 'Save changes'}</button>
      {!isNew && <button type="button" className="agents-secondary" disabled={busy} onClick={() => act(async () => { const copy = await api.duplicate(profile.id); onDuplicated(copy); notify?.(`${copy.name} is a separate copy with the same settings and skills.`); })}><Icon name="copy" size={14}/> Duplicate</button>}
      {!isNew && !confirmDelete && <button type="button" className="agents-link agents-danger" onClick={() => setConfirmDelete(true)}>Delete</button>}
    </div>
    {confirmDelete && <div className="agents-impact" role="alert">
      <p>{projectsUsing.length ? `${profile.name} stays in ${projectsUsing.map((u) => u.projectName).join(', ')} with its current settings and skills, as an agent of that project only. Only the saved profile is deleted.` : `Delete ${profile.name}? Its skills stay on this computer.`}</p>
      <div className="agents-actions"><button type="button" className="agents-primary agents-primary-danger" disabled={busy} onClick={() => act(async () => { await api.remove(profile.id); onDeleted(profile); notify?.(`${profile.name} was deleted from your agents.`); })}>Delete saved agent</button><button type="button" className="agents-secondary" onClick={() => setConfirmDelete(false)}>Cancel</button></div>
    </div>}
    {!isNew && <ProfileSkills profile={profile} Icon={Icon} notify={notify}/>}
    {!isNew && <section className="agents-section" aria-labelledby="agents-used-title">
      <div className="agents-section-head"><div className="agents-section-title"><h3 id="agents-used-title">Used in <span className="agents-count">{projectsUsing.length}</span></h3>{usedHelp.button}</div></div>
      {usedHelp.text(<>
        {!projectsUsing.length && <p className="agents-muted">In a project’s team tree, press + on an agent and choose {profile.name}{profile.role === 'Manager' ? ', or open the Manager’s settings and choose it as the Manager' : ''}.</p>}
        <p className="agents-muted">Each project keeps its own place in the tree, connections, priority and project skills for {profile.name}. Removing it from one project leaves the others.</p>
      </>)}
      {projectsUsing.length ? <ul className="agents-used">{projectsUsing.map((u) => <li key={u.projectId}><span><Icon name="tree" size={14}/>{u.projectName}</span><button type="button" className="agents-link" onClick={() => onOpenProject(u.projectId)}>Open tree</button></li>)}</ul>
        : <p className="agents-muted">Not in a project yet.</p>}
    </section>}
  </form>;
}

export function AgentsPage({ profiles, projects, statuses, modelsOff = null, Icon, notify, onTest, onSaved, onDeleted, onOpenProject, onBack, focusId = null }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.profiles : null;
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [selected, setSelected] = useState(focusId);
  const [draft, setDraft] = useState(null);
  useEffect(() => { if (focusId) { setSelected(focusId); setDraft(null); } }, [focusId]);
  const tools = useMemo(() => (statuses || []).filter((t) => t.installed && t.subscription), [statuses]);
  const shown = searchProfiles(profiles, query, role);
  const current = draft || profiles.find((p) => p.id === selected) || null;
  const usedCount = (id) => new Set(placements(projects, id).map((u) => u.projectId)).size;
  const open = (id) => { setDraft(null); setSelected(id); };
  return <div className={`accounts-page agents-page ${current ? 'has-editor' : ''}`}>
    <div className="agents-heading">
      <div><div className="eyebrow">AGENTS</div><h1>Your agents</h1><p>Name and set up an agent once, then use it in any project. Changes reach every project that uses it from its next request.</p></div>
      <div className="agents-heading-actions">{onBack && <button type="button" className="button" onClick={onBack}>Back</button>}<button type="button" className="button primary-button agents-new" disabled={!api} onClick={() => { setSelected(null); setDraft(blank(role || 'Builder')); }}><Icon name="plus" size={15}/> New agent</button></div>
    </div>
    {!api && <p className="agents-muted">Saved agents work in the installed app.</p>}
    <div className="agents-body">
      <aside className="agents-list-pane" aria-label="Saved agents">
        <div className="agents-filters">
          <input type="search" className="agents-search" aria-label="Search agents" placeholder="Search agents" value={query} onChange={(e) => setQuery(e.target.value)}/>
          <select aria-label="Filter by role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">All roles</option>
            {AGENT_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <ul className="agents-list">
          {shown.map((p) => { const n = usedCount(p.id); return <li key={p.id}>
            <button type="button" className={`agents-item ${current?.id === p.id ? 'is-active' : ''}`} aria-current={current?.id === p.id ? 'true' : undefined} onClick={() => open(p.id)}>
              <span className="agents-avatar" aria-hidden="true">{(p.name || '?').trim()[0]?.toUpperCase()}</span>
              <span className="agents-item-main"><strong>{p.name}</strong><small>{p.role} · {runsOnText(p)}</small>{agentWarning(p, statuses, modelsOff) && <small className="agent-model-off">{agentWarning(p, statuses, modelsOff)}</small>}</span>
              <span className="agents-item-used">{n ? `${n} ${n === 1 ? 'project' : 'projects'}` : 'Not used'}</span>
            </button>
          </li>; })}
          {!shown.length && <li className="agents-empty">{profiles.length ? 'No agent matches.' : 'No saved agents yet. Make one with New agent, or save an agent from a project’s tree (its settings → Save to Agents).'}</li>}
        </ul>
      </aside>
      <div className="agents-detail">
        {current ? <Editor key={current.id || 'new'} profile={current} profiles={profiles} projects={projects} statuses={statuses} modelsOff={modelsOff} tools={tools} Icon={Icon} notify={notify} onTest={onTest}
          onSaved={(saved, before) => { setDraft(null); setSelected(saved.id); onSaved(saved, before); }}
          onDuplicated={(copy) => { onSaved(copy, null); open(copy.id); }}
          onDeleted={(p) => { setSelected(null); onDeleted(p); }}
          onOpenProject={onOpenProject} onBack={() => { setDraft(null); setSelected(null); }}/>
          : <div className="agents-placeholder"><Icon name="robot" size={40}/></div>}
      </div>
    </div>
  </div>;
}
