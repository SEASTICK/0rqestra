// The real chat in the window: which tool and model answer, the history sent with each message,
// and how streamed events change the reply. The main process does the work (main/chat-ipc.ts);
// this module only keeps the window's state, so it is unit-tested without Electron.

export const TARGET_KEY = 'orqestra-chat-target';
// No tool chosen or connected: nothing answers, and the window shows how to set one up.
export const NO_TOOL = { provider: 'none', model: null, effort: null, name: '', modelLabel: '' };
const PROVIDERS = ['claude', 'codex', 'gemini', 'copilot', 'kimi'];
// A connection added under Add AI (main/connections), by its stable id. The subscription tools keep
// their old ids, so agents saved before connections existed are unchanged.
export const CONNECTION_ID = /^conn_[a-z0-9]{10,32}$/;
export const isConnectionId = (value) => typeof value === 'string' && CONNECTION_ID.test(value);
export const isToolId = (value) => PROVIDERS.includes(value) || isConnectionId(value);

export function readyProviders(statuses) {
  return (Array.isArray(statuses) ? statuses : []).filter((s) => s && s.installed && s.subscription);
}

export function readTarget(storage) {
  try {
    const v = JSON.parse(storage.getItem(TARGET_KEY));
    if (v && (isToolId(v.provider) || v.provider === 'auto')) {
      return { provider: v.provider, model: typeof v.model === 'string' ? v.model : null, effort: typeof v.effort === 'string' ? v.effort : null, ...(typeof v.family === 'string' && /^[a-z0-9-]{1,30}$/.test(v.family) ? { family: v.family } : {}) };
    }
  } catch {
    // Unreadable: no tool chosen.
  }
  return { provider: 'none', model: null, effort: null };
}

export function saveTarget(storage, target) {
  try {
    storage.setItem(TARGET_KEY, JSON.stringify({ provider: target.provider, model: target.model ?? null, effort: target.effort ?? null, ...(target.family ? { family: target.family } : {}) }));
  } catch {
    // Kept for this session only.
  }
}

// What will actually answer: the chosen tool if it is ready, with the chosen model if it still
// exists (otherwise the tool's default), and the chosen effort only if that model supports it.
// conn_orqestraai is Orqestra AI, paid from the person's Orqestra credits: never "Own AI connection".
export const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', copilot: 'GitHub Copilot', kimi: 'Kimi', conn_orqestraai: 'Orqestra AI' };

export function effectiveTarget(target, statuses) {
  const ready = readyProviders(statuses);
  // "Auto" as the tool: the app picks the chatbot and its level per message (main/chat-service.ts pickTool).
  if (target?.provider === 'auto') return ready.length ? { provider: 'auto', model: 'auto', effort: null, name: 'Auto', modelLabel: 'Auto' } : NO_TOOL;
  // Nothing chosen yet: Auto when both tools are connected, else the one that is, with Auto for its level.
  if (!target || !isToolId(target.provider)) {
    if (ready.length > 1) return effectiveTarget({ provider: 'auto' }, statuses);
    const first = ready[0];
    return first ? effectiveTarget({ provider: first.provider, model: 'auto', effort: null }, statuses) : NO_TOOL;
  }
  const status = readyProviders(statuses).find((s) => s.provider === target.provider);
  if (!status) return NO_TOOL;
  const models = status.models || [];
  // "Auto" (also when nothing was chosen): the main process picks a light or strong model per message.
  if (target.model === 'auto' || target.model === null || target.model === undefined) {
    // "Claude → Auto": Auto among one company's models, while that company still has models here.
    const family = target.family && models.some((m) => companyOf(m.id) === target.family) ? target.family : null;
    return { provider: status.provider, model: 'auto', effort: null, name: status.name, modelLabel: 'Auto', ...(family ? { family } : {}) };
  }
  const model = models.find((m) => m.id === target.model) || models.find((m) => m.isDefault) || models[0] || null;
  const effort = model && (model.efforts || []).includes(target.effort) ? target.effort : null;
  return { provider: status.provider, model: model ? model.id : null, effort, name: status.name, modelLabel: model ? model.label : 'Default' };
}

// The AI company a model belongs to, as main/quality-policy.ts upstreamFamily names it (the menu groups Orqestra AI's
// models by it, and "Claude → Auto" sends it as the family). null: no known company (the model is listed on its own).
export function companyOf(model) {
  const name = String(model || '').toLowerCase();
  if (/^(claude|anthropic[/:])/.test(name)) return 'anthropic';
  if (/^(gpt-|openai[/:]|o[1-9](?:-|$))/.test(name)) return 'openai';
  if (/^(gemini|google[/:])/.test(name)) return 'google';
  if (/^deepseek(?:[-/:]|$)/.test(name)) return 'deepseek';
  if (/^openrouter(?:[-/:]|$)/.test(name)) return 'openrouter';
  if (/^(grok|xai)(?:[-/:]|$)/.test(name)) return 'xai';
  if (/^groq(?:[-/:]|$)/.test(name)) return 'groq';
  if (/^cloudflare(?:[-/:]|$)/.test(name)) return 'cloudflare';
  if (/^(kimi|moonshot)(?:[-/:]|$)/.test(name)) return 'kimi';
  if (/^(cohere|command|aya)(?:[-/:]|$)/.test(name)) return 'cohere';
  return null;
}
export const COMPANY_NAMES = { anthropic: 'Claude', openai: 'ChatGPT', google: 'Gemini', deepseek: 'DeepSeek', kimi: 'Kimi', xai: 'Grok', groq: 'Groq', cloudflare: 'Cloudflare', openrouter: 'OpenRouter', cohere: 'Cohere' };

// The menu's rows: Orqestra AI's models grouped per company (Claude, ChatGPT, ...); every other tool is one row of its
// own (Claude Code, Codex, ...). Each row opens to Auto and its models.
export function pickerGroups(ready) {
  const groups = [];
  for (const t of ready || []) {
    if (t.billing !== 'orqestra' && t.provider !== 'conn_orqestraai') { groups.push({ key: t.provider, name: t.name, provider: t.provider, family: null, models: t.models || [] }); continue; }
    const byCompany = new Map();
    const loose = [];
    for (const m of t.models || []) {
      const c = companyOf(m.id);
      if (!c) { loose.push(m); continue; }
      if (!byCompany.has(c)) byCompany.set(c, []);
      byCompany.get(c).push(m);
    }
    for (const [c, models] of byCompany) groups.push({ key: `${t.provider}:${c}`, name: COMPANY_NAMES[c] || c, provider: t.provider, family: c, models });
    if (loose.length) groups.push({ key: `${t.provider}:other`, name: 'Other models', provider: t.provider, family: null, models: loose, noAuto: true });
  }
  return groups;
}

// Earlier turns sent with a new message: the user's messages and the finished real replies.
// Old preview replies (kind 'manager', from before Demo mode was removed) are left out, since no
// model wrote them.
export function historyFor(messages, max = 40) {
  return (messages || [])
    .filter((m) => m.kind === 'user' || (m.kind === 'assistant' && m.status === 'done' && m.text) || (m.kind === 'team' && m.run && m.run.status !== 'running') || (m.kind === 'agentQuestion' && m.answered) || (m.kind === 'githubRepo' && m.status === 'created'))
    .slice(-max)
    .map((m) => (m.kind === 'team'
      ? { role: 'assistant', text: teamRunText(m.run) }
      // Phase 6: a specialist's question the person answered in the chat, in one line (the decision, not a conversation).
      // The person created the project's GitHub repository from the chat's card (GithubRepoCard.jsx).
      : m.kind === 'githubRepo'
      ? { role: 'assistant', text: `(Orqestra) Created the private GitHub repository ${String(m.repo).slice(0, 140)} and linked it to this project. The team's finished work is published there on its own branch with a pull request.` }
      : m.kind === 'agentQuestion'
      ? { role: 'user', text: `(Answered a question from ${askersText(m.askers)}) ${String(m.question).slice(0, 300)} → ${String(m.answered.text).slice(0, 300)}` }
      // A request the user gave one agent directly is shown to the Manager as such, not as a request to it.
      // Attachments are sent once, with their message; later turns only say they were there.
      : { role: m.kind === 'user' ? 'user' : 'assistant', text: `${m.to ? `(To ${m.to}, not to you) ` : ''}${(m.kind === 'user' ? String(m.text) : parseRemember(m.text).text).slice(0, 20000)}${m.attachments?.length ? `\n[Attached earlier: ${m.attachments.map((a) => a.name).join(', ')}]` : ''}` }));
}

// ---- Lightweight Manager context (phase 4, main/manager-context.ts) -----------------------------------------
// The team runs' structured results, as the main process builds the Manager's compact project status and answers its
// requests for a task's details from them. Only short, structured fields: summaries, decisions, finding titles,
// open questions, the files' names and whether the app's review approved it. Never file contents, the agents'
// answers (run.outputs) or logs.
const BLOCKED = new Set(['blocked', 'failed']);
export function coordinationFor(messages, graph = null, maxRuns = 4) {
  const nameOf = (id) => (graph?.nodes || []).find((n) => n.id === id)?.name;
  const runs = (messages || []).filter((m) => m.kind === 'team' && m.run).map((m) => m.run).slice(-maxRuns);
  if (!runs.length) return undefined;
  const short = (v, n) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, n) : undefined);
  return {
    runs: runs.map((run) => ({
      status: String(run.status || 'unknown'),
      ...(short(run.goal || run.plan?.goal, 160) ? { goal: short(run.goal || run.plan?.goal, 160) } : {}),
      ...(short(run.summary, 240) ? { summary: short(run.summary, 240) } : {}),
      ...(run.undone ? { undone: true } : {}),
      ...(run.direct?.name ? { direct: String(run.direct.name).slice(0, 48) } : {}),
      tasks: (run.tasks || []).slice(0, 8).map((t) => {
        const b = t.brief || {};
        const why = BLOCKED.has(t.status) ? short(t.reason?.title || t.note, 240) : undefined;
        return {
          id: String(t.id), title: String(t.title || t.id).slice(0, 120), role: String(t.role || ''), status: String(t.status || 'waiting'),
          ...(nameOf(t.agentId) || t.plannedAgentName || t.agentId ? { agent: String(nameOf(t.agentId) || t.plannedAgentName || t.agentId).slice(0, 48) } : {}),
          ...(Array.isArray(t.dependsOn) && t.dependsOn.length ? { dependsOn: t.dependsOn.slice(0, 8) } : {}),
          ...(why ? { blocker: why } : {}),
          ...(short(b.summary, 400) ? { summary: short(b.summary, 400) } : {}),
          ...(Array.isArray(b.decisions) && b.decisions.length ? { decisions: b.decisions.slice(0, 6) } : {}),
          ...(Array.isArray(b.findings) && b.findings.length ? { findings: b.findings.slice(0, 8).map((f) => `${f.id || ''} ${f.title || ''}`.trim()) } : {}),
          ...((b.verified || []).some((v) => v.source === 'runner') ? { verified: true } : {}),
          ...(Array.isArray(b.unresolved) && b.unresolved.length ? { unresolved: b.unresolved.slice(0, 5) } : {}),
          ...(Array.isArray(t.files) && t.files.length ? { files: t.files.slice(0, 8).map((f) => f.path || String(f)) } : t.result?.changed?.length ? { files: t.result.changed.slice(0, 8) } : {}),
          // Phase 6: what was verified (passed, failed, not run), from the task's compact result.
          ...(short(t.result?.line, 240) ? { check: short(t.result.line, 240) } : {}),
          ...(t.origin?.taskId ? { origin: String(t.origin.taskId).slice(0, 24) } : {}),
        };
      }),
    })),
  };
}

// The agents working on a task of a running team run now (by node id), for the Manager's team view.
const BUSY_STATES = new Set(['working', 'waiting_context', 'reviewing']);
export function busyAgents(messages) {
  const ids = new Set();
  for (const m of messages || []) if (m.kind === 'team' && m.run?.status === 'running') for (const t of m.run.tasks || []) if (BUSY_STATES.has(t.status) && t.agentId) ids.add(t.agentId);
  return ids;
}

// A finished team run as the Manager sees it in its next turn: the outcome, and each task's return
// brief (summary, decisions, what was verified and by whom, what is still open). The briefs are
// short, so the Manager can use them in the next plan without the agents' transcripts.
export function teamRunText(run) {
  const title = run.direct ? `${run.direct.name} (asked directly)` : 'Team run';
  const status = run.undone ? `${run.status}, then the user undid its changes` : run.status;
  const lines = [`${title} (${status}): ${run.summary || ''} Files: ${(run.files || []).map((f) => f.path).join(', ') || 'none'}.`];
  for (const t of run.tasks || []) {
    const b = t.brief;
    if (!b) continue;
    const parts = [`- ${t.id} ${t.title} (${t.role}, ${t.status}): ${b.summary}`];
    if (b.decisions?.length) parts.push(`  Decisions: ${b.decisions.slice(0, 5).join('; ')}`);
    if (b.findings?.length) parts.push(`  Findings: ${b.findings.slice(0, 6).map((f) => `${f.id} ${f.title}`).join('; ')}`);
    if (b.verified?.length) parts.push(`  Verified: ${b.verified.slice(0, 5).map((v) => `${v.text} [${v.source === 'runner' ? 'checked by the app' : 'agent-reported'}]`).join('; ')}`);
    if (b.unresolved?.length) parts.push(`  Unresolved: ${b.unresolved.slice(0, 5).join('; ')}`);
    lines.push(parts.join('\n'));
  }
  return lines.join('\n');
}

export function newAssistant(id, target) {
  return {
    id, kind: 'assistant', text: '', status: 'streaming', startedAt: Date.now(), ...(target.model === 'auto' ? { auto: true } : {}),
    provider: target.provider, providerName: target.name, model: target.model, effort: target.effort,
    // A saved agent answered (chosen in "Who answers"): the reply shows its name.
    ...(target.agentKey && target.agentName ? { agent: { key: target.agentKey, name: target.agentName } } : {}),
  };
}

// Every model call behind a reply comes with its last event (reply-facts.mjs builds the label and details from them).
const withCalls = (message, event) => (Array.isArray(event.calls) ? { ...message, calls: event.calls.slice(0, 20) } : message);

// One agent of a reply, kept small: who it is, who started it, its model, its subtask and its status, with when it
// started and when it last changed. At most MAX_AGENTS per reply (a run has at most twelve).
const MAX_AGENTS = 40;
const AGENT_STATUS = new Set(['working', 'done', 'blocked', 'failed', 'stopped']);
const short = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
export function upsertAgent(list, raw, now = Date.now()) {
  const agents = Array.isArray(list) ? list : [];
  if (!raw || typeof raw.id !== 'string' || !raw.id || !AGENT_STATUS.has(raw.status)) return agents;
  const old = agents.find((a) => a.id === raw.id);
  const next = {
    id: raw.id.slice(0, 40), parentId: short(raw.parentId, 40), depth: Number.isInteger(raw.depth) ? raw.depth : 0, name: short(raw.name, 60) || 'Agent', role: short(raw.role, 40) || '',
    kind: ['lead', 'worker', 'reviewer'].includes(raw.kind) ? raw.kind : 'worker', model: short(raw.model, 120), task: short(raw.task, 160), status: raw.status,
    lead: raw.kind === 'lead', startedAt: old?.startedAt ?? now, at: now,
  };
  if (old) return agents.map((a) => (a.id === raw.id ? next : a));
  return agents.length >= MAX_AGENTS ? agents : [...agents, next];
}

