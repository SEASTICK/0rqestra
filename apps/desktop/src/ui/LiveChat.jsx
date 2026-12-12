// The parts of the real chat that are shown: the choice of tool, model and effort under the
// message box, and a reply from a real model while it is written and after.
import React, { useEffect, useRef, useState } from 'react';
import { GalleryImage } from './ImageGallery.jsx';
import { Markdown, MarkdownImages } from './Markdown.jsx';
import { OpenAs, looksLikeDocument } from './OpenAs.jsx';
import { stripNotes } from './markdown.mjs';
import { changesLabel, liveLabel, liveTeam, splitSteps, stepImages, stepsLabel } from './work-steps.mjs';
import { failureView, parseRemember, quotaNotice, withoutQuotaError } from './live-chat.mjs';
import { chatFacts, liveStatus, modelLabel, vendorOf } from './reply-facts.mjs';
import { LiveStatus, ReplyDetails, WhoLabel } from './ReplyFacts.jsx';
import { AILogo } from './AddAI.jsx';
import { pickerGroups } from './live-chat.mjs';
import { isModelOff, pickerAgents } from './chat-agents.mjs';
import { answersFor, parsePlan, parsePlanRequest, parseQuestion, readyProviders, usageLine, visibleText } from './live-chat.mjs';

// Who answers, as a menu like the model menus of Claude and ChatGPT: Auto or one tool, then the level
// (Auto or one model) and, where the model has it, the effort. Opens upward from the message box.
const TOOL_INFO = {
  auto: 'Picks the tool and the level for each message, and spreads the use over your plans',
  claude: 'Writing, explaining, studying, planning and design',
  codex: 'Code, bugs and technical questions',
  gemini: 'Quick questions, very long texts and the text of PDFs (no pictures). Your Google plan',
  copilot: 'Answers in text, on your GitHub Copilot plan (no pictures)',
  kimi: 'Answers in text, on your Kimi membership (no pictures)',
};
const MODEL_INFO = { default: 'What your plan uses by default', opus: 'Most capable, for hard problems', sonnet: 'Smart and fast, for everyday work', haiku: 'Fastest, for quick answers' };
const modelInfo = (m) => MODEL_INFO[m.id] || (/mini|nano|lite|fast/i.test(m.id) ? 'Fast and light' : m.isDefault ? 'Default for your plan' : '');

