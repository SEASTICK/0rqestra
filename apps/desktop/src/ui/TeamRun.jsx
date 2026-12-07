// The Manager's plan, and the team working on it, as cards in the chat.
import React, { useEffect, useState } from 'react';
import { ActivityLog, Working } from './Activity.jsx';
import { runFacts } from './reply-facts.mjs';
import { LiveStatus, ReplyDetails, WhoLabel } from './ReplyFacts.jsx';
import { directReply, elapsed, runUsage, slowText, TEAM_ROLES, textParts, TOOL_NAMES, workingNow } from './live-chat.mjs';
import { resetText, switchText } from './backup-ui.mjs';
import { Markdown } from './Markdown.jsx';
import { githubLine, runEndMessage, runFiles, runStatusLine } from './calm-run.mjs';

const STATUS_LABEL = {
  waiting: 'Waiting', queued: 'Queued (agent busy)', working: 'Working', waiting_context: 'Waiting for context', reviewing: 'In review', done: 'Done', unverified: 'Done, not reviewed',
  failed: 'Failed', blocked: 'Blocked', stopped: 'Stopped',
};
// Short by default, like Claude and Codex: one line per task, the rest behind "Show more".
function More({ children, label = 'Show more' }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="show-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : label}</button>
    {open && <div className="show-more-body">{children}</div>}
  </>;
}

// Phase 7.1: a review waiting for a free reviewer (the runner's note) is shown as queued, not as in review.
const queuedReview = (t) => t.status === 'reviewing' && /^Review queued/.test(t.note || '');

const RUN_LABEL = { running: 'The team is working', done: 'Finished', failed: 'Did not finish', stopped: 'Stopped' };

// Live Sync phase 3: what the shared task register said about this plan before it is assigned
// (main/teams/task-registry.ts). blocked: a teammate holds a file, so the plan waits or changes;
// warn: a file or work area overlaps a teammate's planned or active task, for a person to review.
function Coordination({ coordination, onRecheck, onReplan }) {
  if (!coordination) return null;
  if (coordination.checking && !coordination.result) return <div className="plan-coord" role="status">Checking your team's planned and active work…</div>;
  const r = coordination.result;
  if (!r || r.kind === 'solo') return null;
  const recheck = onRecheck && <button type="button" className="shell-button" disabled={coordination.checking} onClick={onRecheck}>{coordination.checking ? 'Checking…' : 'Check again'}</button>;
  if (r.kind === 'clear') return <div className="plan-coord plan-coord-clear" role="status">No overlap with your team's planned or active work.</div>;
  if (r.kind === 'unavailable' || r.kind === 'not_allowed') return <div className="plan-coord plan-coord-warn" role="status"><p>{r.message}</p>{r.kind === 'unavailable' && <div className="plan-coord-actions">{recheck}</div>}</div>;
  const theirs = (xs) => [...new Set(xs.map((o) => o.theirs.replace(/^(folder|product):/, '')))].join(', ');
  return (
    <div className={`plan-coord ${r.kind === 'blocked' ? 'plan-coord-blocked' : 'plan-coord-warn'}`} role="alert">
      <strong>{r.kind === 'blocked' ? 'Waits for a teammate' : 'Possible overlap — review before you start'}</strong>
      <ul>
        {(r.blocking || []).map((b, i) => <li key={`b-${i}`}><span className="plan-coord-kind">Reserved</span> {theirs(b.overlaps)} · <strong>{b.name}</strong>, “{b.task || 'a team run'}”{b.branch ? ` on ${b.branch}` : ''}{b.tasks?.length ? <small> Needed by {b.tasks.map((t) => `“${t.title}”`).join(', ')}</small> : null}</li>)}
        {(r.warnings || []).map((w, i) => <li key={`w-${i}`}><span className="plan-coord-kind">{w.kind === 'file' ? 'Same file' : 'Same area'}</span> {theirs(w.overlaps)} · <strong>{w.other.yours ? 'you' : w.other.name}</strong>, “{w.other.title || 'a task'}” ({w.other.status === 'active' ? 'working' : w.other.status})<small> Your task “{w.taskTitle}”</small></li>)}
      </ul>
      <p className="plan-coord-advice">{r.kind === 'blocked' ? 'Start when the files are free (Check again), or ask the Manager to plan around them.' : 'Split the work with the Manager, or review it and start anyway.'}</p>
      <div className="plan-coord-actions">{recheck}{onReplan && <button type="button" className="shell-button" onClick={onReplan}>{r.kind === 'blocked' ? 'Ask the Manager to plan around them' : 'Ask the Manager to split the work'}</button>}</div>
    </div>
  );
}