export function applyChatEvent(message, event) {
  // The reply waits for the person (web search): the card shows until anything else happens to the reply.
  if (event && event.type === 'permission') return { ...message, permission: webPermission(event) };
  if (message && message.permission && event && !['agent', 'route'].includes(event.type)) return applyChatEvent({ ...message, permission: null }, event);
  switch (event && event.type) {
    case 'started': return { ...message, model: event.model || message.model };
    // Auto chose the chatbot and level for this message.
    case 'routed': return { ...message, ...(event.restart ? { text: '', status: 'streaming', error: null, reason: null } : {}), routed: true, provider: event.provider, providerName: TOOL_NAMES[event.provider] || event.provider, model: event.restart ? event.model || null : event.model || message.model, routedReason: event.reason || null };
    case 'delta': return { ...message, text: message.text + event.text };
    // Who works on the reply now (a model call or the quick check starts), for the status line.
    case 'working': return { ...message, working: { activity: String(event.activity || 'answering'), provider: event.provider || null, model: event.model || null, effort: event.effort || null } };
    // Working directly: the Tool Engine's agents, each with the agent that started it (the project tree draws them).
    case 'agent': return { ...message, agents: upsertAgent(message.agents, event.agent) };
    // How Auto chose the model, shown behind "Orqestra AI" under the reply (routeInfo).
    case 'route': return { ...message, route: event.route && typeof event.route === 'object' ? event.route : null };
    case 'completed': return { ...withCalls(message, event), text: event.text || message.text, status: 'done', usage: event.usage || null, limits: event.limits || [], ...(Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0 ? { elapsedMs: event.elapsedMs } : {}) };
    case 'cancelled': return { ...withCalls(message, event), text: event.text || message.text, status: 'stopped' };
    case 'failed': return { ...withCalls(message, event), text: event.text || message.text, status: 'failed', error: event.message, reason: event.reason, resetsAt: Number.isFinite(event.resetsAt) && event.resetsAt > 0 ? event.resetsAt : null };
    default: return message;
  }
}

// What the web search card shows: why, what would leave the computer, and where it goes. Only plain text is kept.
export function webPermission(event) {
  if (!event || event.need !== 'web') return null;
  const sends = (Array.isArray(event.sends) ? event.sends : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 300)).slice(0, 3);
  return { need: 'web', reason: String(event.reason || 'This needs current facts from the web.').slice(0, 300), sends, to: String(event.to || 'Orqestra web search').slice(0, 200) };
}

// Ett kvotfel visas som ett kort. Behåll tidigare arbete, men inte samma feltext en gång till.
export function quotaNotice(message) {
  if (message.status !== 'failed' || message.reason !== 'usage_limit') return null;
  const error = String(message.error || '').trim();
  const window = /\b(\d+)[ -](hour|day|week)\b/i.exec(error);
  // A budget (the person's own, a project's or a run's) is not a usage limit of the AI: say which, in Orqestra's words.
  const budget = /\bbudget\b/i.test(error);
  const title = budget ? 'Budget limit reached' : window ? `${window[1]}-${window[2].toLowerCase()} limit reached` : 'Usage limit reached';
  const resetsAt = Number.isFinite(message.resetsAt) && message.resetsAt > 0 ? message.resetsAt * 1000 : null;
  // Äldre sparade svar har bara leverantörens text, ingen maskinläsbar tid. Visa den utan att gissa en timer.
  const reportedReset = /\bresets?\s+(.+)$/i.exec(error)?.[1]?.trim();
  const gateway = message.provider === 'conn_orqestraai' || message.providerName === 'Orqestra AI';
  const detail = budget || (gateway && error) ? error : resetsAt
    ? `Resets ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(resetsAt)}`
    : reportedReset ? `Resets ${reportedReset}` : `${message.providerName || 'This AI'} has reached its usage limit. You can try another AI.`;
  const actualTitle = gateway && /AI company is busy/i.test(error) ? 'AI temporarily unavailable'
    : gateway && /too many requests/i.test(error) ? 'Request limit reached'
    : gateway && /not your plan|spending safeguard/i.test(error) ? 'Service temporarily paused'
    : gateway && /free (orqestra ai|use)/i.test(error) ? 'Free use used up'
    : title;
  // Orqestra's own safeguard is not the person's limit or setting: no button to their usage settings.
  const service = gateway && /not your plan|spending safeguard/i.test(error);
  return { title: actualTitle, detail, resetsAt, service };
}

export function withoutQuotaError(text, error) {
  const body = String(text || '').trimEnd();
  const repeated = String(error || '').trim();
  return repeated && body.endsWith(repeated) ? body.slice(0, -repeated.length).trimEnd() : body;
}

// A reply that was still being written when the app closed cannot continue.
export function settleInterrupted(messages) {
  return (messages || []).map((m) => (m.kind === 'assistant' && m.status === 'streaming' ? { ...m, status: 'stopped', ...(m.permission ? { permission: null } : {}) }
    : m.kind === 'team' && m.run ? { ...m, run: settleTeamRun(m.run) }
      : m.planning && m.planning.status === 'running' ? { ...m, planning: { ...m.planning, status: 'failed', error: 'The app closed while the Planner was working.' } } : m));
}

export function usageLine(message) {
  const parts = [];
  const u = message.usage;
  if (u && (u.inputTokens || u.outputTokens)) parts.push(`${u.inputTokens ?? 0} in · ${u.outputTokens ?? 0} out tokens`);
  for (const limit of message.limits || []) parts.push(`${limit.label} ${Math.round(limit.usedPercent)}% used`);
  return parts.join(' · ');
}

// Behind "Orqestra AI" under a reply: how the model was chosen and what the reply cost. Only what was reported is
// shown; a value that is not known is left out, never guessed.
const COMPLEXITY_WORDS = ['Trivial', 'Simple', 'Moderate', 'Hard', 'Very hard'];
function usd(micros) {
  const value = micros / 1_000_000;
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.01) return `$${value.toFixed(4)}`;
  return `$${Number(value.toPrecision(2))}`;
}
export function routeInfo(message) {
  const route = message?.route;
  if (!route || typeof route !== 'object') return [];
  const rows = [];
  const add = (label, value) => { if (value) rows.push({ label, value }); };
  add('Model', String(route.modelName || route.model || ''));
  add('Reasoning level', route.effort ? String(route.effort) : 'Not used by this model');
  const level = Number(route.complexity);
  if (Number.isFinite(level) && level >= 1 && level <= 5) add('Estimated complexity', `${Math.round(level)}/5 · ${COMPLEXITY_WORDS[Math.round(level) - 1]}`);
  const check = route.check && Number.isFinite(Number(route.check.level)) ? route.check : null;
  add('Why this model', [String(route.why || ''), check ? `A quick check rated the task ${Math.round(check.level)}/5${check.why ? `: ${check.why}` : ''}.` : ''].filter(Boolean).join(' '));
  const u = message.usage;
  if (u && Number.isFinite(u.chargedMicros)) {
    const checkCost = check && Number.isFinite(check.costMicros) ? check.costMicros : 0;
    add('Actual cost', `${usd(u.chargedMicros)}${checkCost ? ` (the quick check ${usd(checkCost)})` : ''}`);
  } else if (message.status === 'done') add('Actual cost', 'Not reported');
  if (u && (Number.isFinite(u.inputTokens) || Number.isFinite(u.outputTokens))) {
    const n = (v) => (v || 0).toLocaleString('en-US');
    add('Tokens', `${n((u.inputTokens || 0) + (u.outputTokens || 0))} (${n(u.inputTokens)} in, ${n(u.outputTokens)} out${u.cachedInputTokens ? `, ${n(u.cachedInputTokens)} cached` : ''})`);
  }
  if (Number.isFinite(message.elapsedMs)) add('Response time', `${(message.elapsedMs / 1000).toFixed(1)} s`);
  return rows;
}

export const FAILURE_HELP = {
  not_installed: 'Install the tool and sign in. AI accounts shows how.',
  not_signed_in: 'Sign in to the tool in a terminal, then try again. AI accounts shows how.',
  not_subscription: 'The tool is signed in with an API key. 0rqestra only uses subscriptions, so nothing was sent.',
  usage_limit: "Your plan's usage limit is reached. It resets after a while, or choose another tool below.",
  timeout: 'No answer in time. Try again.',
  provider_error: 'The tool could not answer. Try again.',
  crashed: 'The tool stopped unexpectedly. Try again.',
  manager_role: 'With an agent team the Manager only plans, delegates and coordinates. Ask the Manager to hand the work to the team, or decide what the blocked step needs.',
};

// ---- Agents in the tree (phase 2) -------------------------------------------------------------
// A node runs on a tool when it has `agent: { tool, model, effort }`. A node without it has no tool
// yet: it keeps its role and place in the tree, and cannot work until one is chosen. `provider` and
// `model` on a node are display text for the chosen tool.

// The Manager (and only the Manager) can be set to Auto: 0rqestra then picks the chatbot and level for each
// message from the task, the same as the Auto choice in the chat.
export const isAutoManager = (node) => Boolean(node && node.role === 'Manager' && node.agent && node.agent.tool === 'auto');

export function isRealAgent(node) {
  return Boolean(node && node.agent && isToolId(node.agent.tool)) || isAutoManager(node);
}

export function agentTarget(node) {
  if (isAutoManager(node)) return { provider: 'auto', model: 'auto', effort: null };
  return isRealAgent(node) ? { provider: node.agent.tool, model: node.agent.model ?? null, effort: node.agent.effort ?? null } : null;
}

// What needs reconfiguring for an agent's saved tool, in words, or null when it can work. `statuses` are
// all known statuses (ready or not); `savedName` is the name the node was saved with (node.provider).
export function runProblem(run, statuses, savedName = '') {
  if (!run || run.provider === 'none' || run.provider === 'auto' || !isToolId(run.provider)) return null;
  const status = (Array.isArray(statuses) ? statuses : []).find((s) => s && s.provider === run.provider);
  const name = status?.name || savedName || (isConnectionId(run.provider) ? 'This AI connection' : TOOL_NAMES[run.provider] || run.provider);
  if (isConnectionId(run.provider)) {
    if (!status) return `${name} was removed under Add AI. Add it again, or choose another AI for this agent.`;
    if (!status.subscription) return `${name}: ${status.problem || 'needs setting up under Add AI.'}`;
    const models = (status.models || []).map((m) => m.id);
    if (run.model && run.model !== 'auto' && models.length && !models.includes(run.model)) return `${run.model} is no longer on ${name}. Choose another model, or add it back on the server.`;
    return null;
  }
  if (!status) return null; // Still checking the subscription tools.
  if (!status.installed || !status.subscription) return `${name} is not connected right now. Sign in under AI accounts, or choose another AI for this agent.`;
  return null;
}

// The agent fields to save from the editor: a tool that is not ready right now (a removed connection, a
// signed-out tool) stays as it was saved until the user picks another one.
export function agentFieldsToSave(node, run, status, role) {
  const saved = agentTarget(node);
  if (!status && saved && run && saved.provider === run.provider && run.provider !== 'auto') return { agent: node.agent, provider: node.provider, model: node.model };
  return nodeFieldsFor(status || (run && run.provider === 'auto') ? run : null, status, role);
}

// The fields a node gets for a chosen target. `status` is the tool's entry from AI accounts.
export function nodeFieldsFor(target, status, role) {
  if (target && target.provider === 'auto' && role === 'Manager') return { agent: { tool: 'auto', model: 'auto', effort: null }, provider: 'Auto', model: 'Picks the best for each task' };
  if (!target || !isToolId(target.provider) || !status) return { agent: null, provider: undefined, model: undefined };
  const model = (status.models || []).find((m) => m.id === target.model);
  return {
    agent: { tool: status.provider, model: target.model ?? null, effort: target.effort ?? null },
    provider: status.name,
    model: model ? model.label : 'Default',
  };
}

export function agentBadge(node) {
  if (!isRealAgent(node)) return null;
  return [node.provider, node.model, node.agent.effort].filter(Boolean).join(' · ');
}

export const TEST_PROMPT = 'Reply with one short sentence: say which model you are and that this is a test of a 0rqestra agent.';

export const isTerminal = (event) => Boolean(event) && ['completed', 'cancelled', 'failed'].includes(event.type);

// State of a "Try this agent" run, built from the same events as a chat reply.
export function testState(state, event) {
  const next = applyChatEvent({ text: state.text, status: state.status, model: state.model }, event);
  return { ...state, text: next.text, status: next.status === 'streaming' ? 'running' : next.status, model: next.model ?? state.model, error: next.error ?? null, reason: next.reason ?? null, usage: next.usage ?? null, limits: next.limits ?? [] };
}

// ---- Questions from the Manager ---------------------------------------------------------------
// The Manager ends a reply with <orqestra-question>{json}</orqestra-question> when it needs a
// decision (main/providers/history.ts tells it how). The window shows it as a card with options.

const OPEN_TAG = '<orqestra-question>';
const QUESTION = /<orqestra-question>\s*([\s\S]*?)\s*<\/orqestra-question>\s*$/;

const text = (value, max) => (typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null);

// One question: 2 to 6 options, and the option the Manager would pick.
function readQuestion(value) {
  const question = text(value?.question, 300);
  const options = Array.isArray(value?.options) ? value.options : [];
  if (!question || options.length < 2 || options.length > 6) return null;
  const parsed = options.map((o) => ({ label: text(o?.label, 120), description: text(o?.description, 240) }));
  if (parsed.some((o) => !o.label)) return null;
  const recommended = Number.isInteger(value.recommended) && value.recommended >= 0 && value.recommended < parsed.length ? value.recommended : null;
  return { question, options: parsed, recommended };
}

export const MAX_QUESTIONS = 4;

// The Manager may ask one question, or a short form of up to four ({"questions": [...]}), like Lovable
// does before it builds. `question` is the first one, `questions` all of them.
export function parseQuestion(raw) {
  const source = String(raw ?? '');
  const match = QUESTION.exec(source);
  const none = { body: source, question: null, questions: [] };
  if (!match) return none;
  const body = source.slice(0, match.index).trimEnd();
  try {
    const value = JSON.parse(match[1]);
    const list = Array.isArray(value?.questions) ? value.questions : [value];
    if (list.length < 1 || list.length > MAX_QUESTIONS) return none;
    const questions = list.map(readQuestion);
    if (questions.some((q) => !q)) return none;
    return { body, question: questions[0], questions };
  } catch {
    return none;
  }
}

// While a reply is still being written, question and plan markup is hidden until it is complete.
const OPEN_TAGS = [OPEN_TAG, '<orqestra-plan>', '<orqestra-plan-request>', '<orqestra-remember>'];
export function visibleText(raw) {
  const source = String(raw ?? '');
  const starts = OPEN_TAGS.map((tag) => source.indexOf(tag)).filter((i) => i >= 0);
  if (starts.length) return source.slice(0, Math.min(...starts)).trimEnd();
  for (const tag of OPEN_TAGS) {
    for (let n = tag.length - 1; n > 0; n -= 1) {
      if (source.endsWith(tag.slice(0, n))) return source.slice(0, source.length - n);
    }
  }
  return source;
}

export function answerFor(question, choice) {
  if (choice.kind === 'skip') return 'I skip this question. Decide yourself and tell me briefly what you chose.';
  if (choice.kind === 'own') return choice.text.trim();
  const option = question.options[choice.index];
  return option.description ? `${option.label} (${option.description})` : option.label;
}