export function ChatTargetPicker({ target, statuses, onChange, onAccounts, profiles = [], modelsOff = null, onToggleModel = null, note = null, Icon = null }) {
  const ready = readyProviders(statuses);
  const groups = pickerGroups(ready);
  const current = ready.find((s) => s.provider === target.provider);
  const model = current?.models.find((m) => m.id === target.model);
  // A saved agent answers (chat-agents.mjs): its row is the choice, not the model it runs on.
  const onAgent = Boolean(target.agentKey);
  const agents = pickerAgents(profiles, groups, statuses, modelsOff);
  // The row the choice belongs to: the model's company, or the family of "Claude → Auto", or the tool itself.
  const chosenGroup = target.provider === 'auto' ? null
    : groups.find((g) => g.provider === target.provider && (model ? g.models.some((m) => m.id === model.id) : g.family ? g.family === target.family : !groups.some((x) => x.provider === g.provider && x.family)));
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(null);
  const box = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { if (view) setView(null); else setOpen(false); } };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', key); };
  }, [open, view]);
  // Keyboard: focus goes into the menu when it opens (and when a submenu opens); arrow keys move through its rows.
  useEffect(() => { if (open) menu.current?.querySelector('button')?.focus(); }, [open, view]);
  const arrows = (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const rows = [...(menu.current?.querySelectorAll('button:not([disabled])') || [])];
    if (!rows.length) return;
    e.preventDefault();
    const at = rows.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : e.key === 'ArrowDown' ? (at + 1) % rows.length : (at - 1 + rows.length) % rows.length;
    rows[next].focus();
  };
  const choose = (next, close = true) => { onChange(next); if (close) { setOpen(false); setView(null); } };
  if (ready.length === 0) return <span className="chat-target"><button type="button" className="chat-connect" onClick={onAccounts}>Connect an AI</button></span>;
  const auto = target.provider === 'auto' && !onAgent;
  // The button says what answers: "Auto", "Claude · Auto" or the model's own name ("Claude Sonnet 5.5"), or a saved agent.
  // Orqestra AI on Auto without a company is plain Auto: the person never has to think about "Orqestra AI".
  const plainAuto = !onAgent && (auto || (!chosenGroup && target.model === 'auto' && groups.some((g) => g.provider === target.provider && g.family)));
  const runsOn = target.provider === 'auto' ? 'Auto' : model && target.model !== 'auto' ? [modelLabel(model.id) || model.label, target.effort].filter(Boolean).join(' · ') : `${chosenGroup?.name || current?.name || 'Choose'} · Auto`;
  const label = onAgent ? target.agentName : plainAuto ? 'Auto' : runsOn;
  const logoOf = (g) => vendorOf(g.models[0]?.id || null, g.family ? null : g.provider);
  const Check = ({ on }) => <span className="picker-check" aria-hidden="true">{on ? '✓' : ''}</span>;
  const Robot = () => (Icon ? <Icon name="robot" size={16} className="picker-logo"/> : <span className="picker-logo-blank"/>);
  const inGroup = view ? groups.find((g) => g.key === view) : null;
  const short = (g, m) => { const full = modelLabel(m.id) || m.label; return full.startsWith(`${g.name} `) ? full.slice(g.name.length + 1) : full; };
  const AgentRow = ({ row }) => <button type="button" role="menuitemradio" className="picker-agent" aria-checked={target.agentKey === row.key} onClick={() => choose({ ...row.target, agentTool: row.target.agentTool })}>
    <Robot/>
    <span className="picker-text"><strong>{row.name}</strong><small>{row.line}</small>{row.warning && <small className="picker-warning">{row.warning}</small>}</span>
    <Check on={target.agentKey === row.key} />
  </button>;
  const AgentsGroup = ({ rows }) => (rows?.length ? <>
    <div className="picker-line" />
    <div className="picker-heading" role="presentation">Agents</div>
    {rows.map((row) => <AgentRow key={row.key} row={row} />)}
  </> : null);
  return (
    <span className="chat-target" ref={box}>
      {note && <span className="picker-note" role="status">{note}</span>}
      <button type="button" className={`picker-button ${open ? 'is-open' : ''}`} aria-label={onAgent ? `Who answers: ${target.agentName}` : 'Who answers'} aria-haspopup="menu" aria-expanded={open} title={onAgent ? `${target.agentName} · ${model && target.model !== 'auto' ? `${current?.name} · ${runsOn}` : runsOn}` : auto ? TOOL_INFO.auto : undefined} onClick={() => { setOpen(!open); setView(null); }}>
        {onAgent ? <Robot/> : !auto && chosenGroup && logoOf(chosenGroup) && <AILogo id={logoOf(chosenGroup)} size={14} className="picker-logo"/>}
        <span>{label}</span><span className="picker-chevron" aria-hidden="true">⌄</span>
      </button>
      {open && !inGroup && <div className="picker-menu" role="menu" aria-label="Who answers" ref={menu} onKeyDown={arrows}>
        <button type="button" role="menuitemradio" aria-checked={plainAuto} onClick={() => choose({ provider: 'auto', model: 'auto', effort: null })}>
          <span className="picker-text" title={TOOL_INFO.auto}><strong>Auto</strong><small>Picks the best AI for each message</small></span><Check on={plainAuto} />
        </button>
        {agents.auto.length > 0 && <>
          <div className="picker-heading" role="presentation">Agents <small>0rqestra picks the AI</small></div>
          {agents.auto.map((row) => <AgentRow key={row.key} row={row} />)}
        </>}
        <div className="picker-line" />
        {groups.map((g) => <button type="button" role="menuitem" key={g.key} className="picker-group" onClick={() => setView(g.key)}>
          {logoOf(g) ? <AILogo id={logoOf(g)} size={16} className="picker-logo"/> : <span className="picker-logo-blank"/>}
          <span className="picker-text" title={TOOL_INFO[g.provider] || ''}><strong>{g.name}</strong></span>
          {!onAgent && chosenGroup?.key === g.key && <Check on />}<span className="picker-more" aria-hidden="true">›</span>
        </button>)}
      </div>}
      {open && inGroup && <div className="picker-menu" role="menu" aria-label={inGroup.name} ref={menu} onKeyDown={arrows}>
        <button type="button" className="picker-back" onClick={() => setView(null)}><span aria-hidden="true">‹</span>{inGroup.name}</button>
        {!inGroup.noAuto && <button type="button" role="menuitemradio" aria-checked={!onAgent && chosenGroup?.key === inGroup.key && target.model === 'auto'} onClick={() => choose({ provider: inGroup.provider, model: 'auto', effort: null, ...(inGroup.family ? { family: inGroup.family } : {}) })}>
          <span className="picker-text"><strong>Auto</strong><small>The best {inGroup.name} model for each message</small></span><Check on={!onAgent && chosenGroup?.key === inGroup.key && target.model === 'auto'} />
        </button>}
        {inGroup.models.map((m) => {
          const off = isModelOff(modelsOff, inGroup.provider, m.id);
          const picked = !onAgent && target.provider === inGroup.provider && target.model === m.id;
          const switchable = onToggleModel && m.id !== 'default' && m.id !== 'auto';
          return <div key={m.id} className={`picker-model-row ${off ? 'is-off' : ''}`}>
            <button type="button" role="menuitemradio" aria-checked={picked} aria-disabled={off || undefined} title={off ? 'Turned off in this project. Turn it on to pick it.' : modelInfo(m) || undefined} onClick={() => { if (!off) choose({ provider: inGroup.provider, model: m.id, effort: null }, !m.efforts.length); }}>
              <span className="picker-text"><strong>{short(inGroup, m)}</strong>{off && <small>Off in this project</small>}</span><Check on={picked} />
            </button>
            {switchable && <button type="button" role="switch" className="picker-switch" aria-checked={!off} aria-label={`Use ${short(inGroup, m)} in this project`} title={off ? 'Turn on for this project' : 'Turn off for this project'} onClick={() => onToggleModel(inGroup.provider, m.id, off)}><i aria-hidden="true"/></button>}
          </div>;
        })}
        {!onAgent && model && inGroup.models.includes(model) && model.efforts.length > 0 && <div className="picker-effort" role="group" aria-label="Effort">
          <span>Effort</span>
          <button type="button" className={!target.effort ? 'is-on' : ''} onClick={() => onChange({ ...target, effort: null })}>Default</button>
          {model.efforts.map((e) => <button type="button" key={e} className={target.effort === e ? 'is-on' : ''} onClick={() => onChange({ ...target, effort: e })}>{e}</button>)}
        </div>}
        <AgentsGroup rows={agents.byGroup[inGroup.key]} />
      </div>}
    </span>
  );
}