export function PlanCard({ plan, assignments, startedRunId, busy, onStart, onTree, plannedBy, summary, autoStart = false, onAutoStart, coordination = null, onRecheck, onReplan, kept = [] }) {
  // Roles the app cannot create (only the plan's team roles are made automatically) and no agent has.
  const missing = [...new Set(assignments.filter((t) => !t.agent && !TEAM_ROLES.includes(t.role)).map((t) => t.role))];
  const [details, setDetails] = useState(false);
  const inTeam = (name) => (plan.team || []).some((m) => m.name.toLowerCase() === String(name).toLowerCase());
  const who = (t) => (t.planned && inTeam(t.planned) ? t.planned : t.agent?.name || t.planned || (plan.team || []).find((m) => m.role === t.role)?.name || t.role);
  const coord = coordination?.result?.kind;
  return (
    <div className="plan-card" role="group" aria-label="Plan">
      <div className="plan-head"><span className="plan-eyebrow">{plannedBy ? `Plan by ${plannedBy}` : 'Plan'}</span><strong>{plan.goal}</strong></div>
      <ol className="plan-tasks">
        {assignments.map((t) => (
          <li key={t.id} className="plan-task">
            <div className="plan-task-main"><strong>{t.title}</strong><span className="plan-agent">{who(t)}</span></div>
            {details && <div className="plan-task-goal">{t.goal}</div>}
          </li>
        ))}
      </ol>
      {kept.length > 0 && <p className="plan-kept" role="note">Kept from the earlier run, so nothing is left out: {kept.join(', ')}.</p>}
      {!startedRunId && <Coordination coordination={coordination} onRecheck={onRecheck} onReplan={onReplan}/>}
      <div className="plan-actions">
        <button type="button" className="show-more" aria-expanded={details} onClick={() => setDetails(!details)}>{details ? 'Less' : 'Details'}</button>
        {onAutoStart && !startedRunId && <label className="plan-auto" title="Plans in this project wait for you to press Start"><input type="checkbox" checked={!autoStart} onChange={(e) => onAutoStart(!e.target.checked)}/> Confirm before starting</label>}
        {missing.length > 0 && <button type="button" className="shell-button" onClick={onTree}>Set up {missing.join(', ')}</button>}
        {startedRunId
          ? <span className="plan-started">Started</span>
          : <button type="button" className="shell-button primary" disabled={busy || missing.length > 0 || coord === 'blocked'} onClick={onStart}>{coord === 'blocked' ? 'Waiting for files' : coord === 'warn' ? 'Start anyway' : 'Start'}</button>}
      </div>
    </div>
  );
}

// Tokens per agent and for the whole run, including planning (Stage 3).
function UsageDetails({ run }) {
  const u = runUsage(run);
  if (!u || !u.calls) return null;
  return (
    <details className="team-usage">
      <summary>Usage: {u.total} · {u.calls} call{u.calls === 1 ? '' : 's'}{u.retries ? ` · ${u.retries} retr${u.retries === 1 ? 'y' : 'ies'}` : ''}{u.contextRequests ? ` · ${u.contextRequests} context request${u.contextRequests === 1 ? '' : 's'}` : ''}</summary>
      <ul>
        {u.rows.map((r) => <li key={r.label}><span>{r.label}</span><small>{r.calls} call{r.calls === 1 ? '' : 's'}{r.kinds ? ` (${r.kinds})` : ''} · {r.text}</small></li>)}
      </ul>
      {u.partial && <p className="team-usage-note">Partial: some calls did not report their tokens, so the totals leave them out.</p>}
    </details>
  );
}

const TOOL_NAME = TOOL_NAMES;