// The answers to a form of questions, as one message. A skipped question is left to the Manager.
export function answersFor(questions, choices) {
  if (choices.every((c) => c.kind === 'skip')) return 'I skip these questions. Decide yourself and tell me briefly what you chose.';
  if (questions.length === 1) return answerFor(questions[0], choices[0]);
  return questions.map((q, i) => `${i + 1}. ${q.question}\n   ${choices[i].kind === 'skip' ? 'You decide.' : answerFor(q, choices[i])}`).join('\n');
}

// ---- Plans and team runs (phase 3) ------------------------------------------------------------
// The Manager ends a reply with <orqestra-plan>{json}</orqestra-plan> when work should be done. The
// window shows the plan; nothing runs until the user starts it. The main process validates the plan
// again (main/team/plan.ts) before anything happens.

const PLAN = /<orqestra-plan>\s*([\s\S]*?)\s*<\/orqestra-plan>\s*$/;

// The products a plan names (the main process checks them again before a run starts).
export function planProducts(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 6).map((p) => ({
    id: typeof p?.id === 'string' ? p.id.trim().toLowerCase() : '',
    name: text(p?.name, 60),
    folder: typeof p?.folder === 'string' && p.folder !== '.' ? p.folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '',
    ...(p?.kind === 'document' ? { kind: 'document' } : {}),
  })).filter((p) => /^[a-z0-9][a-z0-9-]{0,31}$/.test(p.id) && p.name);
}

export function parsePlan(raw) {
  // A "remember" note may follow the plan (seen in the Commercial padel test): it is not part of the plan, and left in
  // place it hid the plan from auto-start while the chat, which strips it first, showed the plan as starting.
  const source = String(raw ?? '').replace(REMEMBER, '').trimEnd();
  const match = PLAN.exec(source);
  if (!match) return { body: source, plan: null };
  const body = source.slice(0, match.index).trimEnd();
  try {
    const value = JSON.parse(match[1]);
    const tasks = Array.isArray(value?.tasks) ? value.tasks : [];
    // A plan that answers a decision sometimes leaves out its goal (seen with Orqestra AI in the end-to-end test); its
    // first task's title then heads it, instead of the whole plan being shown as raw markup.
    const goal = text(value?.goal, 1000) || text(tasks[0]?.title, 160);
    if (!goal || tasks.length < 1 || tasks.length > 8) return { body: source, plan: null };
    const parsed = tasks.map((t) => ({
      id: typeof t?.id === 'string' ? t.id : '', title: text(t?.title, 160), role: text(t?.role, 40), goal: text(t?.goal, 3000),
      dependsOn: Array.isArray(t?.dependsOn) ? t.dependsOn.filter((d) => typeof d === 'string') : [],
      deliverables: Array.isArray(t?.deliverables) ? t.deliverables.filter((d) => typeof d === 'string') : [],
      // The task's handoff goes to the main process as written; it is validated there.
      ...(t?.handoff && typeof t.handoff === 'object' && !Array.isArray(t.handoff) ? { handoff: t.handoff } : {}),
      ...(typeof t?.product === 'string' && t.product.trim() ? { product: t.product.trim().toLowerCase() } : {}),
      ...(text(t?.agent, 48) ? { agent: text(t.agent, 48) } : {}),
      ...(text(t?.why, 160) ? { why: text(t.why, 160) } : {}),
      ...(typeof t?.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(t.model) ? { model: t.model } : {}),
      ...(t?.panel === true ? { panel: true } : {}),
      // Phase 3: what the task needs and which reviews it must pass; checked again in the main process.
      ...(Array.isArray(t?.requires) ? { requires: t.requires.filter((c) => CAPABILITIES.includes(c)).slice(0, 4) } : {}),
      ...(Array.isArray(t?.review) ? { review: t.review.filter((c) => c === 'review' || c === 'security-review') } : {}),
    }));
    // A task without files is kept: the main process gives it notes/<id>.md (main/team/plan.ts).
    if (parsed.some((t) => !t.id || !t.title || !t.role || !t.goal)) return { body: source, plan: null };
    // A dependency on a task that is not in this plan is kept here; resolveDependencies checks it against the earlier rounds.
    for (const t of parsed) t.dependsOn = [...new Set(t.dependsOn.filter((d) => d !== t.id))];
    const rules = Array.isArray(value?.rules) ? value.rules.filter((r) => typeof r === 'string') : [];
    const team = planTeam(value?.team);
    return { body, plan: { goal, tasks: parsed, products: planProducts(value?.products), ...(rules.length ? { rules } : {}), ...(team.length ? { team } : {}) } };
  } catch {
    return { body: source, plan: null };
  }
}

const byPriority = (a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0) || String(a.name).localeCompare(String(b.name));

// Who is in the team, as the Manager sees it.
// The models a tool offers (from its status), so the Manager can choose one per task.
const modelsOf = (tool, statuses) => ((Array.isArray(statuses) ? statuses : []).find((s) => s.provider === tool)?.models || []).map((m) => m.id).filter(Boolean).slice(0, 16);

// Skills (Capabilities): the agent's permanent key (its installed skills follow it to every
// project) and the project's skills that are on for it. The main process looks the skills up.
export function skillRefs(node, graph) {
  const off = new Set(node?.skillsOff || []);
  const projectSkills = (graph?.skills || []).filter((id) => !off.has(id));
  return { ...(node?.agentKey ? { agentKey: node.agentKey } : {}), ...(projectSkills.length ? { projectSkills } : {}) };
}

// The Manager's own skills (it is not in teamMembers): the same references, for the chat request.
export function managerSkillRefs(graph) {
  const manager = (graph?.nodes || []).find((n) => n.role === 'Manager');
  return manager ? skillRefs(manager, graph) : {};
}

export function teamMembers(graph, statuses = [], busy = new Set()) {
  return (graph?.nodes || []).filter((n) => n.role !== 'Manager').map((n) => {
    // Phase 4: whether the agent works on a task of a running team run now (busyAgents), for the Manager's team view.
    const spec = { ...specialistFields(n), priority: Number(n.priority) || 0, ...(busy.has(n.id) ? { busy: true } : {}) };
    if (!isRealAgent(n)) return { name: String(n.name).slice(0, 48), role: n.role, ready: false, ...spec };
    const models = modelsOf(n.agent.tool, statuses);
    return { name: String(n.name).slice(0, 48), role: n.role, ready: true, tool: n.agent.tool, ...(n.agent.model ? { model: n.agent.model } : {}), ...(models.length ? { models } : {}), ...skillRefs(n, graph), ...spec };
  });
}

// The agents that can work, as the main process needs them.
export function teamAgents(graph, statuses = []) {
  const reals = (graph?.nodes || []).filter((n) => n.role !== 'Manager' && isRealAgent(n));
  const ready = new Set(readyProviders(statuses).map((s) => s.provider));
  const known = Array.isArray(statuses) && statuses.length > 0;
  return reals.map((n) => {
    const models = modelsOf(n.agent.tool, statuses);
    // Backups: other real agents with the same role, in the order the user chose.
    const backups = (Array.isArray(n.backups) ? n.backups : []).filter((id) => reals.some((b) => b.id === id && b.id !== n.id && b.role === n.role)).slice(0, 8);
    return {
      id: n.id, name: String(n.name).slice(0, 48), role: n.role, priority: Number(n.priority) || 0,
      tool: n.agent.tool, ...(isConnectionId(n.agent.tool) && n.provider ? { toolName: String(n.provider).slice(0, 48) } : {}), model: n.agent.model ?? null, effort: n.agent.effort ?? null, ...(models.length ? { models } : {}), ...skillRefs(n, graph),
      ...(backups.length ? { backups, backupMode: n.backupMode === 'ask' ? 'ask' : 'auto' } : {}),
      ...specialistFields(n),
      ...(known && !ready.has(n.agent.tool) ? { ready: false } : {}),
    };
  });
}

// Which agent each task will start with (the highest priority real agent with that role).
// The agent the Manager named for the task (when it has the task's role), else the role's first agent.
export function planAssignments(plan, graph, statuses = []) {
  const agents = teamAgents(graph, statuses);
  // The same choice the run makes (runner freeFirst, AC-21): a named agent keeps its task; the other tasks of a role
  // take the role's highest-priority agent that is free at their step of the plan, so tasks that run at the same time
  // go to different agents and a later task goes back to the first.
  const namedFor = (t) => (typeof t.agent === 'string' ? agents.find((a) => a.role === t.role && a.name.toLowerCase() === t.agent.toLowerCase()) : null) || null;
  const steps = stepOf(plan.tasks);
  const busy = new Map();
  const take = (step, a) => { if (!busy.has(step)) busy.set(step, new Set()); busy.get(step).add(a.id); };
  return plan.tasks.map((t) => {
    const named = namedFor(t);
    let agent = named;
    if (agent) take(steps.get(t.id), agent);
    else {
      const all = agents.filter((a) => a.role === t.role);
      const order = (all.some((a) => a.ready !== false) ? all.filter((a) => a.ready !== false) : all).sort(byPriority);
      const taken = busy.get(steps.get(t.id)) || new Set();
      agent = order.find((a) => !taken.has(a.id)) || order[0] || null;
      if (agent) take(steps.get(t.id), agent);
    }
    // The model this task runs on: the Manager's choice when the agent's tool offers it, else the agent's own.
    const runsOn = t.model && agent?.models?.includes(t.model) ? t.model : agent?.model || null;
    return { ...t, planned: typeof t.agent === 'string' ? t.agent : null, chosen: Boolean(named), agent, runsOn, modelChosen: Boolean(t.model && runsOn === t.model) };
  });
}

export const TOOL_LABEL = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini' };
// Which tools a plan uses, for the plan card ("Claude and ChatGPT work together").
export function planTools(assignments) {
  return [...new Set(assignments.map((a) => a.agent?.tool).filter(Boolean))].map((t) => TOOL_LABEL[t] || t);
}

// What planning this run cost (Stage 3): the Planner's call, or the Manager's reply that held the
// plan. Only numbers are kept.
export function planningUsage(message) {
  if (!message) return null;
  const p = message.planning;
  if (p?.status === 'done') return { by: 'Planner', name: p.plannerName || 'Planner', usage: p.usage || null, tool: p.tool || null, model: p.model || null, effort: p.effort || null, elapsedMs: Number.isFinite(p.elapsedMs) ? p.elapsedMs : null };
  const model = message.route?.model || (message.model && message.model !== 'auto' && message.model !== 'default' ? message.model : null);
  return { by: 'Manager', name: message.providerName || 'Manager', usage: message.usage || null, tool: message.provider || null, model, effort: message.route?.effort ?? message.effort ?? null, elapsedMs: Number.isFinite(message.elapsedMs) ? message.elapsedMs : null };
}

export function newTeamRun(id, plan, now = Date.now(), direct = null, planning = null, chain = null) {
  return { id, status: 'running', planning, ...(chain ? { chain: { id: String(chain.id), replans: chain.replans | 0, spentCalls: chain.spentCalls | 0, spentMicros: micros(chain.spentMicros) } } : {}), startedAt: now, log: [], ...(direct ? { direct } : {}), goal: plan.goal, products: plan.products || [], tasks: plan.tasks.map((t) => ({ id: t.id, title: t.title, role: t.role, deliverables: t.deliverables, ...(Array.isArray(t.dependsOn) && t.dependsOn.length ? { dependsOn: t.dependsOn } : {}), ...(t.product ? { product: t.product } : {}), status: 'waiting', agentId: null, attempt: 0, note: null, review: null, files: [] })), summary: null, files: [], calls: 0, usage: null };
}

const GITHUB_STATES = new Set(['committed', 'ask', 'pr', 'refused']);
const ghText = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
export function githubOf(event) {
  if (!event || !GITHUB_STATES.has(event.state)) return null;
  const url = typeof event.url === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9_./-]+\/pull\/\d+$/.test(event.url) ? event.url : null;
  return { state: event.state, repo: ghText(event.repo, 140), branch: ghText(event.branch, 160), detail: ghText(event.detail || event.question, 400), ...(url ? { url } : {}) };
}
const TEST_STATES = new Set(['passed', 'failed', 'not_run']);
export function testsOf(result) {
  const suites = (Array.isArray(result?.suites) ? result.suites : []).slice(0, 3).map((x) => ({ root: String(x?.root || ''), kind: x?.kind === 'node' ? 'node' : 'python', state: TEST_STATES.has(x?.state) ? x.state : 'not_run', passed: Number(x?.passed) || 0, failed: Number(x?.failed) || 0, note: String(x?.note || '').slice(0, 200), output: String(x?.output || '').slice(-1500) }));
  return { running: false, state: TEST_STATES.has(result?.state) ? result.state : 'not_run', note: String(result?.note || '').slice(0, 400), suites };
}