// A picture from the project folder (a screenshot the tool took or looked at): small in the chat, big on click.
function WorkImage({ projectId, path }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let live = true;
    window.orqestra?.chat?.workImage?.(projectId, path).then((url) => { if (live) setSrc(url || null); }).catch(() => {});
    return () => { live = false; };
  }, [projectId, path]);
  if (!src) return null;
  return <GalleryImage className="work-thumb" item={{ kind: 'work', projectId, path, name: path }} src={src}/>;
}

function Thumbs({ projectId, paths }) {
  if (!projectId || !paths.length) return null;
  return <span className="work-thumbs">{paths.map(p => <WorkImage key={p} projectId={projectId} path={p}/>)}</span>;
}

// One run of steps: a quiet line that opens to the list of what it ran, read and changed, with its pictures.
function WorkSteps({ steps, projectId }) {
  return (
    <div className="work-row">
      <details className="work-steps">
        <summary><span>{stepsLabel(steps)}</span><span className="work-steps-chevron" aria-hidden="true">›</span></summary>
        <ul>{steps.map((s, i) => <li key={i}><span className="work-step-verb">{s.verb}</span> {s.detail && <code>{s.detail}</code>}</li>)}</ul>
      </details>
      <Thumbs projectId={projectId} paths={stepImages(steps)} />
    </div>
  );
}

