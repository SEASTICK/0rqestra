// Add AI: one screen to connect any supported provider or your own LLM, then choose it for any agent.
// Subscription tools (Claude Code, Codex, Antigravity) keep their guided sign-in (AccountsSetup.jsx, shown
// below the picker). API providers and custom endpoints are saved by the main process (main/connections):
// the key goes there once and never comes back to this window.
import React, { useEffect, useMemo, useState } from 'react';
import { BILLING_TEXT, agentsUsing, cliLine, draftFor, draftProblem, platformText, removeQuestion, roleChips, savePayload, testLine, useTargets, vendorTile } from './add-ai-ui.mjs';

const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function Roles({ roles }) {
  return <ul className="addai-roles" aria-label="What it can do">{roleChips(roles).map((r) => <li key={r.id} className={r.on ? 'is-on' : 'is-off'} title={r.on ? r.label : `${r.label}: not with this connection`}>{r.on ? '✓' : '–'} {r.label}</li>)}</ul>;
}

function UseFor({ id, nodes, onUseForManager, onUseForAgent }) {
  const [choice, setChoice] = useState('');
  const targets = useTargets(nodes);
  if (!targets.length) return null;
  return (
    <div className="addai-use">
      <select aria-label="Choose an agent" value={choice} onChange={(e) => setChoice(e.target.value)}>
        <option value="">Use for…</option>
        {targets.map((n) => <option key={n.id} value={n.id}>{n.role === 'Manager' ? `Manager (${n.name})` : `${n.name} (${n.role})`}</option>)}
      </select>
      <button type="button" className="button" disabled={!choice} onClick={() => {
        const node = targets.find((n) => n.id === choice);
        if (!node) return;
        if (node.role === 'Manager') onUseForManager?.(id); else onUseForAgent?.(node.id, id);
        setChoice('');
      }}>Use</button>
    </div>
  );
}

function ConnectionForm({ vendor, method, initial, api, notify, onSaved, onCancel }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState('');
  const [found, setFound] = useState(null);
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const problem = draftProblem(draft, method);
  const custom = method.kind === 'custom';
  const discover = async () => {
    setBusy('discover');
    try {
      const result = await api.discover({ ...(draft.id ? { id: draft.id } : { method: draft.method }), baseUrl: draft.baseUrl.trim(), ...(draft.key.trim() ? { key: draft.key.trim() } : {}) });
      setFound(result);
      if (result.models?.length) set({ models: result.models, model: draft.model && result.models.includes(draft.model) ? draft.model : result.models[0] });
    } catch (error) { setFound({ models: [], problem: message(error) }); } finally { setBusy(''); }
  };
  const save = async (andTest) => {
    setBusy(andTest ? 'test' : 'save');
    try {
      const saved = await api.save(savePayload(draft));
      let test = null;
      if (andTest) test = await api.test(saved.id);
      onSaved(saved, test);
    } catch (error) { notify?.(message(error)); } finally { setBusy(''); }
  };
  // A local server (the Ollama preset) is asked for its models as soon as the form opens.
  useEffect(() => { if (custom && !draft.id && /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(draft.baseUrl)) void discover(); }, []);
  const models = [...new Set([...(draft.models || []), ...(method.models || [])])];
  return (
    <form className="addai-form" onSubmit={(e) => { e.preventDefault(); if (!problem) void save(true); }}>
      <h3>{draft.id ? `Edit ${initial.name}` : `${vendor.name}: ${method.label}`}</h3>
      <p className={`addai-billing billing-${method.billing}`}>{method.kind === 'api' ? `Billed separately: ${vendor.name} charges this key per use, outside your Claude or ChatGPT subscription.` : 'A key is optional. A server on another computer may bill you by its own rules.'}</p>
      <label>Name<input maxLength={48} value={draft.name} placeholder="e.g. Office Llama" onChange={(e) => set({ name: e.target.value })}/></label>
      {method.baseUrls?.length ? (
        <label>Endpoint<select value={draft.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })}>{method.baseUrls.map((b) => <option key={b.url} value={b.url}>{b.label} · {b.url}</option>)}</select></label>
      ) : (
        <label>Base URL<input value={draft.baseUrl} readOnly={!custom} placeholder="http://localhost:11434/v1" onChange={(e) => set({ baseUrl: e.target.value })}/>{!custom && <small>{vendor.name}'s official endpoint.</small>}</label>
      )}
      <label>{method.keyRequired ? 'API key' : 'API key (optional)'}
        <input type="password" autoComplete="off" spellCheck={false} value={draft.key} placeholder={draft.hasKey && !draft.removeKey ? 'Saved · leave empty to keep it' : 'Paste the key'} onChange={(e) => set({ key: e.target.value, removeKey: false })}/>
        <small>Kept encrypted by your operating system on this computer. Never shown again, never in projects, logs or shared projects.</small>
        {draft.hasKey && !method.keyRequired && <span className="addai-inline"><input type="checkbox" checked={draft.removeKey} onChange={(e) => set({ removeKey: e.target.checked, key: '' })}/> Remove the saved key</span>}
      </label>
      <label>Model
        <input list={`models-${method.id}`} value={draft.model} placeholder={method.modelHint || 'model id'} onChange={(e) => set({ model: e.target.value })}/>
        <datalist id={`models-${method.id}`}>{models.map((m) => <option key={m} value={m}/>)}</datalist>
        <span className="addai-inline"><button type="button" className="button" disabled={busy !== '' || !/^https?:\/\//.test(draft.baseUrl)} onClick={discover}>{busy === 'discover' ? 'Looking…' : 'Find models'}</button>
          {found && <small>{found.problem || `${found.models.length} found. Pick one or type another id.`}</small>}</span>
      </label>
      {problem && <p className="addai-problem" role="status">{problem}</p>}
      <div className="addai-form-actions">
        <button type="button" className="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="button" disabled={Boolean(problem) || busy !== ''} onClick={() => save(false)}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        <button type="submit" className="button primary-button" disabled={Boolean(problem) || busy !== ''}>{busy === 'test' ? 'Checking…' : 'Save and check connection'}</button>
      </div>
    </form>
  );
}