function applyTeamEventCore(run, event) {
  const patch = (taskId, fn) => ({ ...run, tasks: run.tasks.map((t) => (t.id === taskId ? fn(t) : t)) });
  switch (event && event.type) {
    // Live Sync phase 3: the start waits until your team's server confirms the files (null: confirmed).
    case 'coordination': return { ...run, coordination: event.state === 'waiting' ? { message: String(event.message || '').slice(0, 400) } : null };
    // The run's tasks as the runner starts them: a task split to fit the team (splitForTeam) arrives as its parts.
    case 'run-started': {
      const list = Array.isArray(event.tasks) ? event.tasks : [];
      const known = (a) => run.tasks.find((x) => x.id === a.id);
      const tasks = list.length && list.some((a) => !known(a))
        ? list.map((a) => { const t = known(a) || { id: String(a.id), title: String(a.title || a.id).slice(0, 160), role: String(a.role || ''), deliverables: Array.isArray(a.deliverables) ? a.deliverables : [], status: 'waiting', agentId: null, attempt: 0, note: null, review: null, files: [] }; return { ...t, plannedAgentId: a.agentId, plannedAgentName: a.agentName }; })
        : run.tasks.map((t) => { const a = list.find((x) => x.id === t.id); return a ? { ...t, plannedAgentId: a.agentId, plannedAgentName: a.agentName } : t; });
      return { ...run, coordination: null, tasks };
    }
    case 'task': return patch(event.taskId, (t) => ({ ...t, status: event.status, agentId: event.agentId ?? t.agentId, ...(typeof event.tool === 'string' ? { tool: event.tool } : {}), attempt: event.attempt || t.attempt, note: event.note ?? null, reason: event.reason ?? null }));
    // Retry from the run card: the run works again on these tasks; finished tasks stay as they are.
    case 'run-resumed': return { ...run, status: 'running', summary: null, endedAt: null, retriedAt: Date.now(), tasks: run.tasks.map((t) => ((event.taskIds || []).includes(t.id) ? { ...t, status: 'waiting', note: null, reason: null } : t)) };
    case 'review': return patch(event.taskId, (t) => {
      // Several AIs can review the same task at once (a panel): the task passes when all of them approve.
      const reviews = { ...(t.reviews || {}), [event.reviewerId]: { approved: Boolean(event.approved), problems: event.problems || [] } };
      const all = Object.entries(reviews);
      return { ...t, reviews, review: { reviewerId: event.reviewerId, approved: all.every(([, r]) => r.approved), problems: all.flatMap(([, r]) => r.problems) } };
    });
    case 'files': return patch(event.taskId, (t) => ({ ...t, files: event.files }));
    case 'brief': return patch(event.taskId, (t) => ({ ...t, brief: event.brief }));
    case 'skills': return patch(event.taskId, (t) => ({ ...t, skills: [...(t.skills || []).filter((s) => !(s.agentId === event.agentId && s.kind === event.kind)), { agentId: event.agentId, kind: event.kind, loaded: event.loaded || [], refused: event.refused || [] }] }));
    case 'usage': return { ...run, usageEntries: [...(run.usageEntries || []).filter((e) => e.seq !== event.entry.seq), event.entry] };
    // A backup agent took over after a usage limit, from the last checkpoint.
    case 'switch': return patch(event.taskId, (t) => ({ ...t, switches: [...(t.switches || []), { fromName: event.fromName, fromTool: event.fromTool, toName: event.toName, toTool: event.toTool, resetsAt: event.resetsAt ?? null }].slice(-5) }));
    // Phase 5: a decision point the rules could not settle (main/team/orchestration.ts), once per fingerprint.
    // Phase 6 (main/team/mission.ts): a task's compact result, and a follow-up task the approved workflow admitted.
    case 'result': return event.result && typeof event.result.taskId === 'string' ? patch(event.result.taskId, (t) => ({ ...t, result: compactResult(event.result) })) : run;
    case 'task-added': return event.task && typeof event.task.id === 'string' && !run.tasks.some((t) => t.id === event.task.id) ? { ...run, tasks: [...run.tasks, { id: event.task.id, title: String(event.task.title || event.task.id), role: String(event.task.role || ''), deliverables: event.task.deliverables || [], dependsOn: event.task.dependsOn || [], origin: event.task.origin || null, status: 'waiting', agentId: null, attempt: 0, note: null, review: null, files: [] }] } : run;
    // Phase 6 (main/team/communication.ts): a specialist's question for the person, and what specialists shared.
    case 'question': return event.question && typeof event.question.key === 'string' ? { ...run, questions: [...(run.questions || []).filter((q) => q.key !== event.question.key), cardOf(event.question, run.id)].slice(-20) } : run;
    case 'share': return event.share && typeof event.share.key === 'string' ? { ...run, shares: [...(run.shares || []).filter((s) => s.key !== event.share.key), { key: event.share.key, from: String(event.share.from), fromAgent: String(event.share.fromAgent || '').slice(0, 48), to: (event.share.to || []).slice(0, 8), topic: String(event.share.topic || 'note'), title: String(event.share.title || '').slice(0, 100) }].slice(-20) } : run;
    case 'decision': return event.decision && typeof event.decision.key === 'string' ? { ...run, decisions: [...(run.decisions || []).filter((d) => d.key !== event.decision.key), { ...event.decision, fresh: true }] } : run;
    // The run's end has the open decisions as the runner knows them (fresh: the Manager has not been asked yet).
    case 'paused': return { ...run, paused: event.paused === true };
    // GitHub (main/github/publish.ts): the run's work branch, the question at level 1, and the pull request.
    case 'github': return githubOf(event) ? { ...run, github: githubOf(event) } : run;
    // The project's own tests, run by the app in a locked container (main/team/test-check.ts).
    case 'tests': return event.running ? { ...run, tests: { ...(run.tests || {}), running: true } } : event.result ? { ...run, tests: testsOf(event.result) } : run;
    case 'run-finished': return { ...run, paused: false, status: event.status, summary: event.summary, files: event.files, calls: event.calls, usage: event.usage, totals: event.totals || null, ...(Array.isArray(event.decisions) ? { decisions: event.decisions } : event.status === 'stopped' ? { decisions: [] } : {}), ...(event.starts ? { starts: event.starts } : {}), ...(event.integration ? { integration: integrationOf(event.integration) } : {}), ...(event.parallel ? { parallel: event.parallel } : {}), ...(Array.isArray(event.capacity) ? { capacity: event.capacity.slice(0, 4).map((c) => ({ kind: String(c?.kind || ''), message: String(c?.message || '').slice(0, 400) })) } : {}), ...(event.reviews ? { reviews: event.reviews } : {}), ...(typeof event.slowCalls === 'number' ? { slowCalls: event.slowCalls } : {}) };
    // Phase 7: the run's changes checked together (main/team/execution.ts), shown on the run card.
    case 'integration': return event.result ? { ...run, integration: integrationOf(event.result) } : run;
    // Phase 7.1: a provider request with no output yet (still working when it started); the latest per task and kind.
    case 'slow': return typeof event.taskId === 'string' ? { ...run, slow: [...(run.slow || []).filter((x) => !(x.taskId === event.taskId && x.kind === event.kind)), { taskId: event.taskId, kind: event.kind === 'review' ? 'review' : 'work', agentId: String(event.agentId || ''), agentName: String(event.agentName || '').slice(0, 48), tool: String(event.tool || ''), model: event.model ? String(event.model).slice(0, 64) : null, afterMs: Number(event.afterMs) || 0, started: event.started === true }].slice(-12) } : run;
    default: return run;
  }
}

// What each agent in the tree is doing in a run, using the tree's own status names.
const TREE_STATE = { working: 'working', waiting_context: 'working', reviewing: 'reviewing', waiting: 'queued', queued: 'queued', done: 'completed', unverified: 'completed', failed: 'blocked', blocked: 'blocked', stopped: 'interrupted' };
const RANK = ['working', 'reviewing', 'queued', 'blocked', 'interrupted', 'completed'];
export function nodeStates(run) {
  const states = {};
  if (!run) return states;
  for (const t of run.tasks) {
    const node = t.agentId || t.plannedAgentId;
    if (!node) continue;
    const next = TREE_STATE[t.status];
    if (!next) continue;
    if (!states[node] || RANK.indexOf(next) < RANK.indexOf(states[node])) states[node] = next;
  }
  return states;
}

// A run that was going on when the app closed cannot continue.
export function settleTeamRun(run) {
  if (!run || run.status !== 'running') return run;
  return { ...run, outputs: (run.outputs || []).map((o) => (o.done ? o : { ...o, done: true, failed: 'The app closed while this agent was writing.' })), status: 'stopped', summary: 'The app closed while the team was working. Files already written stay in the project folder.', tasks: run.tasks.map((t) => (['waiting', 'working', 'waiting_context', 'reviewing'].includes(t.status) ? { ...t, status: 'stopped' } : t)) };
}

// ---- Setting up the team in one step -----------------------------------------------------------
// Connects the agents that have no tool yet to the tools that are signed in with a subscription.
// Builders and the Manager go on the first tool; reviewers go on another tool when there is one, so
// work is checked by a different provider. Agents the user already set to a real tool are kept.

const TOOL_ORDER = ['codex', 'claude', 'conn_orqestraai', 'gemini', 'copilot', 'kimi'];
// Which tool each role starts on when both are connected (the Manager still picks per task).
export const PREFERRED_TOOL = { Manager: 'claude', Planner: 'claude', Designer: 'claude', Writer: 'claude', 'Code Reviewer': 'claude', Reviewer: 'claude', 'Security Reviewer': 'codex', Builder: 'codex', Developer: 'codex', Researcher: 'claude', Database: 'codex', Tester: 'codex', Debugger: 'codex' };

export function firstModel(status) {
  const models = status?.models || [];
  return (models.find((m) => m.isDefault) || models[0] || null)?.id ?? null;
}

// The tool for the n-th agent of a role: the role's preferred tool first, then the other, in turn, so a
// role with several agents has some on each tool and the Manager can pick per task.
// The nth agent of a role (0 first) goes on the role's preferred tool, the next ones on the other tools in order, so
// agents with the same role run on different AIs before any AI gets a second one.
function toolFor(role, ready, nth) {
  const preferred = ready.find((t) => t.provider === PREFERRED_TOOL[role]) || ready[0];
  const order = [preferred, ...ready.filter((t) => t !== preferred)];
  return order[nth % order.length];
}

// Claude Code and Codex come first: the team's markup (plans, files, reviews) is proven on them. Gemini, Copilot and
// Kimi come after them, so they become the extra agents (a third builder, a second reviewer) and work alongside; when
// one of them is the only tool, every agent runs on it.
// Add AI connections are never given to agents automatically: one may be billed per use, so the user chooses it for an
// agent (Add AI's Use for, or the agent editor).
export function teamTools(statuses) {
  // The built-in Orqestra AI is subscription-backed, so it can fill the team's roles automatically.
  // User-added API connections stay opt-in because they may incur per-use charges.
  const ready = readyProviders(statuses).filter((s) => !isConnectionId(s.provider) || s.provider === 'conn_orqestraai');
  const text = ['gemini', 'copilot', 'kimi'];
  return [...ready.filter((s) => !text.includes(s.provider)), ...ready.filter((s) => text.includes(s.provider))];
}

export function autoTeam(graph, statuses) {
  const ready = teamTools(statuses).sort((a, b) => TOOL_ORDER.indexOf(a.provider) - TOOL_ORDER.indexOf(b.provider));
  if (!ready.length) return { graph, changed: [] };
  const changed = [];
  const seen = {};
  const nodes = [...(graph?.nodes || [])].sort(byPriority).map((n) => {
    const nth = n.role === 'Manager' ? 0 : (seen[n.role] = (seen[n.role] ?? -1) + 1);
    if (isRealAgent(n)) return n;
    const status = toolFor(n.role, ready, nth);
    changed.push({ id: n.id, name: n.name, tool: status.name });
    return { ...n, ...nodeFieldsFor({ provider: status.provider, model: firstModel(status), effort: null }, status) };
  });
  const order = new Map((graph?.nodes || []).map((n, i) => [n.id, i]));
  return { graph: { ...graph, nodes: nodes.sort((a, b) => order.get(a.id) - order.get(b.id)) }, changed: changed.sort((a, b) => order.get(a.id) - order.get(b.id)) };
}

// When both tools are connected but every agent runs on the same one: move the roles that suit the other
// tool there (Builder and Tester to Codex, Planner, Designer and reviews to Claude), so they work together.
export function usesOneTool(graph, statuses) {
  const ready = teamTools(statuses);
  const tools = new Set((graph?.nodes || []).filter((n) => n.role !== 'Manager' && isRealAgent(n)).map((n) => n.agent.tool));
  return ready.length > 1 && tools.size === 1;
}

export function mixTeam(graph, statuses) {
  const ready = teamTools(statuses).sort((a, b) => TOOL_ORDER.indexOf(a.provider) - TOOL_ORDER.indexOf(b.provider));
  if (ready.length < 2) return { graph, changed: [] };
  const changed = [];
  const seen = {};
  const want = new Map();
  for (const n of [...(graph?.nodes || [])].sort(byPriority)) {
    if (n.role === 'Manager' || !isRealAgent(n)) continue;
    want.set(n.id, toolFor(n.role, ready, (seen[n.role] = (seen[n.role] ?? -1) + 1)));
  }
  const nodes = (graph?.nodes || []).map((n) => {
    const target = want.get(n.id);
    if (!target || target.provider === n.agent.tool) return n;
    changed.push({ id: n.id, name: n.name, tool: target.name });
    return { ...n, ...nodeFieldsFor({ provider: target.provider, model: firstModel(target), effort: null }, target) };
  });
  return { graph: { ...graph, nodes }, changed };
}

// True when the Manager could answer but no agent in the tree can work yet.
export function teamNeedsSetup(graph, statuses) {
  return readyProviders(statuses).length > 0 && (graph?.nodes || []).some((n) => n.role !== 'Manager') && teamAgents(graph).length === 0;
}

// ---- The Planner (decision A6) and re-planning ------------------------------------------------
// With a working Planner, the Manager ends a build request with a brief instead of a plan:
// <orqestra-plan-request>{"brief": "..."}</orqestra-plan-request>. The window then asks the Planner.

const PLAN_REQUEST = /<orqestra-plan-request>\s*([\s\S]*?)\s*<\/orqestra-plan-request>\s*$/;

export function parsePlanRequest(raw) {
  const source = String(raw ?? '');
  const match = PLAN_REQUEST.exec(source);
  if (!match) return { body: source, brief: null };
  try {
    const brief = text(JSON.parse(match[1])?.brief, 6000);
    return brief ? { body: source.slice(0, match.index).trimEnd(), brief } : { body: source, brief: null };
  } catch {
    return { body: source, brief: null };
  }
}

// The Planner that makes the plans: the highest priority Planner that runs on a real tool.
export function plannerOf(graph) {
  return teamAgents(graph).filter((a) => a.role === 'Planner').sort(byPriority)[0] || null;
}

// What a run still owes: every task that is not finished, and every task that finished without being verified
// (`verify`: its files exist, but no review or test approved them). A task's deliverables are kept on it, so a new
// plan can build on files that already exist.
export function outstandingRequirements(run) {
  return (run?.tasks || []).filter((t) => t.status !== 'done').map((t) => ({
    title: String(t.title || '').slice(0, 160), role: String(t.role || '').slice(0, 40), deliverables: (t.deliverables || []).filter((d) => typeof d === 'string').slice(0, 20),
    ...(t.goal ? { goal: String(t.goal).slice(0, 600) } : {}), ...(t.status === 'unverified' ? { verify: true } : {}),
  }));
}

// A re-plan sometimes keeps a dependency on a task of an earlier round (seen in the Commercial padel test: "t2 depends on
// t1" with only t2 in the plan). Such a dependency is never dropped unchecked (Philip, 7 December 2026):
// - the earlier task is done and wrote files: the dependency is met, so it becomes references to those files, which the
//   main process checks are in the project folder before anything starts;
// - the earlier task is not done, and a task of this plan makes the same files (or has its title): it waits for that task;
// - otherwise it stays, and the start is refused with the reason (main/team/plan.ts), instead of running on a guess.
// earlierRuns: the chat's earlier team runs, oldest first. Returns the plan and what was done with each dependency.
export function resolveDependencies(plan, earlierRuns = []) {
  if (!plan || !Array.isArray(plan.tasks)) return { plan, met: [], moved: [], open: [] };
  const ids = new Set(plan.tasks.map((t) => t.id));
  if (plan.tasks.every((t) => (t.dependsOn || []).every((d) => ids.has(d)))) return { plan, met: [], moved: [], open: [] };
  const earlier = (id) => { for (const r of [...earlierRuns].reverse()) { const t = (r?.tasks || []).find((x) => x.id === id); if (t) return t; } return null; };
  const met = [], moved = [], open = [];
  const tasks = plan.tasks.map((t) => {
    const deps = [];
    const refs = [];
    for (const d of t.dependsOn || []) {
      if (ids.has(d)) { deps.push(d); continue; }
      const before = earlier(d);
      const files = [...new Set((before?.files || []).map((f) => f?.path).filter((x) => typeof x === 'string' && x))];
      if (before && before.status === 'done' && files.length) {
        for (const file of files.slice(0, 6)) refs.push({ file, why: `Made by "${String(before.title).slice(0, 80)}" in an earlier round.`, full: true });
        met.push({ task: t.id, dependsOn: d, files: files.slice(0, 6) });
        continue;
      }
      const want = new Set((before?.deliverables || []).map(normPath));
      const same = before && plan.tasks.find((x) => x.id !== t.id && ((x.deliverables || []).some((f) => want.has(normPath(f))) || String(x.title).trim().toLowerCase() === String(before.title).trim().toLowerCase()));
      if (same) { deps.push(same.id); moved.push({ task: t.id, dependsOn: d, to: same.id }); continue; }
      deps.push(d);
      open.push({ task: t.id, dependsOn: d, why: !before ? 'no task has that id in this plan or an earlier round' : before.status === 'done' ? `"${String(before.title).slice(0, 80)}" finished without files to hand over` : `"${String(before.title).slice(0, 80)}" is not done and no task of this plan makes its files` });
    }
    if (!refs.length && deps.length === (t.dependsOn || []).length && deps.every((d, i) => d === t.dependsOn[i])) return t;
    const have = new Set((t.handoff?.references || []).map((r) => normPath(r?.file)));
    const extra = refs.filter((r) => !have.has(normPath(r.file)));
    return { ...t, dependsOn: [...new Set(deps)], ...(extra.length ? { handoff: { ...(t.handoff || {}), references: [...(Array.isArray(t.handoff?.references) ? t.handoff.references : []), ...extra] } } : {}) };
  });
  return { plan: { ...plan, tasks }, met, moved, open };
}