// An agent of several starting or ending: a quiet line with its model, like a sub-agent in Claude Code.
function AgentLine({ agent }) {
  const vendor = agent.model ? vendorOf(agent.model, null) : null;
  const what = agent.state === 'started' ? (modelLabel(agent.model) || agent.model) : agent.state === 'done' ? 'finished' : `stopped (${agent.state})`;
  return (
    <div className={`work-agent is-${agent.state === 'started' || agent.state === 'done' ? agent.state : 'stopped'}`}>
      {vendor ? <AILogo id={vendor} size={13} className="work-agent-logo"/> : <span className="work-agent-dot" aria-hidden="true"/>}
      <span className="work-agent-name">{agent.name}</span>
      <span className="work-agent-what">{what}</span>
    </div>
  );
}

// Several AIs at work at the same time: one live row each, with its model and what it does right now.
function LiveTeam({ team }) {
  if (!team.length) return null;
  const doing = { Ran: 'Running', Read: 'Reading', Edited: 'Editing', Wrote: 'Writing', Deleted: 'Deleting', 'Looked for': 'Looking for', 'Searched for': 'Searching for', Opened: 'Opening', Browsed: 'Browsing' };
  return (
    <div className="live-team" aria-label="Working now">
      {team.map((a) => {
        const vendor = a.model ? vendorOf(a.model, null) : null;
        return (
          <div key={a.id} className="live-team-row">
            <span className="live-spinner" aria-hidden="true"/>
            {vendor && <AILogo id={vendor} size={13} className="work-agent-logo"/>}
            <span className="work-agent-name">{a.name}</span>
            {a.model && <span className="live-team-model">{modelLabel(a.model) || a.model}</span>}
            <span className="live-team-now">{a.now ? <>{doing[a.now.verb] || a.now.verb} {a.now.detail && <code>{a.now.detail}</code>}</> : a.task ? `${a.task}…` : 'Thinking…'}</span>
          </div>
        );
      })}
    </div>
  );
}

// The files that changed, folded like the steps: "Changed 3 files ›".
function WorkChanges({ changes, projectId }) {
  const word = { new: 'New', changed: 'Changed', removed: 'Removed' };
  const images = changes.files.filter((f) => f.change !== 'removed').map((f) => f.path).filter((p) => /\.(png|jpe?g|gif|webp)$/i.test(p)).slice(-4);
  return (
    <div className="work-row">
      <details className="work-steps">
        <summary><span>{changesLabel(changes)}</span><span className="work-steps-chevron" aria-hidden="true">›</span></summary>
        <ul>
          {changes.files.map((f) => <li key={f.path}><span className="work-step-verb">{word[f.change]}</span> <code>{f.path}</code></li>)}
          {changes.more > 0 && <li>and {changes.more} more</li>}
        </ul>
      </details>
      <Thumbs projectId={projectId} paths={images} />
    </div>
  );
}

function QuotaCard({ notice, Icon, onRetry, onUsage, busy }) {
  const [resume, setResume] = useState(false);
  const retry = useRef(onRetry);
  retry.current = onRetry;
  const canRetry = Boolean(onRetry) && !busy;
  useEffect(() => {
    if (!resume || !notice.resetsAt || !canRetry) return undefined;
    let timer;
    const check = () => {
      const left = notice.resetsAt - Date.now();
      if (left <= 0) { setResume(false); retry.current?.(); }
      else timer = setTimeout(check, Math.min(left, 60_000));
    };
    check();
    return () => clearTimeout(timer);
  }, [resume, notice.resetsAt, canRetry]);
  return <section className="quota-card" aria-label={notice.title}>
    <div className="quota-card-heading" role="status"><span className="quota-card-icon"><Icon name="clock" size={20}/></span><strong>{notice.title}</strong></div>
    <p>{resume ? `Auto-continuing · ${notice.detail}` : notice.detail}</p>
    {notice.resetsAt && onRetry && <label className="quota-auto"><input type="checkbox" checked={resume} disabled={!canRetry} onChange={e => setResume(e.target.checked)}/><span>Auto-continue when limits reset</span></label>}
    {resume && <p className="quota-auto-hint">Keep this chat open to continue automatically.</p>}
    <div className="quota-card-actions">
      {onRetry && <button type="button" className="quota-button" disabled={!canRetry} onClick={() => { setResume(false); onRetry(); }}>Try again</button>}
      {onUsage && !notice.service && <button type="button" className="quota-button quota-button-primary" onClick={onUsage}><Icon name="clock" size={16}/>Open usage settings</button>}
    </div>
  </section>;
}