function ConnectionCard({ c, api, now, notify, nodes, projects, chatTool, onUseForManager, onUseForAgent, onEdit, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState(null);
  const line = testLine(c.lastTest, now);
  const test = async () => {
    setBusy(true);
    try { const r = await api.test(c.id); setAnswer(r.ok ? r.text : null); notify?.(r.ok ? `${c.name} answered.` : r.message); await onChanged(); } catch (error) { notify?.(message(error)); } finally { setBusy(false); }
  };
  const remove = async () => {
    const using = agentsUsing(projects, c.id, chatTool);
    if (!window.confirm(removeQuestion(c, using))) return;
    try { await api.remove(c.id); notify?.(using.length ? `${c.name} removed. Reconfigure: ${using.map((a) => a.name).join(', ')}.` : `${c.name} removed.`); await onChanged(); } catch (error) { notify?.(message(error)); }
  };
  return (
    <article className="addai-card" id={`connection-${c.id}`}>
      <header><span className={`provider-dot provider-${c.vendor}`}/><div><strong>{c.name}</strong><small>{c.vendorName} · {c.methodLabel}</small></div></header>
      <dl>
        <div><dt>Model</dt><dd>{c.model}</dd></div>
        <div><dt>Billing</dt><dd>{BILLING_TEXT[c.billing]}</dd></div>
        <div><dt>Status</dt><dd className={`tone-${line.tone}`}>{line.text}</dd></div>
      </dl>
      <Roles roles={c.roles}/>
      {answer && <p className="addai-answer">“{answer}”</p>}
      <div className="addai-card-actions">
        <button type="button" className="button" disabled={busy} onClick={test}>{busy ? 'Checking…' : 'Check connection'}</button>
        <button type="button" className="button" onClick={() => onEdit(c)}>Edit</button>
        <button type="button" className="button danger" onClick={remove}>Remove</button>
        <UseFor id={c.id} nodes={nodes} onUseForManager={onUseForManager} onUseForAgent={onUseForAgent}/>
      </div>
    </article>
  );
}

export function AddAIPage({ statuses = [], projects = [], nodes = [], chatTool = null, notify, onChanged, onUseForManager, onUseForAgent, onBack, backLabel = null, children }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.connections : null;
  const [catalog, setCatalog] = useState([]);
  const [connections, setConnections] = useState([]);
  const [picked, setPicked] = useState(null);
  const [form, setForm] = useState(null);
  const [now, setNow] = useState(Date.now());
  const load = async () => {
    if (!api) return;
    try {
      const [cat, list] = await Promise.all([catalog.length ? null : api.catalog(), api.list()]);
      if (cat) setCatalog(cat.catalog || []);
      setConnections(Array.isArray(list) ? list : []);
      setNow(Date.now());
    } catch (error) { notify?.(message(error)); }
  };
  useEffect(() => { void load(); }, []);
  const changed = async () => { await load(); await onChanged?.(); };
  const vendor = catalog.find((v) => v.id === picked) || null;
  const tiles = useMemo(() => catalog.map((v) => vendorTile(v, statuses, connections)), [catalog, statuses, connections]);
  const openCli = (tool) => document.getElementById(`account-${tool}`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  const edit = (c) => {
    const v = catalog.find((x) => x.id === c.vendor);
    const m = v?.methods.find((x) => x.id === c.method);
    if (v && m) { setPicked(v.id); setForm({ vendor: v, method: m, initial: draftFor(v, m, c) }); }
  };
  return (
    <section className="accounts-page addai-page" aria-label="Add AI">
      <div className="accounts-heading">
        <div>
          <div className="eyebrow">ADD AI</div>
          <h1>Add AI<span className="account-heading-dot">.</span></h1>
          <p>Connect a provider or your own model, then choose it for the Manager or any agent. Subscriptions sign in through the providers' own tools. API keys are billed separately by the provider, per use.</p>
        </div>
        <div className="accounts-actions"><button className={`button${backLabel ? ' primary-button' : ''}`} onClick={onBack}>{backLabel || 'Back'}</button></div>
      </div>

      {!api && <div className="simulated-notice" role="note"><strong>Preview</strong><h2>Connections work in the installed app.</h2></div>}

      {connections.length > 0 && <>
        <h2 className="addai-section">Your connections</h2>
        <div className="addai-cards">{connections.map((c) => <ConnectionCard key={c.id} c={c} api={api} now={now} notify={notify} nodes={nodes} projects={projects} chatTool={chatTool} onUseForManager={onUseForManager} onUseForAgent={onUseForAgent} onEdit={edit} onChanged={changed}/>)}</div>
      </>}

      <h2 className="addai-section">Choose a provider</h2>
      <div className="addai-vendors" role="list">
        {tiles.map((t) => (
          <button key={t.id} role="listitem" type="button" className={`addai-vendor ${picked === t.id ? 'is-picked' : ''} ${t.available ? '' : 'is-unavailable'} ${t.connected ? 'is-connected' : ''}`} aria-pressed={picked === t.id} onClick={() => { setPicked(t.id); setForm(null); }}>
            <strong>{t.name}</strong><span>{t.product}</span><small>{t.line}</small>
          </button>
        ))}
      </div>

      {vendor && (
        <div className="addai-methods" aria-label={`${vendor.name} connection methods`}>
          {vendor.methods.map((m) => {
            const cli = m.kind === 'cli' && m.supported ? statuses.find((s) => s.provider === m.tool) : null;
            const state = m.kind === 'cli' && m.supported ? cliLine(cli) : null;
            return (
              <div key={m.id} className={`addai-method ${m.supported ? '' : 'is-unavailable'}`}>
                <div className="addai-method-head">
                  <div><strong>{m.label}</strong><small>{m.supported ? `${BILLING_TEXT[m.billing]} · ${platformText(m)}` : 'Not available in 0rqestra yet'}</small></div>
                  {m.supported ? (m.kind === 'cli'
                    ? <span className="addai-inline"><span className={`tone-${state.tone}`}>{state.text}</span><button type="button" className="button" onClick={() => openCli(m.tool)}>{cli?.subscription ? 'Check connection' : 'Set up'}</button></span>
                    : <button type="button" className="button primary-button" onClick={() => setForm({ vendor, method: m, initial: draftFor(vendor, m) })}>Connect</button>)
                    : null}
                </div>
                <p>{m.note} <a href={m.docs} onClick={(e) => { e.preventDefault(); void window.orqestra?.chat?.openLink?.(m.docs); }}>Official docs</a></p>
                {m.supported && <Roles roles={m.roles}/>}
              </div>
            );
          })}
        </div>
      )}

      {form && <ConnectionForm key={`${form.method.id}:${form.initial.id || 'new'}`} vendor={form.vendor} method={form.method} initial={form.initial} api={api} notify={notify} onCancel={() => setForm(null)} onSaved={async (saved, test) => {
        setForm(null);
        notify?.(test ? (test.ok ? `${saved.name} is connected. Choose it for an agent with Use for.` : `${saved.name} was saved, but the check failed: ${test.message}`) : `${saved.name} saved.`);
        await changed();
        setTimeout(() => document.getElementById(`connection-${saved.id}`)?.scrollIntoView?.({ block: 'center' }), 50);
      }}/>}

      <h2 className="addai-section">Subscription tools</h2>
      {children}
    </section>
  );
}