// The message that asks the Manager to fix a run that did not finish. It says what happened, which files exist and,
// one by one, every requirement that is still open or not verified, so the next plan builds on the work and leaves
// nothing out.
// earlier: the files the project's earlier runs wrote (the window passes them). Without them a re-plan after a run that
// wrote nothing read "Files already in the project folder: none" while the API, tests and README were there (Commercial
// padel test), so the new plan never pointed the web page at the API and its agent had to ask the person.
export function replanMessage(run, earlier = []) {
  const tasks = run.tasks.map((t) => `- ${t.title} (${t.role}): ${t.status}${t.note ? ` — ${t.note}` : ''}${t.review && !t.review.approved ? `; review: ${t.review.problems.slice(0, 3).join('; ')}` : ''}${t.brief?.unresolved?.length ? `; unresolved: ${t.brief.unresolved.slice(0, 3).join('; ')}` : ''}`);
  const files = [...new Set([...(run.files || []), ...run.tasks.flatMap((t) => t.files || [])].map((f) => f.path).concat(earlier.filter((p) => typeof p === 'string' && p)))].slice(0, 60);
  const all = outstandingRequirements(run);
  const open = all.filter((r) => !r.verify);
  const check = all.filter((r) => r.verify);
  const line = (r) => `- ${r.title}${r.deliverables.length ? `: ${r.deliverables.join(', ')}` : ''}`;
  return [
    `The team run "${run.goal}" did not finish. ${run.summary || ''}`.trim(),
    'Tasks:', ...tasks,
    `Files already in the project folder: ${files.length ? files.join(', ') : 'none'}.`,
    ...(run.tests?.state === 'failed' ? [`The project's tests fail when the app runs them (${run.tests.note}). Output:`, ...run.tests.suites.filter((x) => x.state === 'failed').map((x) => `${x.root || 'project'}:\n${x.output.slice(-1200)}`), 'The new plan must make these tests pass.'] : []),
    ...(open.length ? ['Requirements still open (every one must be in the new plan, with these deliverables):', ...open.map(line)] : []),
    ...(check.length ? ['Finished but not verified (the new plan must check and test each one, and fix what is wrong):', ...check.map(line)] : []),
    `Make a new plan for what is left. Keep the goal "${run.goal}". Build on the files that exist, and change them only where needed. When a task needs an existing file (for example the API a page calls), add it to the task's handoff references as {"file": "<path>", "full": true}, so its agent reads it instead of asking. Fit the team to what went wrong (for example a Debugger after failed reviews, a Tester after bugs). Reply in the language I used earlier in this conversation.`,
  ].join('\n');
}

// Automatic recovery (unified-conversation-plan §4.4). A run that failed, or finished with work nobody verified, is
// re-planned without the person: the open requirements go back to the Manager, which plans what is left. Bounded:
// at most MAX_AUTO_REPLANS per chain (the first run and every re-plan after it), and the chain shares one request
// budget (CHAIN_CALLS, the runner's limit) and the account's cost cap on the server. Never after Stop, and never
// for a problem only the person can solve (sign-in, usage limit, a model that is gone, a question for them): the
// run then ends honestly with what was finished. Plain code; the Manager is only asked for the new plan.
export const MAX_AUTO_REPLANS = 2;
export const CHAIN_CALLS = 25;
// The chain's cost budget (micro-dollars, what Orqestra AI charges): the first plan, every run with its reviews and tests,
// and every re-plan count against it (Philip, 7 December 2026: "the whole chain uses the same cost budget"). The runner
// stops at it (main/team/runner.ts budget); recovery never plans another round past it. Subscriptions report no cost.
export const CHAIN_MICROS = 2_000_000;
const micros = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
// What a run's requests cost (its usage ledger).
export function runCostMicros(run) {
  return (run?.usageEntries || []).reduce((n, e) => n + micros(e?.costMicros), 0);
}
// The chain a plan starts in: the one its request carried (a re-plan), or a new one; the plan's own cost (the Planner or
// Lead that wrote it) is added, so planning is paid from the same budget.
export function startChain(chain, runId, planMessage) {
  const plan = micros(planningUsage(planMessage)?.usage?.chargedMicros);
  return { id: typeof chain?.id === 'string' && chain.id ? chain.id : String(runId), replans: chain?.replans | 0, spentCalls: chain?.spentCalls | 0, spentMicros: micros(chain?.spentMicros) + plan };
}
const PERSON_KINDS = new Set(['signed_out', 'usage_limit', 'limit', 'model_unavailable', 'unknown', 'user_input']);
export function chainOf(run) {
  const c = run?.chain;
  return { id: typeof c?.id === 'string' && c.id ? c.id : run?.id || null, replans: Number.isInteger(c?.replans) && c.replans > 0 ? c.replans : 0, spentCalls: Number.isInteger(c?.spentCalls) && c.spentCalls > 0 ? c.spentCalls : 0, spentMicros: micros(c?.spentMicros) };
}
export function autoRecovery(run) {
  if (!run || run.status === 'running') return { replan: false, why: 'running' };
  if (run.status === 'stopped') return { replan: false, why: 'stopped' };
  const requirements = outstandingRequirements(run);
  if (!requirements.length) return { replan: false, why: run.status === 'done' ? 'done' : 'nothing' };
  const person = (run.tasks || []).find((t) => t.status !== 'done' && t.status !== 'unverified' && t.reason && PERSON_KINDS.has(t.reason.kind));
  if (person) return { replan: false, why: 'person', task: person.title, kind: person.reason.kind };
  const chain = chainOf(run);
  if (chain.replans >= MAX_AUTO_REPLANS) return { replan: false, why: 'replans' };
  const spentCalls = chain.spentCalls + (Number.isInteger(run.calls) && run.calls > 0 ? run.calls : 0);
  if (spentCalls >= CHAIN_CALLS) return { replan: false, why: 'budget' };
  const spentMicros = chain.spentMicros + runCostMicros(run);
  if (spentMicros >= CHAIN_MICROS) return { replan: false, why: 'budget' };
  return { replan: true, requirements, chain: { id: chain.id, replans: chain.replans + 1, spentCalls, spentMicros } };
}
// The chain a plan continues: the one its user message carried (an automatic re-plan), or none (a new chain).
export function chainFor(messages, assistantId) {
  const i = (messages || []).findIndex((m) => m.id === assistantId);
  for (let j = i - 1; j >= 0; j--) {
    const m = messages[j];
    if (m.kind === 'user') return m.chain && typeof m.chain.id === 'string' ? m.chain : null;
  }
  return null;
}

// A plan made in answer to a re-plan, with every open requirement of the earlier run kept. A requirement is covered
// when a task of the new plan has all its deliverables (or, without deliverables, its title). One that is not is added
// back as its own task: the same work, or for an unverified one a Tester's task that checks and tests it. A plan holds
// at most 8 tasks; when it is full, what is missing is added to the task of the same role (or the last task), so a
// requirement is never dropped. Returns the plan (the same object when nothing was missing) and the titles added back.
const normPath = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
export const MAX_PLAN_TASKS = 8;
export function keepRequirements(plan, requirements) {
  if (!plan || !Array.isArray(plan.tasks) || !Array.isArray(requirements) || !requirements.length) return { plan, added: [] };
  const covered = new Set(plan.tasks.flatMap((t) => (t.deliverables || []).map(normPath)));
  const titles = new Set(plan.tasks.map((t) => String(t.title || '').trim().toLowerCase()));
  const missing = requirements.filter((r) => (r.deliverables.length ? r.deliverables.some((d) => !covered.has(normPath(d))) : !titles.has(r.title.trim().toLowerCase())));
  if (!missing.length) return { plan, added: [] };
  const ids = new Set(plan.tasks.map((t) => t.id));
  const fresh = () => { let n = 0, id; do { id = `kept-${++n}`; } while (ids.has(id)); ids.add(id); return id; };
  const open = (r) => r.deliverables.filter((d) => !covered.has(normPath(d)));
  const what = (r) => (r.verify ? `Check and test "${r.title}" (finished but not verified) and fix what is wrong.` : r.goal || r.title);
  const asTask = (r) => ({ id: fresh(), title: (r.verify ? `Verify: ${r.title}` : r.title).slice(0, 160), role: r.verify ? 'Tester' : r.role || 'Developer', goal: what(r), dependsOn: [], deliverables: open(r) });
  const tasks = plan.tasks.map((t) => ({ ...t, deliverables: [...(t.deliverables || [])] }));
  for (const r of missing) {
    if (tasks.length < MAX_PLAN_TASKS) { tasks.push(asTask(r)); continue; }
    // A full plan: the task of the same role takes it on (or the last task), with its files and a line in its goal.
    const role = r.verify ? 'Tester' : r.role;
    const host = [...tasks].reverse().find((t) => t.role === role) || tasks[tasks.length - 1];
    host.deliverables = [...new Set([...host.deliverables, ...open(r)])];
    host.goal = `${host.goal || host.title}\nAlso: ${what(r)}`.slice(0, 3000);
  }
  return { plan: { ...plan, tasks }, added: missing.map((r) => (r.verify ? `Verify: ${r.title}` : r.title)) };
}

// The open requirements a reply's plan must keep: those of the re-plan request just before it in the conversation.
export function requirementsFor(messages, assistantId) {
  const i = (messages || []).findIndex((m) => m.id === assistantId);
  for (let j = i - 1; j >= 0; j--) {
    const m = messages[j];
    if (m.kind === 'user') return Array.isArray(m.requirements) ? m.requirements : [];
  }
  return [];
}

// ---- Decision points (Lightweight Manager phase 5, Deterministic Orchestration) -------------------------
// Routine transitions (the queue, dependencies, reservations, retries, backups) are handled by the runner in code and
// never reach the Manager. A blocker the rules cannot settle becomes a decision point. When the run has nothing else it
// can do, the window asks the Manager once about all new decision points together, with the compact project status
// (coordinationFor) it sends with every message. A decision point is asked about once: the same unresolved blocker
// (same fingerprint), after a retry, a reconnect or a restart, never asks again. New information gives a new
// fingerprint; the person can always ask again with "Re-plan" on the run card.
// alreadyAsked: fingerprints asked about in other runs of the project (a new plan that runs into the same blocker does
// not ask again).
// A result as the window keeps it: bounded, and only the structured fields (never an agent's answer).
function compactResult(r) {
  const strs = (v, n, max) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.slice(0, max)).slice(0, n) : []);
  return {
    missionId: String(r.missionId || '').slice(0, 140), version: Number(r.version) || 0, status: String(r.status || ''), summary: String(r.summary || '').slice(0, 300),
    changed: strs(r.changed, 20, 200), line: String(r.line || '').slice(0, 300), blockers: strs(r.blockers, 4, 240), followUps: strs(r.followUps, 4, 24),
    verification: (Array.isArray(r.verification) ? r.verification : []).slice(0, 16).map((v) => ({ check: String(v?.check || '').slice(0, 200), state: ['passed', 'failed', 'blocked', 'not_run'].includes(v?.state) ? v.state : 'not_run', by: String(v?.by || '') })),
  };
}

// ---- Centralized user communication (phase 6) --------------------------------------------------------------
// A specialist's question for the person is a card in the Manager chat, without a model call: who asks (agent and task),
// the question, why, the blocker and the options. The same question from several agents is one card. The answer goes
// to the main process (team:answer), which gives it to every task that asked it.
function cardOf(q, runId) {
  const strs = (v, n, max) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.slice(0, max)).slice(0, n) : []);
  return {
    key: String(q.key), runId: String(q.runId || runId || ''), question: String(q.question || '').slice(0, 400), why: String(q.why || '').slice(0, 300), blocker: String(q.blocker || '').slice(0, 240), options: strs(q.options, 6, 120),
    askers: (Array.isArray(q.askers) ? q.askers : []).slice(0, 8).map((a) => ({ taskId: String(a?.taskId || ''), missionId: String(a?.missionId || '').slice(0, 140), agentId: String(a?.agentId || ''), agentName: String(a?.agentName || '').slice(0, 48) })),
    status: q.status === 'answered' ? 'answered' : 'pending',
  };
}
export function askersText(askers) {
  return (askers || []).map((a) => `${a.agentName || a.agentId} (task ${a.taskId})`).join(', ') || 'a specialist';
}

// The cards to add or update in a project's chat: one message per question key, from the runs' questions (and, after a
// restart, the main process's pending questions). Returns the new message list, or null when nothing changed.
export function withQuestionCards(messages, pending = []) {
  const list = [...(messages || [])];
  const byKey = new Map(list.map((m, i) => [m.kind === 'agentQuestion' ? m.key : null, i]).filter(([k]) => k));
  let changed = false;
  const all = [...list.filter((m) => m.kind === 'team' && m.run).flatMap((m) => (m.run.questions || []).map((q) => ({ ...q, runId: q.runId || m.run.id }))), ...pending.map((q) => cardOf(q))];
  for (const q of all) {
    if (q.status !== 'pending') continue;
    const at = byKey.get(q.key);
    if (at === undefined) { list.push({ id: `q-${q.key}`, kind: 'agentQuestion', ...q }); byKey.set(q.key, list.length - 1); changed = true; continue; }
    const card = list[at];
    const more = q.askers.filter((a) => !card.askers.some((b) => b.missionId === a.missionId));
    if (more.length && !card.answered) { list[at] = { ...card, askers: [...card.askers, ...more] }; changed = true; }
  }
  return changed ? list : null;
}

export function pendingDecisions(run, alreadyAsked = []) {
  if (!run || !['done', 'failed'].includes(run.status)) return [];
  const asked = new Set([...(run.askedDecisions || []), ...alreadyAsked]);
  return (run.decisions || []).filter((d) => d && typeof d.key === 'string' && d.fresh !== false && !asked.has(d.key));
}

export const DECISION_PREFIX = 'The team needs your decision on';
// Escalations are bounded: the Manager is asked automatically at most once per message from the person. When the last
// message the person's side sent was itself an automatic decision request (its plan ran into a new blocker), the run
// card shows the blocker and "Re-plan" instead, so plan → blocker → decision can never loop on its own.
export function autoDecisionAllowed(messages) {
  const last = [...(messages || [])].reverse().find((m) => m.kind === 'user');
  return !last || !String(last.text || '').startsWith(DECISION_PREFIX);
}

export function markDecisionsAsked(run, keys) {
  return { ...run, askedDecisions: [...new Set([...(run.askedDecisions || []), ...keys])].slice(-50) };
}

