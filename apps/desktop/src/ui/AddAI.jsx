// AI & Billing: how Orqestra chooses a model, the person's subscriptions (with a switch for whether the team may use
import { askConfirm } from './Confirm.jsx';
// each), Orqestra AI (the built-in AI, with the person's credits), their own API keys, and this month's usage from the app's records.
// Clicking an AI opens its panel: subscription tools (Claude Code, Codex, Antigravity, Copilot, Kimi) with their guided
// sign-in (AccountsSetup.jsx), and API providers and custom endpoints saved by the main process (main/connections): a
// key goes there once and never comes back.
import React, { useEffect, useMemo, useState } from 'react';
import { BILLING_TEXT, agentsUsing, aiTiles, draftFor, draftProblem, removeQuestion, roleChips, savePayload, testLine, useTargets } from './add-ai-ui.mjs';
import { AccountDetail, useAccounts } from './AccountsSetup.jsx';
import { colorFor, logoFor } from './ai-logos.mjs';
import { budgetMicros, budgetText, CUSTOMER_PLAN_PREVIEW, dollars, orqestraAIView, planOffers, freeHoldNote, projectBudgetView, ROUTING_MODES, subscriptionNote, toggleAI, usageSummary } from './ai-settings.mjs';
import { TOOL_NAMES } from './live-chat.mjs';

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
    if (!await askConfirm(removeQuestion(c, using), { confirm: 'Remove', danger: true })) return;
    try { await api.remove(c.id); notify?.(using.length ? `${c.name} removed. Reconfigure: ${using.map((a) => a.name).join(', ')}.` : `${c.name} removed.`); await onChanged(); } catch (error) { notify?.(message(error)); }
  };
  return (
    <article className="addai-card" id={`connection-${c.id}`}>
      <header>{logoFor(c.vendor)?<AILogo id={c.vendor} size={18}/>:<span className={`provider-dot provider-${c.vendor}`}/>}<div><strong>{c.name}</strong><small>{c.vendorName} · {c.methodLabel}</small></div></header>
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

const MARK_COLOR = { anthropic: '#c96f4a', openai: '#3f3f3f', google: '#4a7fd6', github: '#5b5b66', moonshot: '#2f6fe0', xai: '#222', mistral: '#e08a2b', deepseek: '#4d6bfe', alibaba: '#ff6a00', meta: '#1877f2', perplexity: '#20808d', cohere: '#39594d', custom: '#7a7a7a' };

// An AI's own logo (ai-logos.mjs): a one-colour logo takes the text colour, so it shows in light and dark mode.
export function AILogo({ id, size = 20, className = '' }) {
  const logo = logoFor(id);
  if (!logo) return null;
  if (logo.mono) return <span className={`ai-logo ai-logo-mono ${className}`} style={{ width: size, height: size, WebkitMaskImage: `url("${logo.url}")`, maskImage: `url("${logo.url}")` }} aria-hidden="true"/>;
  return <img className={`ai-logo ${className}`} src={logo.url} width={size} height={size} alt="" aria-hidden="true" draggable={false}/>;
}

function Mark({ tile, size = 36 }) {
  if (logoFor(tile.id)) return <span className="ai-mark ai-mark-logo" style={{ width: size, height: size }} aria-hidden="true"><AILogo id={tile.id} size={Math.round(size * 0.56)}/></span>;
  return <span className="ai-mark" style={{ width: size, height: size, background: MARK_COLOR[tile.id] || '#777', fontSize: Math.round(size * 0.44) }} aria-hidden="true">{tile.name.slice(0, 1)}</span>;
}

// The panel that opens over the page when a tile is clicked.
function AiSheet({ tile, vendor, account, accountsApi, now, refresh, use, connections, api, notify, nodes, projects, chatTool, onUseForManager, onUseForAgent, changed, onClose }) {
  const [form, setForm] = useState(null);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const methods = (vendor?.methods || []).filter((m) => m.supported && m.kind !== 'cli');
  const mine = connections.filter((c) => c.vendor === tile.id);
  const edit = (c) => {
    const m = vendor?.methods.find((x) => x.id === c.method);
    if (m) setForm({ method: m, initial: draftFor(vendor, m, c) });
  };
  return (
    <div className="ai-sheet-backdrop" onClick={onClose}>
      <section className="ai-sheet" role="dialog" aria-modal="true" aria-label={tile.name} onClick={(e) => e.stopPropagation()}>
        <header className="ai-sheet-head">
          <Mark tile={tile} size={44}/>
          <div><h2>{tile.name}</h2><small>{tile.by} · {tile.product}</small></div>
          <span className={`ai-pill ${tile.tone}`}>{tile.status}</span>
          <button type="button" className="ai-sheet-close" aria-label="Close" onClick={onClose}>×</button>
        </header>
        {account && <AccountDetail account={account} api={accountsApi} now={now} notify={notify} refresh={refresh} use={use}/>}
        {tile.tool && !account && <p className="ai-detail-line">Looking for {tile.product}…</p>}
        {mine.length > 0 && <div className="ai-detail-section"><h3>Your connections</h3><div className="addai-cards">{mine.map((c) => <ConnectionCard key={c.id} c={c} api={api} now={now} notify={notify} nodes={nodes} projects={projects} chatTool={chatTool} onUseForManager={onUseForManager} onUseForAgent={onUseForAgent} onEdit={edit} onChanged={changed}/>)}</div></div>}
        {methods.length > 0 && !form && (
          <details className="ai-detail-section ai-key-choice" open={!tile.tool}>
            <summary>{tile.tool ? `Or: pay per use with ${methods.length === 1 ? 'an API key' : 'a key'} instead` : 'Connect with a key'}</summary>
            {tile.tool && <p className="ai-detail-hint">Not needed when you use your {tile.name} account above. A key is billed by {tile.by} for each use, outside any subscription.</p>}
            <div className="ai-methods">
              {methods.map((m) => (
                <div key={m.id} className="ai-method">
                  <div><strong>{m.label}</strong><small>{BILLING_TEXT[m.billing]}</small></div>
                  <button type="button" className={`button ${tile.subscription ? '' : 'primary-button'}`} onClick={() => setForm({ method: m, initial: draftFor(vendor, m) })}>Connect</button>
                </div>
              ))}
            </div>
          </details>
        )}
        {form && <ConnectionForm key={`${form.method.id}:${form.initial.id || 'new'}`} vendor={vendor} method={form.method} initial={form.initial} api={api} notify={notify} onCancel={() => setForm(null)} onSaved={async (saved, test) => {
          setForm(null);
          notify?.(test ? (test.ok ? `${saved.name} is connected.` : `${saved.name} was saved, but the check failed: ${test.message}`) : `${saved.name} saved.`);
          await changed();
        }}/>}
        {!tile.available && <p className="ai-detail-line">0rqestra cannot use {tile.name} yet.</p>}
      </section>
    </div>
  );
}

const number = (n) => new Intl.NumberFormat('en', { notation: n >= 100000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n);

// One subscription in "My subscriptions": the row opens its panel, the switch says whether the team may use it.
function SubRow({ tile, on, last, onOpen, onToggle }) {
  const ready = tile.tone === 'is-ready';
  return (
    <li className="billing-row">
      <button type="button" className="billing-row-open" onClick={() => onOpen(tile.id)} aria-label={`${tile.name}: ${tile.status}`}>
        <Mark tile={tile} size={30}/>
        <span><strong>{tile.name}</strong><small>{[tile.plan, ready ? (tile.used !== null ? `${tile.used}% used` : null) : tile.status].filter(Boolean).join(' · ')}</small></span>
      </button>
      {ready && tile.tool
        ? <button type="button" role="switch" aria-checked={on} disabled={on && last} title={on && last ? 'The team needs at least one AI' : on ? 'The team may use it. Click to keep it for the chat only.' : 'Chat only. Click to let the team use it.'} className={`billing-switch${on ? ' is-on' : ''}`} aria-label={`Team may use ${tile.name}`} onClick={() => onToggle(tile.tool, !on)}><i/></button>
        : <span className={`ai-pill ${tile.tone}`}>{tile.status}</span>}
    </li>
  );
}

// Orqestra AI: its state and the person's credits this month, read from Orqestra's server (main/orqestra-ai).
function OrqestraAICard({ commercial, refreshKey, onChanged }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.orqestraAI : null;
  const [answer, setAnswer] = useState(commercial && api ? { state: 'checking' } : { state: 'off' });
  const [interval, setBillingInterval] = useState('month');
  const [paying, setPaying] = useState(null);
  // Back from Stripe (?checkout=done or cancelled), or a message from the last Upgrade or Manage click.
  const [payNote, setPayNote] = useState(() => {
    try {
      const back = new URLSearchParams(window.location.search).get('checkout');
      if (back) {
        const url = new URL(window.location.href);
        url.searchParams.delete('checkout');
        window.history.replaceState(null, '', url.href);
      }
      return back === 'done' ? 'Thank you. Your plan and credits change here as soon as Stripe confirms the payment.' : back === 'cancelled' ? 'Checkout was cancelled. Nothing was charged.' : null;
    } catch { return null; }
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!commercial || !api) return undefined;
    let live = true;
    api.billing(refreshKey > 0).then((a) => { if (live) setAnswer(a); }).catch(() => { if (live) setAnswer({ state: 'unreachable' }); });
    return () => { live = false; };
  }, [commercial, refreshKey, tick]);
  // After Checkout or the portal in another window, read the plan again when the person comes back.
  useEffect(() => {
    if (!paying) return undefined;
    const back = () => { setPaying(null); setTick((t) => t + 1); };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [paying]);
  const openPage = async (kind, plan) => {
    setPayNote(null);
    setPaying(kind);
    try {
      const r = kind === 'portal' ? await api.portal() : await api.checkout(plan, interval);
      if (!r?.ok) { setPaying(null); setPayNote(r?.message || 'Payments could not be reached. Try again.'); }
    } catch { setPaying(null); setPayNote('Payments could not be reached. Try again.'); }
  };
  const v = orqestraAIView(answer);
  if (commercial) {
    const activePlan = v.credits?.plan?.toLowerCase() || null;
    return (
      <div className="customer-billing-grid">
        <section className="billing-card customer-current-plan" aria-label="Your current plan">
          <div className="billing-card-head"><h2>Your current plan</h2><span className={`ai-pill ${v.tone}`}>{v.pill}</span></div>
          <strong className="customer-plan-name">{activePlan ? v.credits.plan : answer?.state === 'checking' ? 'Checking…' : 'Plan unavailable'}</strong>
          {v.credits
            ? <div className="customer-usage-balance"><span>{v.credits.left} credit balance</span><small>{v.credits.used} used this period{v.credits.periodStart ? ` · since ${v.credits.periodStart}` : ''} · {v.credits.of} plan allowance</small></div>
            : <p className="billing-empty">Your current balance and usage are unavailable. Check again when the service is online.</p>}
          {v.credits && <BudgetForm label="Personal monthly usage budget (USD)" hint="Optional spending cap for Orqestra AI. Empty means no personal cap." current={answer?.billing?.budgetMicros ?? null} save={(micros) => api.setBudget(micros)} onSaved={onChanged}/>}
          {v.credits?.models.length > 0 && <ul className="billing-credit-models" aria-label="Actual AI usage by model">{v.credits.models.map((m) => <li key={`${m.provider}:${m.model}`}><span>{m.provider ? `${m.provider} · ` : ''}{m.model}</span><em>{m.requests} {m.requests === 1 ? 'request' : 'requests'} · {(m.inputTokens + m.outputTokens).toLocaleString()} tokens · {m.charged}</em></li>)}</ul>}
          {v.credits?.test && <p className="billing-note-line">Test mode · These are actual recorded usage and credit values. No payment is taken.</p>}
        </section>
        <PlanChooser billing={answer?.billing} activePlan={activePlan} interval={interval} onInterval={setBillingInterval} paying={paying} note={payNote} onOpen={openPage} canPay={typeof api?.checkout === 'function'}/>
        <section className="billing-card customer-routing" aria-label="Intelligent model routing">
          <div className="billing-card-head"><h2>Intelligent model routing</h2><span>Automatic</span></div>
          <p className="billing-empty">Orqestra routes work automatically and matches model strength to each task. Project planning handles the team and parallel work. You can still choose a model manually in chat.</p>
        </section>
      </div>
    );
  }
  return (
    <section className="billing-card" aria-label="Orqestra AI">
      <div className="billing-card-head"><h2>Orqestra AI</h2><span className={`ai-pill ${v.tone}`}>{v.pill}</span></div>
      {v.credits ? <>
        <div className="billing-credits">
          <div><strong>{v.credits.left}</strong><span>left this month, of {v.credits.of} ({v.credits.plan})</span></div>
          <i aria-hidden="true"><b style={{ width: `${Math.round(v.credits.share * 100)}%` }}/></i>
          <small>{v.credits.used} used{v.credits.budget ? ` · your own cap ${v.credits.budget}` : ''}</small>
        </div>
        {v.credits.models.length > 0 && <ul className="billing-credit-models" aria-label="Orqestra AI per model">{v.credits.models.map((m) => <li key={m.model}><span>{m.model}</span><em>{m.requests} {m.requests === 1 ? 'request' : 'requests'} · {m.charged}</em></li>)}</ul>}
        {v.credits.test && <p className="billing-note-line">Test credits: no payment is taken.</p>}
        <BudgetForm label="Your own monthly cap" hint="Orqestra AI stops for you when this much is used in a month, even with credits left. Empty: no cap of your own." current={answer?.billing?.budgetMicros ?? null} save={(micros) => api.setBudget(micros)} onSaved={onChanged}/>
      </> : <p className="billing-empty">{v.note || v.text}</p>}
      {v.models.length > 0 && <p className="billing-note-line">Models: {v.models.join(', ')}</p>}
    </section>
  );
}

// Free, Pro, Max and Business with the server's prices and credits. Upgrade opens Stripe Checkout; with a subscription,
// changes and cancelling go through Stripe's portal. Without prices from the server nothing can be bought.
function PlanChooser({ billing, activePlan, interval, onInterval, paying, note, onOpen, canPay }) {
  const offers = planOffers(billing, interval);
  const sub = subscriptionNote(billing);
  const hold = freeHoldNote(billing);
  const yearly = offers.some((o) => o.id !== 'free' && o.price) && (billing?.plans || []).some((p) => p.priceYearCents);
  return (
    <section className="billing-card customer-plan-chooser" aria-label="Choose your plan">
      <div className="billing-card-head"><h2>Choose your plan</h2>
        {yearly && <span className="customer-plan-interval" role="group" aria-label="Billing period">
          <button type="button" className={`button${interval === 'month' ? ' primary-button' : ''}`} aria-pressed={interval === 'month'} onClick={() => onInterval('month')}>Monthly</button>
          <button type="button" className={`button${interval === 'year' ? ' primary-button' : ''}`} aria-pressed={interval === 'year'} onClick={() => onInterval('year')}>Yearly</button>
        </span>}
      </div>
      {sub && <p className={`billing-note-line ${sub.tone}`}>{sub.text}</p>}
      {hold && <p className={`billing-note-line ${hold.tone}`}>{hold.text}</p>}
      {offers.length ? <div className="customer-plan-grid">
        {offers.map((plan) => (
          <article className={`customer-plan-option${plan.current ? ' is-current' : ''}`} key={plan.id}>
            <h3>{plan.name}</h3><p>{plan.subtitle}</p>
            <strong className="customer-plan-price">{plan.price || 'Price not set'}{plan.price && plan.per && <small> {plan.per}</small>}</strong>
            <ul><li>{plan.credits}</li>{plan.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
            <button type="button" className={`button${plan.action === 'checkout' ? ' primary-button' : ''}`} disabled={!plan.action || !canPay || Boolean(paying)} onClick={() => onOpen(plan.action, plan.id)}>
              {paying && plan.action === paying ? 'Opening…' : plan.label}
            </button>
          </article>
        ))}
      </div> : <div className="customer-plan-grid">
        {CUSTOMER_PLAN_PREVIEW.map((plan) => (
          <article className={`customer-plan-option${activePlan === plan.id ? ' is-current' : ''}`} key={plan.id}>
            <h3>{plan.name}</h3><p>{plan.subtitle}</p><strong className="customer-plan-price">Pricing to be announced</strong>
            <ul>{plan.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
            <button type="button" className="button" disabled>{activePlan === plan.id ? 'Current plan' : 'Coming soon'}</button>
          </article>
        ))}
      </div>}
      {billing?.subscription && <div className="settings-actions"><button type="button" className="button" disabled={!canPay || Boolean(paying)} onClick={() => onOpen('portal')}>{paying === 'portal' ? 'Opening…' : 'Manage subscription'}</button></div>}
      {note && <p className="billing-note-line" role="status">{note}</p>}
      <p className="billing-note-line">{offers.length
        ? (billing?.paymentsMode === 'live' ? 'Payments are handled by Stripe. Cancel any time; your plan runs to the end of the period.' : 'Test mode: no real payment is taken. In Stripe Checkout, use the test card 4242 4242 4242 4242 with any future date and any CVC.')
        : 'Plans and prices are not set up yet. Plan changes and payments are off.'}</p>
      {offers.length > 0 && billing?.pricesFinal === false && <p className="billing-note-line">Prices and credit levels are test values and may change before launch.</p>}
    </section>
  );
}

// An amount in dollars with Save, for a monthly cap or a project's budget. The server checks it again.
function BudgetForm({ label, hint, current, save, onSaved, disabled = false }) {
  const [text, setText] = useState(budgetText(current));
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setText(budgetText(current)); }, [current]);
  const submit = async (e) => {
    e.preventDefault();
    const parsed = budgetMicros(text);
    if (!parsed.ok) { setNote(parsed.message); return; }
    setBusy(true);
    try {
      const r = await save(parsed.micros);
      setNote(r?.ok ? (parsed.micros === null ? 'Removed.' : 'Saved.') : r?.message || 'It could not be saved.');
      if (r?.ok) onSaved?.();
    } catch {
      setNote('It could not be saved.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="billing-budget" onSubmit={submit}>
      <label><span>{label}</span><span className="billing-budget-input">$<input inputMode="decimal" value={text} placeholder="No cap" disabled={disabled || busy} onChange={(e) => { setText(e.target.value); setNote(null); }} aria-label={`${label} in dollars`}/></span></label>
      <button type="submit" className="shell-button" disabled={disabled || busy}>{busy ? 'Saving…' : 'Save'}</button>
      <small>{note || hint}</small>
    </form>
  );
}

// Shared projects (Teams): the project's own monthly Orqestra AI budget, what each member and each agent used. Every
// member sees it; only the team's owner sets the budget.
function ProjectBudgetsCard({ commercial, sharedProjects }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.orqestraAI : null;
  const [chosen, setChosen] = useState(sharedProjects[0]?.id || null);
  const [answer, setAnswer] = useState(null);
  const [reload, setReload] = useState(0);
  const project = sharedProjects.find((p) => p.id === chosen) || sharedProjects[0] || null;
  useEffect(() => {
    if (!commercial || !api?.projectUsage || !project) return undefined;
    let live = true;
    setAnswer(null);
    api.projectUsage(project.id).then((a) => { if (live) setAnswer(a); }).catch(() => { if (live) setAnswer({ ok: false, message: 'It could not be read.' }); });
    return () => { live = false; };
  }, [commercial, project?.id, reload]);
  if (!commercial || !project) return null;
  const v = answer?.ok ? projectBudgetView(answer.usage) : null;
  return (
    <section className="billing-card" aria-label="Shared project budgets">
      <div className="billing-card-head"><h2>Shared project budget</h2>{sharedProjects.length > 1 && <select value={project.id} onChange={(e) => setChosen(e.target.value)} aria-label="Shared project">{sharedProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</div>
      <p className="billing-note-line billing-note-top">{project.name} · {project.teamName}. Everyone's Orqestra AI use in this project counts against it; each person still pays from their own credits.</p>
      {!answer ? <p className="billing-empty">Reading…</p> : !v ? <p className="billing-empty">{answer.message}</p> : <>
        <div className="billing-credits">
          <div><strong>{v.spent}</strong><span>{v.budget ? `used this month, of ${v.budget}` : 'used this month · no budget set'}</span></div>
          {v.budget && <i aria-hidden="true"><b style={{ width: `${Math.round(v.share * 100)}%` }}/></i>}
        </div>
        {v.members.length > 0 && <ul className="billing-credit-models" aria-label="Use per member">{v.members.map((m) => <li key={m.who}><span>{m.who}</span><em>{m.requests} {m.requests === 1 ? 'request' : 'requests'} · {m.charged}</em></li>)}</ul>}
        {v.agents.length > 0 && <ul className="billing-credit-models" aria-label="Use per agent">{v.agents.map((a) => <li key={a.agent}><span>{a.agent}</span><em>{a.tokens.toLocaleString('en-US')} tokens · {a.charged}</em></li>)}</ul>}
        {!v.members.length && <p className="billing-note-line">No Orqestra AI use in this project this month.</p>}
      </>}
      <BudgetForm label="Monthly budget for the project" hint={project.isOwner ? 'Empty: no project budget.' : 'Only the team’s owner can change it.'} disabled={!project.isOwner} current={answer?.ok ? answer.usage.budgetMicros : null} save={(micros) => api.setProjectBudget(project.id, micros)} onSaved={() => setReload((n) => n + 1)}/>
    </section>
  );
}

function UsageCard({ projects, now, commercial = false }) {
  const monthKey = new Date(now).toISOString().slice(0, 7);
  const u = useMemo(() => usageSummary(projects, now), [projects, monthKey]);
  const month = new Date(u.from).toLocaleString('en', { month: 'long', year: 'numeric' });
  return (
    <section className="billing-card billing-usage" aria-label="Usage">
      <div className="billing-card-head"><h2>{commercial ? `Usage & costs · ${month}` : `Usage in ${month}`}</h2><span>{commercial ? 'Request activity' : "From this app's own records"}</span></div>
      {!u.calls ? <p className="billing-empty">Nothing has run this month yet. When the Manager or the team answers, every request shows up here.</p> : <>
        <div className="billing-stats">
          <div><strong>{number(u.calls)}</strong><span>AI requests</span></div>
          <div><strong>{number(u.teamCalls)}</strong><span>by the team</span></div>
          {!commercial && <div><strong>{number(u.inputTokens + u.outputTokens)}</strong><span>tokens reported{u.unreported ? ` (${u.unreported} without)` : ''}</span></div>}
          {commercial && <div><strong>{dollars(u.chargedMicros)}</strong><span>charged by Orqestra AI{u.charged < u.calls ? ` (${u.calls - u.charged} via your own keys or without a reported cost)` : ''}</span></div>}
        </div>
        {commercial ? <details className="customer-usage-details"><summary>See AI usage details</summary><ul className="billing-bars" aria-label="Requests per AI">
          {u.tools.map((t) => (
            <li key={t.tool}>
              <span className="billing-bar-name">{logoFor(t.tool) && <AILogo id={t.tool} size={14}/>}{TOOL_NAMES[t.tool] || (t.tool.startsWith('conn_') ? 'Own AI connection' : t.tool)}</span>
              <i><b style={{ width: `${Math.max(2, Math.round(t.share * 100))}%`, background: colorFor(t.tool) || undefined }}/></i>
              <em>{t.calls}</em>
            </li>
          ))}
        </ul></details> : <ul className="billing-bars" aria-label="Requests per AI">
          {u.tools.map((t) => (
            <li key={t.tool}>
              <span className="billing-bar-name">{logoFor(t.tool) && <AILogo id={t.tool} size={14}/>}{TOOL_NAMES[t.tool] || (t.tool.startsWith('conn_') ? 'Own AI connection' : t.tool)}</span>
              <i><b style={{ width: `${Math.max(2, Math.round(t.share * 100))}%`, background: colorFor(t.tool) || undefined }}/></i>
              <em>{t.calls}</em>
            </li>
          ))}
        </ul>}
        {u.projects.length > 0 && <p className="billing-projects">{u.projects.slice(0, 5).map((p) => `${p.name}: ${p.calls}`).join(' · ')}</p>}
      </>}
      {commercial && <p className="billing-note-line">Test period: these are the real amounts Orqestra's server reported for each answer on this computer. Your balance and the total for your account, from every device, are under Your current plan. Prices are not final and no payment is taken.</p>}
    </section>
  );
}

export function AddAIPage({ projects = [], sharedProjects = [], nodes = [], chatTool = null, notify, onChanged, onUseForManager, onUseForAgent, onBack, backLabel = null, focus = null, onProvidersChanged, managerProvider, agents, flavor = null, aiSettings = { off: [], mode: 'balanced' }, onAISettings }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.connections : null;
  const { api: accountsApi, accounts, loading, refresh, now } = useAccounts(onProvidersChanged);
  const [catalog, setCatalog] = useState([]);
  const [connections, setConnections] = useState([]);
  const [open, setOpen] = useState(null);
  const load = async () => {
    if (!api) return;
    try {
      const [cat, list] = await Promise.all([catalog.length ? null : api.catalog(), api.list()]);
      if (cat) setCatalog(cat.catalog || []);
      setConnections(Array.isArray(list) ? list : []);
    } catch (error) { notify?.(message(error)); }
  };
  useEffect(() => { void load(); }, []);
  const changed = async () => { await load(); await onChanged?.(); };
  const tiles = useMemo(() => aiTiles(catalog, accounts, connections), [catalog, accounts, connections]);
  // A run card sent the person here to sign in to one tool: open its panel.
  useEffect(() => { if (focus) { const t = tiles.find((x) => x.tool === focus); if (t) setOpen(t.id); } }, [focus, tiles.length > 0]);
  const tile = tiles.find((t) => t.id === open) || null;
  const [checks, setChecks] = useState(0);
  const check = async () => { setChecks((n) => n + 1); try { await refresh(); await load(); } catch (error) { notify?.(message(error)); } };
  const commercial = Boolean(flavor?.commercial);
  const subs = tiles.filter((t) => t.subscription);
  // Every AI with an API key or an endpoint, also one that has a subscription tool (Google: Antigravity and Gemini API).
  const keyed = tiles.filter((t) => (catalog.find((v) => v.id === t.id)?.methods || []).some((m) => m.supported && m.kind !== 'cli'));
  const teamOn = subs.filter((t) => t.tone === 'is-ready' && t.tool && !aiSettings.off.includes(t.tool));
  const toggle = (tool, on) => onAISettings?.(toggleAI(aiSettings, tool, on));
  return (
    <section className="accounts-page addai-page billing-page" aria-label="AI accounts">
      <div className="accounts-heading">
        <div><h1>AI accounts</h1></div>
        <div className="accounts-actions">
          {accountsApi && <button className="button" disabled={loading} onClick={check}>{loading ? 'Checking…' : 'Check again'}</button>}
          <button className={`button${backLabel ? ' primary-button' : ''}`} onClick={onBack}>{backLabel || 'Back'}</button>
        </div>
      </div>
      {!commercial && <section className="billing-card" aria-label="How Orqestra chooses a model">
        <div className="billing-card-head"><h2>How Orqestra chooses a model</h2><span>For team work</span></div>
        <div className="billing-modes" role="radiogroup" aria-label="Routing">
          {ROUTING_MODES.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={aiSettings.mode === m.id} className={`billing-mode${aiSettings.mode === m.id ? ' is-on' : ''}`} onClick={() => onAISettings?.({ ...aiSettings, mode: m.id })}>
              <strong>{m.name}</strong><span>{m.text}</span>
            </button>
          ))}
        </div>
      </section>}
      {commercial && <OrqestraAICard commercial refreshKey={checks} onChanged={() => setChecks((n) => n + 1)}/>}
      {!api && !accountsApi ? <p className="provider-line">Open the installed app to connect an AI.</p>
        : !tiles.length ? <p className="provider-line">Loading…</p>
        : <div className="billing-columns">
          {!commercial && <section className="billing-card" aria-label="My subscriptions">
            <div className="billing-card-head"><h2>My subscriptions</h2><span>Team may use</span></div>
            <ul className="billing-list">{subs.map((t) => <SubRow key={t.id} tile={t} on={!aiSettings.off.includes(t.tool)} last={teamOn.length <= 1} onOpen={setOpen} onToggle={toggle}/>)}</ul>
            <p className="billing-note-line">Switched off: the AI still answers in the chat, but the team does not use it.</p>
          </section>}
          {!commercial && <OrqestraAICard commercial={false} refreshKey={checks} onChanged={() => setChecks((n) => n + 1)}/>}
          {!commercial && <section className="billing-card" aria-label="My API keys">
            <div className="billing-card-head"><h2>My API keys</h2><span>Billed by the AI company</span></div>
            <ul className="billing-list">{keyed.map((t) => (
              <li key={t.id} className="billing-row">
                <button type="button" className="billing-row-open" onClick={() => setOpen(t.id)} aria-label={`${t.name}: ${t.status}`}>
                  <Mark tile={t} size={30}/><span><strong>{t.name}</strong><small>{t.product || t.by}</small></span>
                </button>
                {(() => { const n = connections.filter((c) => c.vendor === t.id).length; return <span className={`ai-pill ${n ? 'is-ready' : 'is-off'}`}>{n ? (n > 1 ? `${n} connected` : 'Connected') : 'Add key'}</span>; })()}
              </li>
            ))}</ul>
          </section>}
          {commercial && <details className="billing-card customer-advanced"><summary>Advanced · Bring your own API keys</summary><p className="billing-note-line">Connect a provider directly if you prefer. The provider may bill each API request separately.</p><section aria-label="My API keys">
            <ul className="billing-list">{keyed.map((t) => (
              <li key={t.id} className="billing-row">
                <button type="button" className="billing-row-open" onClick={() => setOpen(t.id)} aria-label={`${t.name}: ${t.status}`}>
                  <Mark tile={t} size={30}/><span><strong>{t.name}</strong><small>{t.product || t.by}</small></span>
                </button>
                {(() => { const n = connections.filter((c) => c.vendor === t.id).length; return <span className={`ai-pill ${n ? 'is-ready' : 'is-off'}`}>{n ? (n > 1 ? `${n} connected` : 'Connected') : 'Add key'}</span>; })()}
              </li>
            ))}</ul>
          </section></details>}
        </div>}
      {commercial && <ProjectBudgetsCard commercial sharedProjects={sharedProjects}/>}
      <UsageCard projects={projects} now={now} commercial={commercial}/>
      {tile && <AiSheet tile={tile} vendor={catalog.find((v) => v.id === tile.id)} account={tile.tool ? accounts.find((a) => a.provider === tile.tool) : null} accountsApi={accountsApi} now={now} refresh={check} use={{ managerProvider, agents, onUseForManager, onUseForAgent }} connections={connections} api={api} notify={notify} nodes={nodes} projects={projects} chatTool={chatTool} onUseForManager={onUseForManager} onUseForAgent={onUseForAgent} changed={changed} onClose={() => setOpen(null)}/>}
    </section>
  );
}