// The run's models under its card, like a chat reply: "Orqestra AI · 3 models · 4 agents", which opens who planned,
// worked and reviewed, from the runner's real calls.
function RunWho({ run }) {
  const [open, setOpen] = React.useState(false);
  const facts = runFacts(run);
  if (!facts?.label || !facts.sections.length) return null;
  return <div className="run-who">
    <button type="button" className="message-who message-who-button" aria-expanded={open} title="Who did this work: models, roles, levels, tokens, cost and time" onClick={() => setOpen((v) => !v)}><WhoLabel label={facts.label}/></button>
    {open && <ReplyDetails facts={facts} title="Who did this work" />}
  </div>;
}

const CHECK_LABEL = { passed: 'Passed', failed: 'Failed', blocked: 'Blocked', not_run: 'Not run' };

// Phase 7: the run's changes checked together (imports between the files), one line on the card.
function IntegrationLine({ integration }) {
  if (!integration || integration.state === 'not_run') return null;
  return <p className={`team-integration check-${integration.state}`} role="status">
    <strong>Integration check: {CHECK_LABEL[integration.state]}</strong> · {integration.note}
    {integration.problems.length > 0 && <small className="team-problems"> {integration.problems.slice(0, 2).join(' · ')}</small>}
  </p>;
}

// Phase 7: the run's detailed log (main/access ChangeLedger, through access:run-details), opened on request in this
// project's window only. Each task's verification (passed, failed, blocked, not run), and every agent answer and
// request with its tokens. It is shown here for the person; it is never sent to the Manager.
export function RunDetails({ load, nameOf }) {
  const [state, setState] = useState({ open: false, data: null, error: null });
  const open = async () => {
    if (state.open) { setState((s) => ({ ...s, open: false })); return; }
    setState({ open: true, data: null, error: null });
    try { setState({ open: true, data: await load(), error: null }); } catch (e) { setState({ open: true, data: null, error: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); }
  };
  const results = Object.entries(state.data?.results || {}).filter(([id]) => id !== 'integration');
  const answers = (state.data?.details || []).filter((d) => !String(d.kind).startsWith('usage:'));
  const usage = (state.data?.details || []).filter((d) => String(d.kind).startsWith('usage:'));
  return <div className="run-details">
    <button type="button" className="show-more" aria-expanded={state.open} onClick={open}>{state.open ? 'Hide detailed log' : 'Detailed log'}</button>
    {state.open && <div className="show-more-body run-details-body">
      {!state.data && !state.error && <small>Loading…</small>}
      {state.error && <small className="team-problems">{state.error}</small>}
      {state.data && <>
        {state.data.results?.integration && <p className="team-skills">Integration check: {CHECK_LABEL[state.data.results.integration.state] || state.data.results.integration.state} · {state.data.results.integration.note}</p>}
        {results.map(([id, r]) => <div key={id} className="run-details-task">
          <strong>{id} · {r.status}</strong>{r.summary ? <small> {r.summary}</small> : null}
          <ul>{(r.verification || []).map((v, i) => <li key={i} className={`check-${v.state}`}><span className="run-details-state">{CHECK_LABEL[v.state] || v.state}</span> {v.check}</li>)}</ul>
        </div>)}
        {answers.length > 0 && <details><summary>{answers.length} agent answer{answers.length === 1 ? '' : 's'}</summary>
          <ol className="run-details-log">{answers.map((d, i) => <li key={i}><small>{d.taskId} · {d.kind} · {nameOf ? nameOf(d.agent) || d.agent : d.agent}{d.attempt ? ` · attempt ${d.attempt}` : ''} · {d.outcome}</small><pre>{d.text}</pre></li>)}</ol>
        </details>}
        {usage.length > 0 && <details><summary>{usage.length} request{usage.length === 1 ? '' : 's'} with tokens</summary>
          <ul className="run-details-log">{usage.map((d, i) => <li key={i}><small>{d.taskId} · {d.kind.slice(6)} · {d.agent}{d.tool ? ` · ${TOOL_NAME[d.tool] || d.tool}` : ''}{d.model ? ` · ${d.model}` : ''} · {d.outcome} · in {d.tokens?.input ?? '–'}{d.tokens?.cached != null ? ` (cached ${d.tokens.cached})` : ''} / out {d.tokens?.output ?? '–'}{d.timing ? ` · first output ${d.timing.firstOutputMs != null ? `${(d.timing.firstOutputMs / 1000).toFixed(1)} s` : '–'}, total ${(d.timing.durationMs / 1000).toFixed(1)} s${d.timing.queueMs ? `, queued ${(d.timing.queueMs / 1000).toFixed(1)} s` : ''}` : ''}</small></li>)}</ul>
        </details>}
        {!results.length && !answers.length && <small>Nothing logged for this run yet.</small>}
      </>}
    </div>}
  </div>;
}

// Why a failed or blocked task stopped (main/team/recovery.ts). Runs saved before reasons existed
// get one from the task's note, so they still show what the app saw and offer the Manager's help.
export function taskReason(t) {
  if (t.reason) return t.reason;
  if (!['failed', 'blocked'].includes(t.status)) return null;
  if (t.note === 'An earlier task it needs did not finish.') return { kind: 'dependency', title: 'Waiting for an earlier task to pass. Retry that task first.', detail: t.note };
  if (t.review && !t.review.approved && t.review.problems?.length) return { kind: 'review_rejected', title: 'The reviewer did not approve the work.', detail: t.review.problems.join(' '), findings: t.review.problems };
  return { kind: 'unknown', title: t.note || 'The task did not finish, and the app recorded no reason.', detail: t.note || 'No details were recorded.' };
}

// What helps next for each reason, and whether Retry needs something first. `recovery` comes from App:
// providerReady(tool), onSignIn(tool), onRecheck(), onConfigure(agentId, role), onRetry(taskId) → result,
// onTellManager(text), onAccess(), busy (a retry is being checked or started).
function TaskRecovery({ run, task, reason, nameOf, recovery, onReplan }) {
  const [open, setOpen] = useState(null);
  const [check, setCheck] = useState(null);
  const [pending, setPending] = useState(false);
  const shown = check?.reason || reason;
  const kind = shown.kind;
  // A signed-out tool: check it again now, so "ready" is never based on an earlier status.
  useEffect(() => { if (kind === 'signed_out') recovery?.onRecheck?.(); }, [kind]);
  const providerReady = shown.provider ? recovery?.providerReady?.(shown.provider) : true;
  const canRetry = Boolean(recovery?.onRetry) && kind !== 'dependency' && run.status !== 'running' && !recovery?.busy && !pending && !(kind === 'signed_out' && !providerReady);
  const retry = async (opts) => {
    if (!canRetry) return;
    setPending(true);
    setCheck(null);
    try {
      const r = await recovery.onRetry(task.id, opts && opts.switchTo ? opts : undefined);
      if (r && r.ok === false) setCheck({ reason: r.reason || { kind: 'unknown', title: r.message || 'The retry did not start.', detail: r.message || '' } });
    } catch (e) {
      setCheck({ error: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    } finally {
      setPending(false);
    }
  };
  const tool = shown.provider ? TOOL_NAME[shown.provider] || shown.provider : null;
  const button = (label, onClick, primary = false, disabled = false) => <button type="button" className={`shell-button ${primary ? 'primary' : ''}`} disabled={disabled} onClick={onClick}>{label}</button>;
  const retryLabel = pending ? 'Checking…' : kind === 'review_rejected' ? 'Retry task' : 'Retry';
  const computerNeed = (shown.needs || []).some((n) => /computer access|read access|granted folder|approved check/i.test(n)) || /computer access|read access/i.test(shown.detail || '');
  return (
    <div className={`task-recovery reason-${kind}`} role="group" aria-label={`What happened to ${task.title}`}>
      <p className="recovery-title">{check?.reason && check.reason !== reason ? <strong>Not retried: </strong> : null}{shown.title}</p>
      {kind === 'signed_out' && <p className="recovery-line">{providerReady ? `${tool} is ready now. Retry to continue.` : `Sign in to ${tool}, then come back here.`}</p>}
      {kind === 'usage_limit' && <p className="recovery-line">{[resetText(shown.resetsAt), shown.backup ? `${shown.backup.name} (${TOOL_NAME[shown.backup.tool] || shown.backup.tool}) continues from the last checkpoint; finished work is kept.` : 'Finished work is kept. Retry when the limit has reset, or set backup agents in this agent’s settings.'].filter(Boolean).join(' ')}</p>}
      {kind === 'needs_context' && shown.needs?.length > 0 && <div className="recovery-needs"><span>What is needed from you or the Manager:</span><ul>{shown.needs.map((n) => <li key={n}>{n}</li>)}</ul></div>}
      {kind === 'dependency' && <p className="recovery-line">Nothing to do here: it runs once {shown.after?.length ? shown.after.map((id) => `“${run.tasks.find((x) => x.id === id)?.title || id}”`).join(', ') : 'the tasks before it'} pass{shown.after?.length === 1 ? 'es' : ''}.</p>}
      {open === 'conflict' && kind === 'reservation' && <div className="recovery-panel">
        {shown.conflicts?.length ? <ul>{shown.conflicts.map((c, i) => <li key={`${c.name}-${i}`}><strong>{c.name}</strong> is working on “{c.task || 'a team run'}”{c.branch ? ` on branch ${c.branch}` : ''}.<br/><small>Their reservation: {[...new Set(c.overlaps.map((o) => o.theirs))].join(', ')} · overlaps your {[...new Set(c.overlaps.map((o) => o.yours))].join(', ')}</small></li>)}</ul>
          : <p>No teammate details were reported. {shown.detail}</p>}
        <p className="recovery-line">Retry checks the reservation again and starts only when it is free. To work on other files instead, ask the Manager to change the plan.</p>
      </div>}
      {open === 'findings' && kind === 'review_rejected' && <div className="recovery-panel">
        <p><strong>{shown.reviewer || 'The reviewer'}</strong> asked for:</p>
        <ul>{(shown.findings || []).map((f) => <li key={f}>{f}</li>)}</ul>
        <p className="recovery-line">Retry task sends these findings and the last version to {shown.agentName || 'the agent'}, and the result is reviewed again.</p>
      </div>}
      {check?.error && <div className="setup-error" role="alert"><span>{check.error}</span></div>}
      <div className="recovery-actions">
        {kind === 'signed_out' && !providerReady && recovery?.onSignIn && button(`Sign in to ${tool}`, () => recovery.onSignIn(shown.provider), true)}
        {kind === 'signed_out' && recovery?.onRecheck && button('Check again', () => recovery.onRecheck())}
        {kind === 'usage_limit' && shown.backup && recovery?.onRetry && button(pending ? 'Switching…' : `Switch to ${shown.backup.name}`, () => retry({ switchTo: shown.backup.id }), true, !canRetry)}
        {kind === 'usage_limit' && recovery?.onSignIn && button('See usage', () => recovery.onSignIn(shown.provider))}
        {['agent_missing', 'model_unavailable'].includes(kind) && recovery?.onConfigure && button(shown.agentId ? `Configure ${shown.agentName || nameOf?.(shown.agentId) || 'agent'}` : 'Configure agent', () => recovery.onConfigure(shown.agentId || null, shown.role || task.role), true)}
        {kind === 'reservation' && button(open === 'conflict' ? 'Hide conflict' : 'View conflict', () => setOpen(open === 'conflict' ? null : 'conflict'), true)}
        {kind === 'review_rejected' && button(open === 'findings' ? 'Hide findings' : 'See findings', () => setOpen(open === 'findings' ? null : 'findings'), true)}
        {kind === 'needs_context' && recovery?.onTellManager && button('Answer the Manager', () => recovery.onTellManager(`For the task “${task.title}”: ${(shown.needs || []).join(' ')}\n\nHere is what you need: `), true)}
        {kind === 'needs_context' && computerNeed && recovery?.onAccess && button('Open Computer access', () => recovery.onAccess())}
        {kind !== 'dependency' && recovery?.onRetry && button(retryLabel, retry, false, !canRetry)}
        {['unknown', 'reservation', 'needs_context', 'limit'].includes(kind) && onReplan && button(kind === 'unknown' ? 'Ask the Manager to fix it' : 'Ask the Manager to change the plan', onReplan)}
      </div>
      {(shown.detail || check?.error) && <details className="recovery-details"><summary>Technical details</summary><pre>{[shown.detail, shown.agentName ? `Agent: ${shown.agentName}` : '', shown.model ? `Model: ${shown.model}` : '', shown.provider ? `Tool: ${tool}` : ''].filter(Boolean).join('\n')}</pre></details>}
    </div>
  );
}

// `changes` is { pending, current } for this run (main/access): files it delivered that wait to be
// applied, and how many of them this run's review could still apply.
export function TeamRunCard({ run, nameOf, onStop, onPause, onOpenFolder, onReplan, onPreview, onUndo, onReview, onDetails, changes, recovery, toolOf = () => null }) {
  const running = run.status === 'running';
  const now = workingNow(run, toolOf);
  return (
    <div className={`team-card team-${run.status}`} role="status" aria-live="polite">
      <div className="team-head">
        {running
          ? <Working label={run.direct ? `${run.direct.name} is working` : RUN_LABEL.running} since={run.startedAt} className="team-working" />
          : <><span className="team-dot"/><strong>{RUN_LABEL[run.status] || run.status}</strong>{run.startedAt && run.endedAt ? <span className="team-took">in {elapsed(run.endedAt - run.startedAt)}</span> : null}</>}
        <span className="team-goal">{run.goal}</span>
      </div>
      {running && run.coordination && <p className="plan-coord plan-coord-warn" role="status">{run.coordination.message}</p>}
      {run.direct && <DirectReply run={run} nameOf={nameOf} />}
      <ul className="team-tasks">
        {run.tasks.map((t) => (
          <li key={t.id} className={`team-task task-${t.status}`}>
            <span className={`team-chip chip-${t.status}${queuedReview(t) ? ' chip-queued' : ''}`}>{queuedReview(t) ? 'Review queued' : STATUS_LABEL[t.status] || t.status}</span>
            <div className="team-task-main">
              <strong>{t.title}</strong>
              {(t.agentId || t.plannedAgentId) && <span>{nameOf(t.agentId || t.plannedAgentId)}{((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId)) ? ` · ${TOOL_NAME[((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))] || ((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))}` : ''}</span>}
              {(t.note || t.files.length > 0 || t.brief?.summary) && <More label="Details">
              {t.note && <small className="team-note-full">{t.note}</small>}
              {(t.skills || []).filter((s) => s.loaded.length || s.refused.length).map((s) => <small key={`${s.agentId}-${s.kind}`} className="team-skills">
                {s.kind === 'review' ? 'Review' : 'Work'} · {nameOf(s.agentId)}: {s.loaded.length ? `skills loaded: ${s.loaded.map((x) => x.name).join(', ')}` : 'no skills loaded'}{s.refused.length ? ` · not available to this agent: ${s.refused.join(', ')}` : ''}
              </small>)}
              {t.brief?.summary && <small className="team-brief">{t.brief.summary}{t.brief.unresolved?.length ? ` · Open: ${t.brief.unresolved.slice(0, 2).join('; ')}` : ''}</small>}
              {t.review && !t.review.approved && t.review.problems.length > 0 && <small className="team-problems">Review: {t.review.problems.slice(0, 3).join(' · ')}</small>}
              {t.files.length > 0 && <div className="plan-files">{t.files.map((f) => <code key={f.path}>{f.path}</code>)}</div>}
              {((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId)) && <small className="team-skills">Runs on {TOOL_NAME[((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))] || ((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))}{t.attempt > 1 ? ` · attempt ${t.attempt}` : ''}</small>}
              </More>}
              {running && ['working', 'reviewing'].includes(t.status) && (run.slow || []).filter((x) => x.taskId === t.id && (x.kind === 'review') === (t.status === 'reviewing')).slice(-1).map((x) => <p key="slow" className="task-switch task-slow" role="status">{slowText(x)}</p>)}
              {(t.switches || []).map((sw, i) => <p key={`sw-${i}`} className="task-switch" role="status">{switchText(sw)}{resetText(sw.resetsAt) ? ` ${resetText(sw.resetsAt)}` : ''}</p>)}
              {!running && taskReason(t) && <TaskRecovery key={`${t.id}-${run.retriedAt || 0}`} run={run} task={t} reason={taskReason(t)} nameOf={nameOf} recovery={recovery} onReplan={onReplan}/>}
            </div>
          </li>
        ))}
      </ul>
      {run.summary && <p className="team-summary">{run.summary}</p>}
      {!running && <IntegrationLine integration={run.integration} />}
      {!running && (run.capacity || []).map((c) => <p key={c.kind} className="team-integration check-blocked" role="status"><strong>{c.kind === 'provider' ? 'Provider limit' : c.kind === 'security-review' ? 'Security review' : 'Review capacity'}:</strong> {c.message}</p>)}
      {!running && run.slowCalls > 0 && <p className="team-integration" role="status">{run.slowCalls} request{run.slowCalls === 1 ? ' was' : 's were'} slow to answer (no output for over a minute). See the detailed log for the times.</p>}
      <RunWho run={run} />
      <div className="run-more"><More label="Activity"><ActivityLog run={run} nameOf={nameOf} /><UsageDetails run={run}/></More>{onDetails && !run.direct && <RunDetails load={onDetails} nameOf={nameOf} />}</div>

      {!running && changes?.current > 0 && <p className="team-pending">Changes are ready to apply to your folder.</p>}
      {run.undone && <p className="team-undone">Changes undone.</p>}
      <div className="team-foot">
        <span>{running ? `${run.tasks.filter((t) => t.status === 'done' || t.status === 'unverified').length} of ${run.tasks.length} done${now.tools > 1 ? ` · ${now.tools} AIs working at the same time` : ''}` : ''}</span>
        <span className="team-actions">
          {running && onPause && <button type="button" className="shell-button" onClick={() => onPause(!run.paused)}>{run.paused ? 'Resume' : 'Pause'}</button>}
          {running && <button type="button" className="shell-button" onClick={onStop}>Stop</button>}
          {run.status === 'failed' && onReplan && <button type="button" className="shell-button primary" onClick={onReplan}>Ask the Manager to fix it</button>}
          {onUndo && !running && !run.undone ? <button type="button" className="shell-button" title="Put the files back as they were before this run" onClick={onUndo}>Undo</button> : null}
          {onReview && !running && changes?.pending > 0 ? <button type="button" className="shell-button primary" onClick={onReview}>Review changes</button> : null}
          {onPreview ? <button type="button" className="shell-button primary" onClick={onPreview}>Open preview</button> : null}
          {!onPreview && (run.files.length > 0 || run.tasks.some((t) => t.files.length)) ? <button type="button" className="shell-button" onClick={onOpenFolder}>Open folder</button> : null}
        </span>
      </div>
    </div>
  );
}

// A request the user gave one agent directly: who answered, and what it said (files as one line each).
function DirectReply({ run }) {
  const reply = directReply(run);
  if (!reply) return null;
  return <div className="direct-reply"><span className="direct-who">{run.direct.name}</span>
    {textParts(reply).map((p, i) => p.type === 'text' ? <div key={i} className="md-body"><Markdown text={p.text} /></div> : p.type === 'file' ? <div key={i} className="agent-file"><code>{p.path}</code><span>{p.lines} {p.lines === 1 ? 'line' : 'lines'}</span></div> : null)}
  </div>;
}

// While the Planner turns the Manager's brief into a plan, and when that did not work.
export function PlannerCard({ planning, brief, onStop, onRetry }) {
  if (planning?.status === 'failed') {
    return (
      <div className="plan-card planner-card" role="alert">
        <div className="plan-head"><span className="plan-eyebrow">PLANNER</span><strong>No plan this time</strong><small className="plan-summary">{planning.error}</small></div>
        <div className="plan-actions"><button type="button" className="shell-button primary" onClick={onRetry}>Ask the Planner again</button></div>
      </div>
    );
  }
  return (
    <div className="plan-card planner-card" role="status" aria-live="polite">
      <div className="plan-head">
        <Working label={planning?.plannerName ? `${planning.plannerName} is planning` : 'Waiting for the Planner'} since={planning?.startedAt} className="plan-working" />
        <strong>{brief.length > 220 ? `${brief.slice(0, 220)}…` : brief}</strong>
      </div>
      <div className="plan-actions">{planning?.status === 'running' && <button type="button" className="shell-button" onClick={onStop}>Stop</button>}</div>
    </div>
  );
}

// A calm chat (§5.1): a run is one quiet line while it works (who, what, how long, Pause and Stop), and an honest end
// message composed by code when it ends, with the files it wrote. The tasks and their states are in the tree.
export function RunLine({ run, nameOf, toolOf = () => null, onStop, onPause, onTree, onPreview, onOpenFolder, onReview, onUndo, changes, onOpenFile, onGithubApprove, onOpenLink }) {
  if (run.status === 'running') {
    const status = runStatusLine(run, toolOf, nameOf);
    return (
      <div className="run-line" role="status" aria-live="polite">
        <LiveStatus status={{ ...status, activity: status.progress ? `${status.activity} · ${status.progress}` : status.activity }} since={run.paused ? null : run.startedAt}/>
        <span className="run-line-actions">
          {onTree && <button type="button" className="run-line-link" onClick={onTree}>Details</button>}
          {onPause && <button type="button" className="run-line-link" onClick={() => onPause(!run.paused)}>{run.paused ? 'Resume' : 'Pause'}</button>}
          {onStop && <button type="button" className="run-line-link" onClick={onStop}>Stop</button>}
        </span>
      </div>
    );
  }
  const end = runEndMessage(run);
  const files = runFiles(run);
  const github = githubLine(run);
  return (
    <div className={`run-end run-end-${end?.tone || 'done'}`}>
      {run.direct && <DirectReply run={run} nameOf={nameOf}/>}
      {end && <p className="run-end-text">{end.text}</p>}
      {github && <p className="run-github">{github.text}
        {github.ask && onGithubApprove && <button type="button" className="run-github-yes" onClick={onGithubApprove}>Push and open pull request</button>}
        {github.url && onOpenLink && <button type="button" className="run-line-link" onClick={() => onOpenLink(github.url)}>Open pull request</button>}</p>}
      {files.length > 0 && <div className="run-end-files">{files.slice(0, 12).map((f) => onOpenFile
        ? <button type="button" key={f} className="run-end-file" onClick={() => onOpenFile(f)}><code>{f}</code></button>
        : <code key={f} className="run-end-file">{f}</code>)}{files.length > 12 && <span className="run-end-more">+{files.length - 12} more</span>}</div>}
      <span className="run-line-actions">
        {onPreview && <button type="button" className="run-line-link" onClick={onPreview}>Open preview</button>}
        {!onPreview && files.length > 0 && onOpenFolder && <button type="button" className="run-line-link" onClick={onOpenFolder}>Open folder</button>}
        {onReview && changes?.pending > 0 && <button type="button" className="run-line-link" onClick={onReview}>Review changes</button>}
        {onUndo && !run.undone && <button type="button" className="run-line-link" onClick={onUndo}>Undo</button>}
        {onTree && <button type="button" className="run-line-link" onClick={onTree}>Details</button>}
      </span>
      {run.undone && <p className="team-undone">Changes undone.</p>}
    </div>
  );
}

// The plan in a calm chat: one line. Start only when the project confirms plans before they start.
export function PlanLine({ plan, startedRunId, busy, autoStart, onStart, onTree, kept = [] }) {
  const n = plan?.tasks?.length || 0;
  return (
    <div className="run-line plan-line">
      <span className="run-line-text">{`Plan: ${n} ${n === 1 ? 'part' : 'parts'}${kept.length ? `, ${kept.length} kept from the earlier round` : ''}`}{startedRunId ? '' : autoStart ? ' · starting' : ' · waiting for you'}</span>
      <span className="run-line-actions">
        {onTree && <button type="button" className="run-line-link" onClick={onTree}>Details</button>}
        {!startedRunId && !autoStart && <button type="button" className="shell-button primary" disabled={busy} onClick={onStart}>Start</button>}
      </span>
    </div>
  );
}

// The Planner at work, as one line.
export function PlannerLine({ planning, onStop, onRetry }) {
  if (planning?.status === 'failed') return <div className="run-line" role="alert"><span className="run-line-text">No plan this time: {planning.error}</span><span className="run-line-actions"><button type="button" className="run-line-link" onClick={onRetry}>Try again</button></span></div>;
  return <div className="run-line" role="status" aria-live="polite"><LiveStatus status={{ name: planning?.plannerName || 'Planner', activity: 'Planning' }} since={planning?.startedAt}/>{planning?.status === 'running' && <span className="run-line-actions"><button type="button" className="run-line-link" onClick={onStop}>Stop</button></span>}</div>;
}