const clipText = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// The Manager's question at a decision point: the task, the blocker, the decision needed and what waits for it. The
// project status (every task's state) comes with the message as the compact context, so it is not repeated here.
export function decisionMessage(run, decisions) {
  const title = (id) => run.tasks.find((t) => t.id === id)?.title || id;
  const lines = decisions.slice(0, 5).map((d) => [
    `- Task ${d.taskId} “${clipText(d.title, 80)}” (${d.role}): ${clipText(d.blocker, 240)}`,
    d.detail && !String(d.blocker || '').includes(d.detail) ? `  What the app saw: ${clipText(d.detail, 300)}` : '',
    (d.tried || []).length ? `  Already tried: ${d.tried.map((x) => clipText(x, 120)).join('; ')}.` : '',
    (d.waiting || []).length ? `  Waiting for it: ${d.waiting.map((w) => `“${clipText(title(w), 60)}”`).join(', ')}.` : '',
    `  Decision needed: ${d.decision}`,
  ].filter(Boolean).join('\n'));
  return [
    `${DECISION_PREFIX} “${clipText(run.goal, 120)}”. Tasks that did not depend on ${decisions.length === 1 ? 'this' : 'these'} continued; the project status below is current.`,
    ...lines,
    'Keep the existing plan: change only what this decision needs (a plan with the same goal and only the changed or new tasks), or ask me one short question if only I can decide. Never do the work of a specialist yourself. Reply in the language I used earlier in this conversation.',
  ].join('\n');
}

// Products (web pages the team built) in the tree. The main process finds them in the project's folder;
// here they are linked to the agents that wrote or reviewed their files, and placed under those agents.
const ACTIVE = ['waiting', 'queued', 'working', 'waiting_context', 'reviewing'];
const inProduct = (file, product) => product.files.includes(file) || (product.folder !== '' && file.startsWith(`${product.folder}/`));

export function productLinks(product, messages, graph) {
  const known = new Set((graph?.nodes || []).map((n) => n.id));
  const agents = [];
  let building = false;
  for (const m of messages || []) {
    if (m.kind !== 'team' || !m.run) continue;
    for (const t of m.run.tasks || []) {
      const files = [...(t.deliverables || []), ...(t.files || []).map((f) => f.path)];
      const named = t.product && (product.plannedIds || []).includes(t.product);
      if (!named && !files.some((f) => inProduct(f, product))) continue;
      for (const id of [t.agentId || t.plannedAgentId, t.review?.reviewerId]) if (id && known.has(id) && !agents.includes(id)) agents.push(id);
      if (m.run.status === 'running' && ACTIVE.includes(t.status)) building = true;
    }
  }
  return { agents, building };
}

const NODE = { w: 224, h: 159 };
const overlaps = (a, b) => Math.abs(a.x - b.x) < NODE.w + 20 && Math.abs(a.y - b.y) < NODE.h + 30;

export function placeProducts(products, messages, graph, positions = {}) {
  const nodes = graph?.nodes || [];
  const placed = [];
  const bottom = nodes.length ? Math.max(...nodes.map((n) => n.y)) : 0;
  const left = nodes.length ? Math.min(...nodes.map((n) => n.x)) : 0;
  for (const product of products || []) {
    const links = productLinks(product, messages, graph);
    const linked = nodes.filter((n) => links.agents.includes(n.id));
    const saved = positions?.[product.id];
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      placed.push({ ...product, x: saved.x, y: saved.y, agents: links.agents, building: links.building });
      continue;
    }
    // Under the lowest of its agents (the last to work on it), one row down.
    const lowest = linked.length ? Math.max(...linked.map((n) => n.y)) : 0;
    const under = linked.filter((n) => n.y >= lowest - NODE.h / 2);
    const spot = linked.length
      ? { x: Math.round(under.reduce((s, n) => s + n.x, 0) / under.length), y: lowest + NODE.h + 56 }
      : { x: left, y: bottom + NODE.h + 56 };
    while ([...nodes, ...placed].some((other) => overlaps(spot, other))) spot.x += NODE.w + 30;
    placed.push({ ...product, ...spot, agents: links.agents, building: links.building });
  }
  return placed;
}

// The preview address of a product: its own host, its entry page, and a version so it reloads after changes.
export function previewUrl(host, product, version = 0) {
  if (!host || !product) return null;
  return `orqestra-preview://${host}/${product.entry.split('/').map(encodeURIComponent).join('/')}?v=${version}`;
}

// ---- Usage in a run's details (Stage 3) -----------------------------------------------------------
// Numbers only, from the runner's ledger and the planning call. A call the tool reported no usage for
// is "Unavailable"; totals that leave such calls out are "Partial".

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const tokens = (u) => (u && u.inputTokens != null && u.outputTokens != null
  ? `${fmt(u.inputTokens)} in${u.cachedInputTokens ? ` (${fmt(u.cachedInputTokens)} cached)` : ''} · ${fmt(u.outputTokens)} out`
  : 'Unavailable');

export function runUsage(run) {
  if (!run) return null;
  const entries = run.usageEntries || [];
  const byAgent = new Map();
  for (const e of entries) {
    const a = byAgent.get(e.agentId) || { name: e.agentName, role: e.role, calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, unavailable: 0, kinds: {} };
    a.calls += 1;
    a.kinds[e.kind] = (a.kinds[e.kind] || 0) + 1;
    if (e.inputTokens == null || e.outputTokens == null) a.unavailable += 1;
    a.inputTokens += e.inputTokens || 0;
    a.cachedInputTokens += e.cachedInputTokens || 0;
    a.outputTokens += e.outputTokens || 0;
    byAgent.set(e.agentId, a);
  }
  const plan = run.planning;
  const planKnown = Boolean(plan?.usage && plan.usage.inputTokens != null && plan.usage.outputTokens != null);
  const rows = [];
  if (plan) rows.push({ label: `Planning · ${plan.name} (${plan.by})`, calls: 1, text: tokens(plan.usage) });
  for (const a of byAgent.values()) {
    const kinds = Object.entries(a.kinds).map(([k, n]) => `${n} ${k === 'worker' ? 'work' : k}`).join(', ');
    rows.push({ label: `${a.name} (${a.role})`, calls: a.calls, kinds, text: a.unavailable === a.calls ? 'Unavailable' : `${tokens(a)}${a.unavailable ? ' · Partial' : ''}` });
  }
  const unavailable = [...byAgent.values()].reduce((n, a) => n + a.unavailable, 0) + (plan && !planKnown ? 1 : 0);
  const sum = (k) => [...byAgent.values()].reduce((n, a) => n + a[k], 0) + (planKnown ? plan.usage[k] || 0 : 0);
  const calls = entries.length + (plan ? 1 : 0);
  const t = run.totals || {};
  return {
    rows,
    calls,
    retries: t.retries || 0,
    contextRequests: t.contextRequests || 0,
    total: calls === 0 ? 'No model calls yet' : unavailable === calls ? 'Unavailable' : `${tokens({ inputTokens: sum('inputTokens'), cachedInputTokens: sum('cachedInputTokens'), outputTokens: sum('outputTokens') })}${unavailable ? ' · Partial' : ''}`,
    partial: unavailable > 0,
  };
}

// Problems a previewed page showed (main/preview/problems.ts), per project. The same problem is kept once.
export const MAX_PROBLEMS = 20;
const KINDS = ['error', 'missing', 'blocked'];
const shortText = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function readProblem(raw) {
  if (!raw || typeof raw !== 'object' || !KINDS.includes(raw.kind)) return null;
  const message = shortText(raw.message, 400);
  if (!message) return null;
  return { kind: raw.kind, message, page: shortText(raw.page, 200), source: shortText(raw.source, 200), line: Number.isInteger(raw.line) && raw.line > 0 ? raw.line : null };
}

export function addProblem(list, problem) {
  if (!problem) return list || [];
  const same = (p) => p.kind === problem.kind && p.message === problem.message && p.source === problem.source && p.line === problem.line;
  if ((list || []).some(same)) return list;
  return [...(list || []), problem].slice(-MAX_PROBLEMS);
}

const underProduct = (file, product) => Boolean(file) && (product.folder === '' || file.startsWith(`${product.folder}/`) || product.files.includes(file));
export function problemsFor(product, list) {
  if (!product) return [];
  return (list || []).filter((p) => underProduct(p.page, product) || (!p.page && underProduct(p.source, product)));
}

const KIND_LABEL = { error: 'Script error', missing: 'Missing file', blocked: 'Blocked' };
export function problemLine(p) {
  const where = p.source && p.kind !== 'missing' ? ` (${p.source}${p.line ? `, line ${p.line}` : ''})` : '';
  return `${KIND_LABEL[p.kind]}: ${p.message}${where}`;
}

// The message that asks the Manager to fix what the preview showed.
export function fixMessage(product, problems) {
  return [
    `The preview of "${product.name}" (${product.entry}) shows ${problems.length === 1 ? 'this problem' : 'these problems'}:`,
    ...problems.slice(0, 10).map((p) => `- ${problemLine(p)}`),
    `Files of this product: ${product.files.slice(0, 40).join(', ')}.`,
    'Make a plan that fixes this. Change only the files that need it, and keep everything that already works. Reply in the language I used earlier in this conversation.',
  ].join('\n');
}

// The products in the tree: what the main process found in the folder, plus what the latest plans named.
// A named product takes the found one with the same folder (and its name); one with no files yet is shown
// as planned, so the user sees it in the tree from the moment the run starts.
const productKey = (folder) => folder || 'root';
export function mergeProducts(found, messages) {
  const out = (found || []).map((p) => ({ ...p, plannedIds: [] }));
  const runs = (messages || []).filter((m) => m.kind === 'team' && m.run).map((m) => m.run);
  const latest = runs.at(-1);
  for (const run of runs) {
    for (const planned of run.products || []) {
      const match = out.find((p) => p.folder.toLowerCase() === planned.folder.toLowerCase());
      if (match) {
        if (!match.plannedIds.includes(planned.id)) match.plannedIds.push(planned.id);
        if (match.kind !== 'document' || !match.name) match.name = planned.name;
      } else if (run === latest) {
        const doc = planned.kind === 'document';
        out.push({ id: productKey(planned.folder), folder: planned.folder, entry: doc ? `${planned.folder ? `${planned.folder}/` : ''}rapport.md` : planned.folder ? `${planned.folder}/index.html` : 'index.html', name: planned.name, kind: doc ? 'document' : 'web', files: [], updatedAt: 0, planned: true, plannedIds: [planned.id] });
      }
    }
  }
  return out;
}

// "Select" in the preview: what the page said was clicked (main/preview/picker.ts). It comes from the
// page, so it is cut short and only ever used as quoted text.
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
export function readPicked(data) {
  if (!data || typeof data !== 'object' || data.type !== 'orqestra-picked') return null;
  const tag = oneLine(data.tag, 30).toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(tag)) return null;
  return { tag, path: oneLine(data.path, 200), text: oneLine(data.text, 200), html: typeof data.html === 'string' ? data.html.slice(0, 600) : '' };
}

export function pickedLabel(picked) {
  const text = picked.text ? ` “${picked.text.length > 60 ? `${picked.text.slice(0, 60)}…` : picked.text}”` : '';
  return `<${picked.tag}>${text}`;
}

// The message that asks the Manager to change one part of a product.
export function editMessage(product, picked, request) {
  return [
    `Change one part of "${product.name}" (${product.entry}).`,
    `The part I selected in the preview: the <${picked.tag}> element${picked.path ? ` at ${picked.path}` : ''}${picked.text ? `, with the text "${picked.text}"` : ''}.`,
    picked.html ? `Its HTML starts like this:\n${picked.html}` : null,
    `What I want: ${request.trim()}`,
    `Files of this product: ${product.files.slice(0, 40).join(', ')}.`,
    'Make a plan that changes only this, and keeps everything else as it is. Reply in the language I used earlier in this conversation.',
  ].filter(Boolean).join('\n');
}

// ---- What the team did, step by step, like Claude's activity lines ----------------------------
export const MAX_LOG = 200;
function logEntry(event) {
  switch (event && event.type) {
    case 'run-started': return { type: 'run-started', count: (event.tasks || []).length };
    case 'run-resumed': return { type: 'run-resumed', taskIds: (event.taskIds || []).slice(0, 8).map(String) };
    case 'mode': return { type: 'mode', mode: event.mode === 'solo' ? 'solo' : 'team', why: String(event.why || '').slice(0, 200) };
    case 'task': return { type: 'task', taskId: event.taskId, status: event.status, agentId: event.agentId ?? null, attempt: event.attempt || 1, note: event.note ? String(event.note).slice(0, 300) : null };
    case 'review': return { type: 'review', taskId: event.taskId, reviewerId: event.reviewerId, approved: Boolean(event.approved), problems: (event.problems || []).slice(0, 2).map((p) => String(p).slice(0, 200)) };
    case 'files': return { type: 'files', taskId: event.taskId, files: (event.files || []).slice(0, 12).map((f) => ({ path: String(f.path), bytes: Number(f.bytes) || 0 })) };
    case 'run-finished': return { type: 'run-finished', status: event.status, summary: event.summary ? String(event.summary).slice(0, 300) : null };
    default: return null;
  }
}

// Phase 7: the integration check's result as the run card keeps it (state, a short note, the first problems).
// Phase 7.1: the slow-request line for a task that still works ("Codex has not answered for 2 min; still working").
export function slowText(entry, now = Date.now(), since = null) {
  if (!entry) return '';
  const secs = Math.round((since ? Math.max(entry.afterMs, now - since) : entry.afterMs) / 1000);
  const time = secs >= 120 ? `${Math.round(secs / 60)} min` : `${secs} s`;
  const who = `${entry.agentName || 'The agent'} (${TOOL_NAMES[entry.tool] || entry.tool}${entry.model ? `, ${entry.model}` : ''})`;
  return `${who} has not answered for ${time}${entry.started ? '; the provider is still working on it' : '; waiting for the provider to start'}.`;
}

export function integrationOf(r) {
  const state = ['passed', 'failed', 'blocked', 'not_run'].includes(r?.state) ? r.state : 'not_run';
  return { state, note: String(r?.note || '').slice(0, 300), problems: (Array.isArray(r?.problems) ? r.problems : []).slice(0, 5).map((p) => String(p?.text || '').slice(0, 300)) };
}

export function applyTeamEvent(run, event, now = Date.now()) {
  if (event && event.type === 'output') return { ...run, outputs: addOutput(run.outputs, event, now) };
  const next = applyTeamEventCore(run, event);
  const entry = logEntry(event);
  if (!entry) return next;
  return { ...next, startedAt: run.startedAt ?? now, ...(entry.type === 'run-finished' ? { endedAt: now } : {}), log: [...(run.log || []), { at: now, ...entry }].slice(-MAX_LOG) };
}