export function AssistantMessage({ m, Icon, onAccounts, onUsage, onAnswer, busy, renderPlan, renderPlanRequest, onRetry, onShare, onContinueTeam, projectId, notify, who: whoGiven = 'Manager' }) {
  // Work directly: Claude Code (or Codex) worked in the folder itself, not the Manager.
  const direct = /works directly/.test(m.routedReason || '');
  const who = direct ? 'Work directly' : whoGiven;
  // "Auto" shows which model it chose once the tool says so.
  const modelName = m.model && m.model !== 'default' && m.model !== 'auto' ? m.model : null;
  const label = direct
    ? [m.providerName, modelName].filter(Boolean).join(' · ')
    : m.routed
    ? `Auto → ${[m.providerName, modelName].filter(Boolean).join(' · ')}`
    : [m.providerName, m.auto ? `Auto${modelName ? ` → ${modelName}` : ''}` : modelName, m.effort].filter(Boolean).join(' · ');
  const usage = m.status === 'done' ? usageLine(m) : '';
  // Facts saved to project memory are not part of the reply's text.
  const remembered = m.status === 'done' ? parseRemember(m.text) : { text: m.text, facts: [] };
  const source = remembered.text;
  const asked = m.status === 'done' ? parseQuestion(source) : { body: visibleText(source), question: null, questions: [] };
  const planned = m.status === 'done' && !asked.question ? parsePlan(source) : { body: asked.body, plan: null };
  const requested = m.status === 'done' && !asked.question && !planned.plan ? parsePlanRequest(source) : { body: planned.body, brief: null };
  const quota = quotaNotice(m);
  const rawBody = requested.brief ? requested.body : planned.plan ? planned.body : asked.body;
  const body = quota ? withoutQuotaError(rawBody, m.error) : rawBody;
  // Teams answers (m.readOnly) are informational: no plan, plan request or question in them is offered.
  const question = m.readOnly ? null : asked.question;
  const questions = question ? asked.questions : [];
  const plan = m.readOnly ? null : planned.plan;
  const brief = m.readOnly ? null : requested.brief;
  // The model and level under the reply (or "Orqestra AI · 2 models") opens who made it, from its real calls.
  const [showRoute, setShowRoute] = useState(false);
  const facts = m.status !== 'streaming' && !direct ? chatFacts(m) : null;
  const hasFacts = Boolean(facts && (facts.sections.length || facts.about.length));
  return (
    <MarkdownImages.Provider value={projectId ? { projectId, base: '' } : null}>
    <div className={`message message-manager message-live message-${m.status}`}>
      {m.agent?.name && <div className="message-agent"><Icon name="robot" size={14}/><span>{m.agent.name}</span></div>}
      <div className="message-body md-body">{(/^(Answering in chat:|The previous AI reached)/.test(m.routedReason || '')) && <p className="live-note" role="status">{m.routedReason}</p>}
        {(() => {
          // Work directly: steps fold into one line each, like Claude Code ("Ran 3 commands ›").
          const segments = splitSteps(body);
          if (!segments.some((s) => s.kind !== 'text')) return <Markdown text={body} streaming={m.status === 'streaming'} />;
          return segments.map((s, i) => (s.kind === 'text' ? <Markdown key={i} text={s.text} streaming={m.status === 'streaming' && i === segments.length - 1} /> : s.kind === 'changes' ? <WorkChanges key={i} changes={s} projectId={projectId} /> : s.kind === 'agent' ? <AgentLine key={i} agent={s} /> : <WorkSteps key={i} steps={s.steps} projectId={projectId} />));
        })()}
      </div>
      {m.status === 'streaming' && <LiveTeam team={liveTeam(m.agents, splitSteps(body))} />}
      {m.status === 'streaming' && <LiveStatus status={liveStatus(m, (() => { const last = splitSteps(body).at(-1); return last?.kind === 'steps' ? liveLabel(last.steps.at(-1)) : null; })())} since={m.startedAt} />}
      {m.status === 'stopped' && <div className="live-note">Stopped.</div>}
      {quota && <QuotaCard notice={quota} Icon={Icon} onRetry={onRetry} onUsage={onUsage || onAccounts} busy={busy}/>}
      {m.status === 'failed' && !quota && (
        (() => { const f = failureView(m); return (
          <div className={`reply-failure is-${f.kind}`} role="alert">
            <Icon name={f.kind === 'offline' ? 'globe' : 'info'} size={15}/>
            <div className="reply-failure-text">
              <strong>{f.title}</strong>
              <span>{f.text}</span>
              {f.detail && <small>{f.detail}</small>}
            </div>
            <div className="reply-failure-actions">
              {['not_installed', 'not_signed_in', 'not_subscription'].includes(m.reason) && <button type="button" className="button" onClick={onAccounts}>Open AI settings</button>}
              {onRetry && <button type="button" className="button" disabled={busy} onClick={onRetry}>Try again</button>}
            </div>
          </div>); })()
      )}
      {m.status === 'failed' && m.fallback && <div className="message-body team-fallback">{m.fallback}</div>}
      {plan && renderPlan && renderPlan(plan, m)}
      {brief && renderPlanRequest && renderPlanRequest(brief, m)}
      {question && !m.answered && <QuestionCard questions={questions} disabled={busy} onAnswer={(choices) => onAnswer(m.id, answersFor(questions, choices), answeredSummary(questions, choices))}/>}
      {question && m.answered && <div className="question-answered-list">{(m.answered.items || [{ question: question.question, answer: m.answered.kind === 'skip' ? 'Skipped — the Manager decides' : m.answered.label }]).map((item, i) => <div key={i} className="question-answered"><span>{item.question}</span><strong>{item.answer}</strong></div>)}</div>}
      {remembered.facts.length > 0 && <div className="memory-saved" title={remembered.facts.join('\n')}><Icon name="spark" size={13}/> Remembered</div>}
      {direct && m.status === 'done' && onContinueTeam && <button type="button" className="continue-team" onClick={onContinueTeam} title="The team writes the result from the files in the project folder, and every connected AI reviews it until all approve">Continue with the team</button>}
      {m.status !== 'streaming' && <MessageActions text={body} usage={[who, label, usage].filter(Boolean).join(' · ')} label={facts?.label ? <WhoLabel label={facts.label}/> : (m.providerName || '')} onRetry={quota ? null : onRetry} onShare={onShare} Icon={Icon} notify={notify} document={projectId && m.status === 'done' && looksLikeDocument(body) ? { projectId, text: body } : null} details={hasFacts ? { open: showRoute, toggle: () => setShowRoute((v) => !v) } : null} />}
      {showRoute && hasFacts && <ReplyDetails facts={facts} />}
    </div>
    </MarkdownImages.Provider>
  );
}