const size = (bytes) => (bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} kB` : `${bytes} B`);
const STEP = { working: 'started', reviewing: 'is reviewing', done: 'finished', unverified: 'finished (not reviewed)', failed: 'could not finish', blocked: 'is blocked on', stopped: 'stopped' };
// One activity line: what kind of step it is (for the icon) and its text.
export function logLine(entry, run, nameOf) {
  const task = run.tasks.find((t) => t.id === entry.taskId);
  const title = task ? `“${task.title}”` : 'a task';
  const who = (id) => (id ? nameOf(id) : 'The team');
  switch (entry.type) {
    case 'run-started': return { kind: 'start', text: `The team started ${entry.count} task${entry.count === 1 ? '' : 's'}` };
    // Step 4: the run's mode and why, in one line ("Small, connected job: one builder.").
    case 'mode': return { kind: 'start', text: entry.why || (entry.mode === 'solo' ? 'One builder.' : 'A team.') };
    case 'run-resumed': {
      const names = entry.taskIds.map((id) => run.tasks.find((t) => t.id === id)?.title || id);
      return { kind: 'retry', text: `You retried “${names[0]}”${names.length > 1 ? `; ${names.slice(1).map((n) => `“${n}”`).join(', ')} wait${names.length === 2 ? 's' : ''} for it` : ''}` };
    }
    case 'task':
      if (entry.status === 'waiting') return null;
      if (entry.status === 'working' && entry.attempt > 1) return { kind: 'retry', text: `${who(entry.agentId)} tries ${title} again (attempt ${entry.attempt})${entry.note ? ` — ${entry.note}` : ''}` };
      return { kind: entry.status, text: `${who(entry.agentId)} ${STEP[entry.status] || entry.status} ${title}${['failed', 'blocked'].includes(entry.status) && entry.note ? ` — ${entry.note}` : ''}` };
    case 'review': return entry.approved
      ? { kind: 'approved', text: `${who(entry.reviewerId)} approved ${title}` }
      : { kind: 'changes', text: `${who(entry.reviewerId)} asked for changes to ${title}${entry.problems.length ? `: ${entry.problems.join('; ')}` : ''}` };
    case 'files': return { kind: 'files', text: `${task?.agentId ? nameOf(task.agentId) : 'An agent'} wrote ${entry.files.map((f) => `${f.path} (${size(f.bytes)})`).join(', ')}` };
    case 'run-finished': return { kind: entry.status === 'done' ? 'finished' : 'failed', text: entry.status === 'done' ? 'The team finished' : entry.status === 'stopped' ? 'The run was stopped' : `The run did not finish${entry.summary ? ` — ${entry.summary}` : ''}` };
    default: return null;
  }
}

// "12s", "3m 05s", "1h 02m": how long something has been going on.
export function elapsed(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m ${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

// ---- How much of each subscription is left (the sidebar) ----------------------------------------
const WINDOW_NAME = (l) => (l.windowMinutes === 300 ? '5 hours' : l.windowMinutes >= 7 * 1440 - 60 && l.windowMinutes <= 7 * 1440 + 60 ? 'Week' : l.label);
const TOOL_NAME = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini' };
export function usageRows(statuses, now = Date.now()) {
  return (statuses || []).filter((s) => s.installed && s.signedIn && s.subscription).map((s) => ({
    provider: s.provider,
    name: TOOL_NAME[s.provider] || s.name,
    at: s.limitsAt || null,
    windows: (s.limits || []).map((l) => {
      // A window whose reset time has passed has started over: all of it is left again.
      const restarted = typeof l.resetsAt === 'number' && l.resetsAt > 0 && l.resetsAt * 1000 <= now;
      const left = restarted ? 100 : Math.max(0, Math.min(100, Math.round(100 - Number(l.usedPercent))));
      const resets = typeof l.resetsAt === 'number' && l.resetsAt * 1000 > now ? l.resetsAt * 1000 : null;
      return { name: WINDOW_NAME(l), left, resets };
    }).sort((a, b) => (a.name === '5 hours' ? -1 : b.name === '5 hours' ? 1 : 0)),
  }));
}

// ---- What each agent wrote (main/team/runner.ts "output" events), for the agent's panel ----------
export const MAX_OUTPUTS = 16;
export const OUTPUT_KEEP = 6000;
export function addOutput(list, event, now = Date.now()) {
  const text = typeof event.text === 'string' ? event.text : '';
  const entry = {
    taskId: String(event.taskId), agentId: String(event.agentId), kind: event.kind === 'review' ? 'review' : 'work', attempt: Number(event.attempt) || 1,
    text: event.done ? text.slice(0, OUTPUT_KEEP) : text.slice(-OUTPUT_KEEP), done: Boolean(event.done),
    ...(event.failed ? { failed: String(event.failed).slice(0, 500) } : {}), ...(typeof event.tool === 'string' ? { tool: event.tool.slice(0, 80) } : {}),
    ...(typeof event.model === 'string' && event.model ? { model: event.model.slice(0, 120) } : {}), ...(typeof event.effort === 'string' && event.effort ? { effort: event.effort.slice(0, 20) } : {}), at: now,
  };
  const same = (o) => o.taskId === entry.taskId && o.agentId === entry.agentId && o.kind === entry.kind && o.attempt === entry.attempt;
  const old = (list || []).find(same);
  const rest = (list || []).filter((o) => !same(o));
  const next = [...rest, { ...entry, startedAt: old?.startedAt ?? now }];
  while (next.length > MAX_OUTPUTS) next.splice(next.findIndex((o) => o.done) >= 0 ? next.findIndex((o) => o.done) : 0, 1);
  return next;
}

// Everything one agent did in the project's team runs: what it is writing now, earlier answers (newest
// first) with their task, and the files it wrote.
export function agentWork(messages, agentId) {
  const runs = (messages || []).filter((m) => m.kind === 'team' && m.run).map((m) => m.run);
  const history = [];
  const files = new Map();
  let live = null;
  for (const run of runs) {
    for (const o of run.outputs || []) {
      if (o.agentId !== agentId) continue;
      const task = run.tasks.find((t) => t.id === o.taskId);
      const item = { ...o, taskTitle: task ? task.title : 'A task', goal: run.goal, running: run.status === 'running' };
      if (!o.done && run.status === 'running') live = item;
      else history.push(item);
    }
    for (const t of run.tasks) if (t.agentId === agentId) for (const f of t.files || []) files.set(f.path, f);
  }
  history.sort((a, b) => b.at - a.at);
  return { live, history, files: [...files.values()] };
}

// An agent's answer split into readable parts: text, the files it delivered (shown as one line each,
// also while a file is still being written), and a review's verdict.
export function textParts(text) {
  const parts = [];
  const source = String(text ?? '');
  const tag = /<orqestra-file path="([^"]{1,200})">\r?\n?([\s\S]*?)(<\/orqestra-file>|$)|<orqestra-review>([\s\S]*?)(<\/orqestra-review>|$)/g;
  let at = 0;
  for (const m of source.matchAll(tag)) {
    const before = source.slice(at, m.index).trim();
    if (before) parts.push({ type: 'text', text: before });
    if (m[1] !== undefined) {
      const body = (m[2] || '').replace(/\r?\n$/, '');
      parts.push({ type: 'file', path: m[1], lines: body ? body.split('\n').length : 0, done: Boolean(m[3]) });
    } else {
      let verdict;
      try { verdict = JSON.parse(m[4]); } catch { verdict = null; }
      parts.push(verdict && typeof verdict.approved === 'boolean'
        ? { type: 'review', approved: verdict.approved, problems: Array.isArray(verdict.problems) ? verdict.problems.map(String).slice(0, 10) : [] }
        : { type: 'text', text: m[0] });
    }
    at = m.index + m[0].length;
  }
  const after = source.slice(at).trim();
  if (after) parts.push({ type: 'text', text: after });
  return parts;
}

// A request the user gives one agent directly (from its panel). The same one-task plan the main
// process builds (main/team/plan.ts directPlan), so the run card can show it at once.
export function directPlanFor(request, agent) {
  const text = String(request ?? '').trim();
  const short = text.replace(/\s+/g, ' ');
  return {
    goal: short.length > 160 ? `${short.slice(0, 157)}…` : short,
    tasks: [{ id: 't1', title: short.length > 80 ? `${short.slice(0, 77)}…` : short, role: agent.role, goal: text, dependsOn: [], deliverables: [], open: true, agentId: agent.id }],
    products: [],
  };
}

// The agent's own words in a direct run, for the run card (its last finished answer).
export function directReply(run) {
  if (!run?.direct) return null;
  const answers = (run.outputs || []).filter((o) => o.kind === 'work' && o.done && !o.failed && o.agentId === run.direct.agentId);
  return answers.length ? answers[answers.length - 1].text : null;
}

// Undo: only the newest finished run that wrote files can be undone (then the one before it, and so on),
// so a later change is never lost by undoing an earlier one. The main process checks the same.
const wroteFiles = (run) => (run.files || []).length > 0 || (run.tasks || []).some((t) => (t.files || []).length > 0);
export function undoableRunId(messages) {
  const runs = (messages || []).filter((m) => m.kind === 'team' && m.run).map((m) => m.run);
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i];
    if (run.status === 'running') return null;
    if (run.undone || !wroteFiles(run)) continue;
    return run.id;
  }
  return null;
}

// ---- Project memory: facts the Manager saves with <orqestra-remember>…</orqestra-remember> ------------
export const MAX_MEMORY = 40;
const REMEMBER = /<orqestra-remember>([\s\S]*?)<\/orqestra-remember>/g;
export function parseRemember(raw) {
  const source = String(raw ?? '');
  const facts = [...source.matchAll(REMEMBER)].map((m) => m[1].replace(/\s+/g, ' ').trim().slice(0, 300)).filter(Boolean);
  return { text: source.replace(REMEMBER, '').replace(/\n{3,}/g, '\n\n').trim(), facts };
}

// Adds facts to a project's memory: no duplicates (ignoring case), the newest kept when it is full.
export function addMemory(memory, facts, now = Date.now()) {
  const list = [...(memory || [])];
  for (const fact of facts) {
    if (list.some((m) => m.text.toLowerCase() === fact.toLowerCase())) continue;
    list.push({ id: `m${now.toString(36)}${list.length}`, text: fact, at: now });
  }
  return list.slice(-MAX_MEMORY);
}

// A project with only its Manager gets a starting team in one click: a Planner, two Builders and a
// reviewer, each on the tool that suits it (autoTeam spreads the Builders over both tools when both are
// connected). Connected to the Manager; the window then arranges them.
export const STARTER_TEAM = [
  { id: 'planner', name: 'The architect', role: 'Planner' },
  { id: 'builder', name: 'Code builder', role: 'Builder' },
  { id: 'builder-2', name: 'Interface builder', role: 'Builder' },
  { id: 'reviewer', name: 'Fresh eyes', role: 'Code Reviewer' },
];

// Whether the person has an agent team in any project (agents besides the Manager, ready or not). Ask anything then
// holds the Manager to its strict role (main/manager-role.ts): a busy or signed-out team is still a team.
export function hasAgentTeam(projects, isGeneral = () => false) {
  return (projects || []).some((p) => !isGeneral(p) && (p?.graph?.nodes || []).some((n) => n.role !== 'Manager'));
}

export function onlyManager(graph) {
  return (graph?.nodes || []).every((n) => n.role === 'Manager');
}

export function starterTeam(graph, statuses) {
  if (!onlyManager(graph) || !teamTools(statuses).length) return { graph, changed: [] };
  const manager = (graph.nodes || []).find((n) => n.role === 'Manager');
  const added = STARTER_TEAM.map((a, i) => ({ ...a, priority: a.id === 'builder-2' ? 2 : 1, x: 100 + i * 280, y: 300, agent: null }));
  const edges = [...(graph.edges || []), ...(manager ? added.map((a) => ({ id: `e-${a.id}`, from: manager.id, to: a.id })) : [])];
  const { graph: next } = autoTeam({ ...graph, nodes: [...graph.nodes, ...added], edges }, statuses);
  // The Manager is left as it was: the chat's own choice (Auto, or a model picked by hand) stays in force.
  const nodes = next.nodes.map((n) => (n.role === 'Manager' ? graph.nodes.find((m) => m.id === n.id) || n : n));
  return { graph: { ...next, nodes }, changed: added.map((a) => a.id) };
}

// The greeting on an empty chat, like Claude's "Good evening, …". The default workspace name is not a name.
export function greeting(name, hour = new Date().getHours()) {
  const part = hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const n = typeof name === 'string' ? name.trim() : '';
  return n && n !== 'My workspace' ? `${part}, ${n.split(/\s+/)[0]}` : part;
}

// ---- The team for a plan -----------------------------------------------------------------------
// The Manager chooses the team for each piece of work ("team" in the plan): the app adds the agents that are
// missing and removes agents it made itself earlier that this work does not need. Agents the user made or
// changed are never removed. Pure, so it is unit-tested.

export const TEAM_ROLES = ['Developer', 'Researcher', 'Reviewer', 'Database', 'Builder', 'Tester', 'Debugger', 'Code Reviewer', 'Security Reviewer'];

// Phase 3 (main/team/assignment.ts): what an agent can do and may do. The standard roles have defaults; an agent may
// declare more capabilities and its own permissions (a custom role). The main process checks them before every task.
export const CAPABILITIES = ['code', 'research', 'review', 'security-review', 'test', 'database', 'debug', 'plan'];
export const CAPABILITY_LABEL = { code: 'Code', research: 'Research', review: 'Code review', 'security-review': 'Security review', test: 'Tests', database: 'Database', debug: 'Debugging', plan: 'Planning' };
export const PERMISSIONS = ['read', 'write', 'report', 'run'];
export const PERMISSION_LABEL = { read: 'Read project files', write: 'Change project files', report: 'Write reports', run: 'Run checks' };
const ROLE_CAPS = { Developer: ['code'], Builder: ['code'], Debugger: ['debug'], Researcher: ['research'], Reviewer: ['review'], 'Code Reviewer': ['review'], 'Security Reviewer': ['security-review'], Tester: ['test'], Database: ['database'], Planner: ['plan'] };
const WRITERS = ['read', 'write', 'report'];
const READERS = ['read', 'report'];
const ROLE_PERMS = { Developer: WRITERS, Builder: WRITERS, Debugger: WRITERS, Database: WRITERS, Tester: WRITERS, Researcher: READERS, Reviewer: READERS, 'Code Reviewer': READERS, 'Security Reviewer': READERS, Planner: READERS };
export const roleCapabilities = (role) => ROLE_CAPS[role] || [];
export const rolePermissions = (role) => ROLE_PERMS[role] || [];
// What a node declares, as the main process reads it (unknown words left out).
export function specialistFields(node) {
  const capabilities = (Array.isArray(node?.capabilities) ? node.capabilities : []).filter((c) => CAPABILITIES.includes(c));
  const permissions = Array.isArray(node?.permissions) ? node.permissions.filter((p) => PERMISSIONS.includes(p)) : null;
  return { ...(capabilities.length ? { capabilities } : {}), ...(permissions ? { permissions } : {}) };
}
const TEAM_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ,.'&-]{0,47}$/u;
// The starter team older versions made for every project: made by the app, so the same as auto.
const STARTER_NAMES = { planner: 'The architect', builder: 'Code builder', 'builder-2': 'Interface builder', reviewer: 'Fresh eyes' };

export function planTeam(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const a of value.slice(0, 12)) {
    const role = typeof a?.role === 'string' ? a.role.trim() : '';
    const name = typeof a?.name === 'string' ? a.name.replace(/\s+/g, ' ').trim().slice(0, 48) : '';
    const why = typeof a?.why === 'string' ? a.why.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    if (!TEAM_ROLES.includes(role) || !TEAM_NAME.test(name)) continue;
    if (out.some((o) => o.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ role, name, ...(why ? { why } : {}) });
  }
  return out.slice(0, 8);
}

export const madeByApp = (n) => n.role !== 'Manager' && !n.profileId && (n.auto === true || STARTER_NAMES[n.id] === n.name);

// Each task's step in the plan: how many tasks come before it through dependsOn. Tasks at the same step can run at once.
function stepOf(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depth = new Map();
  const depthOf = (t, seen = new Set()) => {
    if (depth.has(t.id)) return depth.get(t.id);
    if (seen.has(t.id)) return 0;
    seen.add(t.id);
    const d = Math.max(0, ...(t.dependsOn || []).map((id) => byId.get(id)).filter(Boolean).map((x) => depthOf(x, seen) + 1));
    depth.set(t.id, d);
    return d;
  };
  for (const t of tasks) depthOf(t);
  return depth;
}

// The most tasks of one role that can run at the same time.
// As many as the team runs at the same time (runner DEFAULT_LIMITS.maxParallel).
export const MAX_SIDE_BY_SIDE = 4;

export function parallelWidth(tasks, role) {
  const depth = stepOf(tasks);
  const depthOf = (t) => depth.get(t.id) ?? 0;
  const count = new Map();
  for (const t of tasks) if (t.role === role) { const d = depthOf(t); count.set(d, (count.get(d) ?? 0) + 1); }
  return Math.max(0, ...count.values());
}

export function teamForPlan(graph, plan, statuses, makeId = (i) => `a${Date.now().toString(36)}${i}`) {
  const nodes = graph?.nodes || [];
  const wanted = [...(plan?.team || [])];
  // Every role a task needs is in the team, and someone reviews the work.
  for (const t of plan?.tasks || []) {
    if (!wanted.some((w) => w.role === t.role) && !nodes.some((n) => n.role === t.role && !madeByApp(n))) {
      if (TEAM_ROLES.includes(t.role)) wanted.push({ role: t.role, name: t.role === 'Builder' ? 'Builder' : t.role });
    }
  }
  // Tasks of one role that can run at the same time get one agent each, on different AIs (up to the connected
  // tools, at most MAX_SIDE_BY_SIDE), so the AIs work side by side instead of one AI taking every task of its role.
  const tools = teamTools(statuses).length;
  for (const role of TEAM_ROLES) {
    const want = Math.min(parallelWidth(plan?.tasks || [], role), tools, MAX_SIDE_BY_SIDE);
    const have = wanted.filter((w) => w.role === role).length + nodes.filter((n) => n.role === role && !madeByApp(n) && !wanted.some((w) => w.role === role && String(n.name).toLowerCase() === w.name.toLowerCase())).length;
    const base = wanted.find((w) => w.role === role)?.name || role;
    for (let k = have + 1; k <= want; k += 1) {
      let n = k;
      while (wanted.some((w) => w.name.toLowerCase() === `${base} ${n}`.toLowerCase())) n += 1;
      wanted.push({ role, name: `${base} ${n}` });
    }
  }
  if (!wanted.length) return { graph, plan, added: [], removed: [] };
  // Every task is reviewed (phase 3): a team without a code reviewer gets one.
  if (!wanted.some((w) => w.role === 'Code Reviewer' || w.role === 'Reviewer') && !nodes.some((n) => ['Code Reviewer', 'Reviewer'].includes(n.role) && !madeByApp(n))) {
    wanted.push({ role: 'Code Reviewer', name: 'Reviewer' });
  }
  const used = new Set();
  const rename = new Map();
  const missing = [];
  for (const w of wanted) {
    const same = nodes.find((n) => !used.has(n.id) && n.role === w.role && String(n.name).toLowerCase() === w.name.toLowerCase());
    // The user's own agent with this role does the work under its own name.
    const own = same || nodes.find((n) => !used.has(n.id) && n.role === w.role && !madeByApp(n) && n.role !== 'Manager');
    if (own) {
      used.add(own.id);
      if (own.name !== w.name) rename.set(w.name.toLowerCase(), own.name);
    } else {
      missing.push(w);
    }
  }
  const removed = nodes.filter((n) => madeByApp(n) && !used.has(n.id)).map((n) => n.id);
  const gone = new Set(removed);
  const manager = nodes.find((n) => n.role === 'Manager');
  const kept = nodes.filter((n) => !gone.has(n.id));
  const added = missing.map((w, i) => {
    const priority = 1 + kept.filter((n) => n.role === w.role).length + missing.slice(0, i).filter((m) => m.role === w.role).length;
    return { id: makeId(i), name: w.name, role: w.role, priority, auto: true, agent: null, x: 100 + i * 280, y: 300 };
  });
  const edges = [
    ...(graph?.edges || []).filter((e) => !gone.has(e.from) && !gone.has(e.to)),
    ...(manager ? added.map((a) => ({ id: `e-${a.id}`, from: manager.id, to: a.id })) : []),
  ];
  const { graph: withTools } = autoTeam({ ...graph, nodes: [...kept, ...added], edges }, statuses);
  const renamed = (plan.tasks || []).map((t) => (t.agent && rename.has(t.agent.toLowerCase()) ? { ...t, agent: rename.get(t.agent.toLowerCase()) } : t));
  // A plan that names one agent for several tasks that run at the same time keeps that agent on the first of them;
  // the others are spread over the role's agents, so a second AI takes one instead of waiting.
  const levels = stepOf(renamed);
  const taken = new Set();
  const roleCount = (role) => withTools.nodes.filter((n) => n.role === role).length;
  const tasks = renamed.map((t) => {
    if (!t.agent || roleCount(t.role) < 2) return t;
    const key = `${levels.get(t.id)}|${t.agent.toLowerCase()}`;
    if (!taken.has(key)) { taken.add(key); return t; }
    const rest = { ...t };
    delete rest.agent;
    delete rest.why;
    return rest;
  });
  return { graph: withTools, plan: { ...plan, tasks }, added: added.map((a) => a.id), removed };
}

// How far a product has come in the latest run that works on it, in percent: done tasks count fully, a task
// in review most of the way, one being worked on half. null when no run has worked on it.
const TASK_WEIGHT = { done: 1, unverified: 1, reviewing: 0.8, working: 0.45, waiting_context: 0.45 };
export function productProgress(product, messages) {
  for (const m of [...(messages || [])].reverse()) {
    if (m.kind !== 'team' || !m.run) continue;
    const tasks = (m.run.tasks || []).filter((t) => {
      const files = [...(t.deliverables || []), ...(t.files || []).map((f) => f.path)];
      return (t.product && (product.plannedIds || []).includes(t.product)) || files.some((f) => inProduct(f, product));
    });
    if (!tasks.length) continue;
    if (m.run.status === 'done') return 100;
    const sum = tasks.reduce((n, t) => n + (TASK_WEIGHT[t.status] ?? 0), 0);
    return Math.max(0, Math.min(99, Math.round((sum / tasks.length) * 100)));
  }
  return null;
}

// A request for a written document (a report, an essay, a thesis): the whole team writes it, also when the project
// works directly in a folder, where only one AI would write it.
const DOCUMENT_WORDS = /\b(rapport\w*|report\w*|uppsats\w*|essay\w*|essä\w*|labbrapport\w*|lab report\w*|avhandling\w*|thesis|examensarbete\w*)\b/i;
const WRITE_WORDS = /\b(skriv\w*|write|writing|gör|göra|skapa|create|make|draft|utkast|ta fram|sammanställ\w*)\b/i;
export const wantsDocument = (text) => DOCUMENT_WORDS.test(String(text || '')) && WRITE_WORDS.test(String(text || ''));

// A request that asks for the team or for several AIs ("låt teamet", "flera AI", "alla AI:er", "the whole team"): the
// team plans and works on it, also when the project works directly in a folder, where only one AI would answer.
const TEAM_WORDS = /(^|[^\p{L}])(teamet|hela teamet|med teamet|the team|whole team|your team|ditt team|flera ai|alla ai|several ais|multiple ais|all the ais|all ais|flera agenter|alla agenter|several agents)(?![\p{L}])/iu;
export const wantsTeam = (text) => wantsDocument(text) || TEAM_WORDS.test(String(text || ''));

// A message that asks the user to do something or says that something did not happen, as opposed to one that
// confirms a finished action: shown with an "i" instead of a check mark.
const NOTICE = /^(wait|connect|choose|pick|add|open|sign in|try|stop|could not|couldn't|cannot|can't|no |not |too |nothing|only|first)|nothing was|did not|didn't|not available|failed|error|is busy|is already|no longer|first[.,]/i;
export const isNotice = (text) => NOTICE.test(String(text || '').trim());

// The agents of a run that are working right now (writing, waiting for context or in review), and on how many AIs:
// the run card says when several AIs work at the same time.
const ACTIVE_NOW = new Set(['working', 'waiting_context', 'reviewing']);
export function workingNow(run, toolOf = () => null) {
  const agents = [...new Set((run?.tasks || []).filter((t) => ACTIVE_NOW.has(t.status) && t.agentId).map((t) => t.agentId))];
  return { agents: agents.length, tools: new Set(agents.map((a) => toolOf(a) || a)).size };
}

// What changed in the team for a piece of work, for the chat: who joined and why, and who left. null when nothing did.
export function teamChangeText(before, after, plan) {
  const old = new Map((before?.nodes || []).map((n) => [n.id, n]));
  const now = new Set((after?.nodes || []).map((n) => n.id));
  const why = (name) => (plan?.team || []).find((m) => m.name.toLowerCase() === String(name).toLowerCase())?.why;
  const joined = (after?.nodes || []).filter((n) => !old.has(n.id) && n.role !== 'Manager');
  const left = [...old.values()].filter((n) => !now.has(n.id) && n.role !== 'Manager');
  if (!joined.length && !left.length) return null;
  const tool = (n) => TOOL_NAMES[n.agent?.tool] || null;
  const lines = ['The team for this work:'];
  for (const n of joined) lines.push(`+ ${n.name} (${n.role}${tool(n) ? `, ${tool(n)}` : ''})${why(n.name) ? `: ${why(n.name)}` : ''}`);
  for (const n of left) lines.push(`− ${n.name} (${n.role}): not needed for this work`);
  return lines.join('\n');
}

// What each agent in the tree is doing right now, for its node: the task, whether it writes or reviews, and the latest
// line it wrote ("Writing index.html" while it writes a file). Only agents with work going on are listed.
const BUSY_NOW = new Set(['working', 'waiting_context', 'reviewing']);
function latestLine(text) {
  const t = String(text || '');
  const open = [...t.matchAll(/<orqestra-file path="([^"]{1,200})">/g)].at(-1);
  if (open && t.lastIndexOf('</orqestra-file>') < open.index) return `Writing ${open[1]}`;
  const plain = t.replace(/<orqestra-file[\s\S]*?<\/orqestra-file>/g, '').replace(/<\/?orqestra-[^>]*>/g, '');
  const line = plain.split('\n').map((l) => l.replace(/^[#>*\-\s`]+|[*`_]+/g, '').trim()).filter(Boolean).at(-1) || '';
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
}
export function nodeActivity(run) {
  const out = {};
  if (!run || run.status !== 'running') return out;
  for (const t of run.tasks || []) {
    if (!BUSY_NOW.has(t.status) || !t.agentId) continue;
    // The author of a task in review waits for its reviewers (the task names its reviewer then, so the author is
    // whoever wrote the latest version); the reviewers' own outputs say they review.
    const author = t.status === 'reviewing' ? (run.outputs || []).filter((o) => o.taskId === t.id && o.kind === 'work').sort((a, b) => (b.attempt - a.attempt) || ((b.at || 0) - (a.at || 0)))[0]?.agentId || t.agentId : t.agentId;
    out[author] = { task: t.title, kind: t.status === 'reviewing' ? 'in-review' : 'work', line: '' };
  }
  for (const o of run.outputs || []) {
    if (o.done) continue;
    const task = (run.tasks || []).find((t) => t.id === o.taskId);
    if (!task || !BUSY_NOW.has(task.status)) continue;
    const prev = out[o.agentId];
    if (prev?.at && prev.at > o.at) continue;
    out[o.agentId] = { task: task.title, kind: o.kind, line: latestLine(o.text), at: o.at };
  }
  return out;
}

// ---- The Lead (main/lead.ts) -------------------------------------------------------------------------------------
// Orqestra keeps the project's Lead as part of the project's state: the model that leads now, and a short log of who
// led when and why (chosen, handed over). Taken from the route of a reply in a team project once the reply has
// completed (a Lead that did not answer has not led); a kept Lead only updates its level and the kind of work.
export const MAX_LEAD_LOG = 40;
export function withLead(project, event, at) {
  const info = event && event.type === 'route' ? event.route?.lead : null;
  if (!info || !info.lead || typeof info.lead.model !== 'string' || typeof info.lead.provider !== 'string') return project;
  const lead = { provider: info.lead.provider, model: info.lead.model, effort: info.lead.effort ?? null, taskType: info.lead.taskType || 'other', since: Number.isFinite(info.lead.since) ? info.lead.since : at };
  if (info.change === 'kept') return { ...project, lead };
  const entry = { at, change: info.change, provider: lead.provider, model: lead.model, from: info.from ? { provider: info.from.provider, model: info.from.model } : null, why: String(info.why || '').slice(0, 300), taskType: lead.taskType };
  return { ...project, lead, leadLog: [...(Array.isArray(project.leadLog) ? project.leadLog : []), entry].slice(-MAX_LEAD_LOG) };
}

// Keep successful runs quiet in the chat, but surface problems even when their details are folded.
export function runNeedsAttention(run) {
  return run.status === 'failed' || run.status === 'stopped' || (run.status !== 'running' && (
    (run.tasks || []).some(t => ['failed', 'blocked', 'unverified', 'stopped', 'waiting_context'].includes(t.status)) ||
    ['failed', 'blocked'].includes(run.integration?.state) || Boolean(run.capacity?.length)
  ));
}

// Explicit-intent preflight, not a grant. The renderer must ask before sending direct flags.
// Unicode tokenisation keeps Swedish action words intact.
export function requestedAccess(text) {
  const value=String(text||'').trim().toLowerCase();
  const tokens=value.match(/[\p{L}\p{N}]+/gu)||[];
  const has=(words)=>words.some(w=>tokens.includes(w));
  const action=has(['open','read','use','visit','browse','download','check','fetch','run','execute','install','push','commit','edit','modify','change','update','write','fix','work','test','build','öppna','läs','använd','besök','hämta','ladda','kolla','kontrollera','kör','installera','pusha','committa','ändra','uppdatera','skriv','fixa','jobba','arbeta','testa','bygg']);
  if(!action || /^(how|what|why|when|can you explain|hur|vad|varför|när|förklara)\b/u.test(value)) return null;
  const browser=has(['chrome','browser','webbläsare','canvas']);
  const commands=(has(['run','execute','install','push','commit','kör','installera','pusha','committa'])&&has(['command','commands','kommando','kommandon','test','tests','tester','npm','pnpm','yarn','git','build','bygge','terminal','script','scripts','main','repo']))||/\b(npm|pnpm|yarn|git)\s+(?:run|test|install|ci|push|commit|pull|build)\b/u.test(value);
  const direct=has(['repo','repository','repot','kodbasen'])||['work directly','edit directly','direct access','directly in','jobba direkt','arbeta direkt','ändra direkt','direkt i','local folder','lokal mapp','local files','lokala filer','working tree'].some(p=>value.includes(p));
  return browser||commands||direct?{browser,commands}:null;
}

// What a failed reply says, in plain words. A lost connection (net::ERR_…, "could not be reached", offline) gets a calm
// title and what to do; the technical code is kept as a small detail. Anything else shows its own message.
const OFFLINE = /net::ERR_|could not be reached|ENOTFOUND|ECONNRE|ETIMEDOUT|EAI_AGAIN|fetch failed|network|offline/i;
export function failureView(m) {
  const raw = String(m?.error || '').trim();
  if (m?.reason === 'unreachable' || OFFLINE.test(raw)) {
    const code = /net::ERR_[A-Z_]+|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN/.exec(raw)?.[0] ?? null;
    return { kind: 'offline', title: 'No connection', text: 'The AI could not be reached. Check your internet connection, then try again.', detail: code };
  }
  return { kind: 'error', title: 'The reply did not finish', text: raw || 'Something went wrong. Try again.', detail: null };
}