// Under a reply, like Claude and ChatGPT: copy the answer, try it again, and who answered with which model.
export function MessageActions({ text, usage, label, onRetry, Icon, onEdit, onShare, document: doc = null, notify, details = null }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 1500); };
    const api = window.orqestra?.chat?.copy;
    const clean = stripNotes(text).trim();
    (api ? api(clean) : navigator.clipboard?.writeText(clean) || Promise.reject()).then(done).catch(() => {});
  };
  return <div className="message-actions">
    {text && <button type="button" className="action-button" title={copied ? 'Copied' : 'Copy'} aria-label={copied ? 'Copied' : 'Copy'} onClick={copy}><Icon name={copied ? 'check' : 'copy'} size={15} /></button>}
    {onEdit && <button type="button" className="action-button" title="Edit: put this message back in the box" aria-label="Edit" onClick={onEdit}><Icon name="edit" size={15} /></button>}
    {onRetry && <button type="button" className="action-button" title="Retry: ask again for a new answer" aria-label="Retry" onClick={onRetry}><Icon name="retry" size={15} /></button>}
    {onShare && <button type="button" className="action-button" title="Share with the team: post this answer in the team chat as a Manager summary" aria-label="Share with team" onClick={onShare}><Icon name="link" size={15} /></button>}
    {doc && <OpenAs source={doc} notify={notify} compact />}
    {label && (details
      ? <button type="button" className="message-who message-who-button" aria-expanded={details.open} title="Who made this reply: models, levels, tokens, cost and time" onClick={details.toggle}>{label}</button>
      : <span className="message-who" title={usage || undefined}>{label}</span>)}
  </div>;
}

// What the chat shows after the questions were answered (kept on the message as `answered`).
function answeredSummary(questions, choices) {
  const answer = (c) => (c.kind === 'skip' ? 'Skipped — the Manager decides' : c.label);
  return { kind: choices.every((c) => c.kind === 'skip') ? 'skip' : 'answers', label: answer(choices[0]), items: questions.map((q, i) => ({ question: q.question, answer: answer(choices[i]) })) };
}

// Questions from the Manager, one at a time like Lovable: a click on an option answers it and shows the
// next question; the last answer sends them all as one message. "Write your own" takes free text, and
// "Let the Manager decide" leaves that choice to the Manager. Back goes to the previous question.
export function QuestionCard({ questions, onAnswer, disabled }) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState(() => questions.map(() => null));
  const [own, setOwn] = useState('');
  const q = questions[step];
  const total = questions.length;
  const answer = (choice) => {
    if (disabled) return;
    const next = answers.map((a, i) => (i === step ? choice : a));
    setAnswers(next);
    setOwn('');
    if (step + 1 < total) setStep(step + 1);
    else onAnswer(next);
  };
  const back = () => { if (step > 0) { setStep(step - 1); const prev = answers[step - 1]; setOwn(prev?.kind === 'own' ? prev.text : ''); } };
  const picked = answers[step];
  return (
    <div className="question-card question-steps" role="group" aria-label={q.question}>
      {total > 1 && <div className="question-progress">
        <span>Question {step + 1} of {total}</span>
        <span className="question-dots" aria-hidden="true">{questions.map((_, i) => <i key={i} className={i < step ? 'is-done' : i === step ? 'is-current' : ''} />)}</span>
      </div>}
      <div className="question-title" key={`t${step}`}>{q.question}</div>
      <div className="question-options question-step" key={`o${step}`}>
        {q.options.map((o, i) => (
          <button type="button" key={i} disabled={disabled} className={`question-option ${picked?.kind === 'option' && picked.index === i ? 'is-selected' : ''} ${i === q.recommended ? 'is-pick' : ''}`} onClick={() => answer({ kind: 'option', index: i, label: o.label })}>
            <span className="question-text">
              <strong>{o.label}{i === q.recommended && <em className="question-pick">Manager's pick</em>}</strong>
              {o.description && <small>{o.description}</small>}
            </span>
            <span className="question-go" aria-hidden="true">→</span>
          </button>
        ))}
        <form className="question-option question-own" onSubmit={(e) => { e.preventDefault(); if (own.trim()) answer({ kind: 'own', text: own, label: own.trim() }); }}>
          <input className="question-own-input" type="text" maxLength={2000} placeholder="Write your own…" aria-label="Write your own answer" value={own} onChange={(e) => setOwn(e.target.value)} disabled={disabled}/>
          <button type="submit" className="shell-button primary" disabled={disabled || !own.trim()}>{step + 1 < total ? 'Next' : 'Send'}</button>
        </form>
      </div>
      <div className="question-actions">
        {step > 0 && <button type="button" className="shell-button question-back" disabled={disabled} onClick={back}>Back</button>}
        <button type="button" className="shell-button" disabled={disabled} onClick={() => answer({ kind: 'skip', label: 'Skipped' })}>{total > 1 ? 'Let the Manager decide' : 'Skip'}</button>
      </div>
    </div>
  );
}

// A reply waits for the person: a web search would send words from the message outside this computer. Discreet,
// above the composer like the access card; the reply continues by itself after the answer (App.jsx answerWebSearch).
export function WebSearchCard({ ask, onAnswer }) {
  if (!ask) return null;
  return (
    <section className="chat-access-request web-search-request" role="group" aria-label="Allow web search">
      <strong>Search the web?</strong>
      <p>{ask.reason}</p>
      {ask.sends.length > 0 && <p className="web-search-sends">Sent to {ask.to}:{ask.sends.map((q, i) => <q key={i}>{q}</q>)}</p>}
      <div className="chat-access-actions">
        <button type="button" className="button" onClick={() => onAnswer('deny')} title="Answer without searching. Nothing is sent.">Deny</button>
        <button type="button" className="button" onClick={() => onAnswer('standing')} title="Always allow web search in this project. You can turn it off in Settings → Permissions.">Always allow</button>
        <button type="button" className="button primary-button" onClick={() => onAnswer('once')} title="Allow web search for this message only.">Allow</button>
      </div>
    </section>
  );
}
