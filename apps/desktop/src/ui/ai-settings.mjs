// AI & Billing: which of the person's AIs the team may use, how Orqestra chooses a model, and what was used.
// Kept in this window's storage (per app: Orqestra Dev and Orqestra each have their own). Every read and write is
// guarded: without storage the defaults apply.

export const AI_SETTINGS_KEY = 'orqestra-ai-settings';
export const ROUTING_MODES = [
  { id: 'economy', name: 'Economy', text: 'Light tasks on the cheapest model that can do them. A stronger model only when a task needs it.' },
  { id: 'balanced', name: 'Balanced', text: 'A light model for simple tasks, a strong one for planning, hard code and the final review.' },
  { id: 'performance', name: 'Performance', text: 'The strongest model for every task that writes or decides. Uses your limits faster.' },
];
export const DEFAULT_AI_SETTINGS = { off: [], offModels: [], mode: 'balanced', teamSize: 'auto' };
// Step 4: how many builders a run uses. Auto: one builder for a small or tightly connected job, a team for 3+ largely
// independent parts (the app decides from the plan and says why on the run card).
export const TEAM_SIZES = [
  { id: 'auto', name: 'Auto', text: 'One builder for a small or connected job, a team for three or more independent parts.' },
  { id: 'solo', name: 'Always one builder', text: 'One builder checks its own work; one review of the whole job at the end.' },
  { id: 'team', name: 'Always a team', text: 'Builders work side by side; each part is reviewed.' },
];
// Commercial plans use automatic routing; no pricing, credit allowance or capacity is activated here.
export const CUSTOMER_PLAN_PREVIEW = [
  { id: 'free', name: 'Free', subtitle: 'Discover Orqestra', features: ['Automatic AI routing', 'Basic AI allowance', 'Shared projects', 'Limited agent capacity'] },
  { id: 'plus', name: 'Plus', subtitle: 'For everyday work', features: ['Everything in Free', 'More AI credits', 'Larger agent teams', 'Higher usage limits'] },
  { id: 'pro', name: 'Pro', subtitle: 'For ambitious projects', features: ['Everything in Plus', 'Much more AI usage', 'Larger autonomous projects', 'Higher parallel capacity'] },
];
const TOOLS = ['claude', 'codex', 'gemini', 'copilot', 'kimi'];
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

export function cleanAISettings(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const off = Array.isArray(v.off) ? [...new Set(v.off.filter((t) => TOOLS.includes(t)))] : [];
  const mode = v.mode === 'automatic' || ROUTING_MODES.some((m) => m.id === v.mode) ? v.mode : DEFAULT_AI_SETTINGS.mode;
  // Models switched off under Settings → AI (by id, so one the server lists again later stays off).
  const offModels = Array.isArray(v.offModels) ? [...new Set(v.offModels.filter((m) => typeof m === 'string' && MODEL_ID.test(m)))].slice(0, 200) : [];
  const teamSize = TEAM_SIZES.some((s) => s.id === v.teamSize) ? v.teamSize : 'auto';
  return { off, offModels, mode, teamSize };
}

export function readAISettings(storage) {
  try { return cleanAISettings(JSON.parse(storage?.getItem(AI_SETTINGS_KEY) || 'null')); } catch { return { ...DEFAULT_AI_SETTINGS }; }
}

export function saveAISettings(storage, settings) {
  try { storage?.setItem(AI_SETTINGS_KEY, JSON.stringify(cleanAISettings(settings))); return true; } catch { return false; }
}

export const toggleAI = (settings, tool, on) => cleanAISettings({ ...settings, off: on ? settings.off.filter((t) => t !== tool) : [...settings.off, tool] });

export const toggleModel = (settings, model, on) => cleanAISettings({ ...settings, offModels: on ? (settings.offModels || []).filter((m) => m !== model) : [...(settings.offModels || []), model] });

// The AI statuses a team run may use, and the tree shows: tools switched off here are left out (they stay usable in the
// chat), and so are models switched off under Settings → AI. A tool whose every model is off is left out too.
export const forTeam = (statuses, settings) => (Array.isArray(statuses) ? statuses : []).filter((s) => !settings.off.includes(s?.provider)).flatMap((s) => {
  const offModels = settings.offModels || [];
  if (!offModels.length || !Array.isArray(s?.models) || !s.models.length) return [s];
  const models = s.models.filter((m) => !offModels.includes(m?.id));
  return models.length ? [{ ...s, models }] : [];
});

// Settings → AI: every model the person can use, grouped by company, with whether it is switched on. Orqestra AI's
// list comes from its server with the models switched off still in it (`listed`); other tools list their own.
export function modelChoices(statuses, listed, settings, familyOf) {
  const offModels = settings?.offModels || [];
  const rows = [];
  const seen = new Set();
  const push = (id, provider, source) => {
    if (typeof id !== 'string' || !MODEL_ID.test(id) || id === 'auto' || id === 'default' || seen.has(id)) return;
    seen.add(id);
    rows.push({ id, provider, source, family: familyOf(id, provider) || 'open', on: !offModels.includes(id) });
  };
  for (const m of Array.isArray(listed) ? listed : []) push(m?.id, 'orqestra-ai', 'Orqestra AI');
  for (const s of Array.isArray(statuses) ? statuses : []) {
    if (!s?.signedIn || settings?.off?.includes(s.provider)) continue;
    for (const m of s.models || []) push(m?.id, s.provider, s.name || s.provider);
  }
  return rows;
}

// What was used in a month, from the app's own records: every team request (its usage ledger) and every chat
// answer. Tokens only where the AI reported them; nothing is estimated. `at` is the month (any date in it).
export function usageSummary(projects, at = Date.now()) {
  const d = new Date(at);
  const from = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const to = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  const inMonth = (t) => typeof t === 'number' && t >= from && t < to;
  const byTool = new Map();
  const byProject = [];
  let calls = 0, inputTokens = 0, outputTokens = 0, unreported = 0, teamCalls = 0, chatCalls = 0, chargedMicros = 0, charged = 0;
  const add = (tool, entry, kind) => {
    const key = String(tool || 'unknown');
    const row = byTool.get(key) || { tool: key, calls: 0, inputTokens: 0, outputTokens: 0 };
    row.calls += 1;
    calls += 1;
    if (kind === 'team') teamCalls += 1; else chatCalls += 1;
    if (typeof entry?.inputTokens === 'number' && typeof entry?.outputTokens === 'number') {
      row.inputTokens += entry.inputTokens; row.outputTokens += entry.outputTokens;
      inputTokens += entry.inputTokens; outputTokens += entry.outputTokens;
    } else unreported += 1;
    // What Orqestra AI charged for it, as its server reported it on the answer (never estimated here). A team run's
    // usage entry keeps it as costMicros (main/team/usage-ledger.ts), a chat answer's usage as chargedMicros.
    const micros = kind === 'team' ? entry?.costMicros : entry?.chargedMicros;
    if (typeof micros === 'number' && Number.isFinite(micros) && micros >= 0) { chargedMicros += micros; charged += 1; }
    byTool.set(key, row);
  };
  for (const p of projects || []) {
    const before = calls;
    const lists = [p.messages || [], ...(p.chats || []).filter((c) => c.id !== p.chatId).map((c) => c.messages || [])];
    for (const messages of lists) {
      for (const m of messages) {
        if (m?.kind === 'team' && m.run && inMonth(m.run.startedAt)) for (const e of m.run.usageEntries || []) add(e.tool, e, 'team');
        else if (m?.kind === 'assistant' && m.status === 'done' && inMonth(m.startedAt) && m.provider && m.provider !== 'auto') add(m.provider, m.usage, 'chat');
      }
    }
    if (calls > before) byProject.push({ id: p.id, name: p.name, calls: calls - before });
  }
  const tools = [...byTool.values()].sort((a, b) => b.calls - a.calls).map((r) => ({ ...r, share: calls ? r.calls / calls : 0 }));
  return { from, calls, teamCalls, chatCalls, inputTokens, outputTokens, unreported, chargedMicros, charged, tools, projects: byProject.sort((a, b) => b.calls - a.calls) };
}

// Money from Orqestra AI is counted in micro-dollars (0.000001 USD). Shown in dollars, never rounded down to nothing.
export function dollars(micros) {
  const m = Number(micros) || 0;
  if (m > 0 && m < 10_000) return 'under $0.01';
  return `$${(m / 1_000_000).toFixed(2)}`;
}

const PLAN_NAMES = { free: 'Free', plus: 'Plus', pro: 'Pro', team: 'Team' };

const AI_STATES = {
  off: { pill: 'Not on yet', tone: 'is-off', text: 'Built-in AI without your own account: Orqestra sends the work through its own server and counts it against your plan\'s credits. It is part of the customer app Orqestra.' },
  no_backend: { pill: 'Not available', tone: 'is-off', text: 'This build has no Orqestra server set up, so Orqestra AI cannot be used. Your own API keys still work.' },
  signed_out: { pill: 'Sign in', tone: 'is-warn', text: 'Sign in to your Orqestra account to use Orqestra AI.' },
  not_enabled: { pill: 'Not on yet', tone: 'is-off', text: 'Orqestra AI switches on when Orqestra\'s server and its AI company accounts are in place. Nothing is billed before that. Until then, add your own API key.' },
  unreachable: { pill: 'Offline', tone: 'is-warn', text: 'Orqestra AI could not be reached. Check your internet connection and press Check again.' },
  checking: { pill: 'Checking…', tone: 'is-off', text: 'Checking Orqestra AI…' },
  ready: { pill: 'On', tone: 'is-ready', text: 'Built-in AI, paid from your credits. The Manager and the team can use it.' },
};

// The Orqestra AI card in AI & Billing, from main's answer (orqestra-ai:billing). Only real numbers: when the credits
// cannot be read, it says so and shows none.
export function orqestraAIView(answer) {
  const state = AI_STATES[answer?.state] ? answer.state : 'off';
  const base = AI_STATES[state];
  const b = answer?.billing || null;
  const models = Array.isArray(answer?.models) ? answer.models : [];
  if (state !== 'ready') return { ...base, state, models: [], credits: null };
  if (!b) return { ...base, state, models, credits: null, note: 'Your credits could not be read right now. Press Check again.' };
  const credits = {
    plan: PLAN_NAMES[b.plan] || b.plan,
    left: dollars(b.balanceMicros),
    of: dollars(b.planMicros),
    used: dollars(b.spentMicros),
    periodStart: typeof b.periodStart === 'string' ? b.periodStart : null,
    share: b.planMicros > 0 ? Math.max(0, Math.min(1, b.balanceMicros / b.planMicros)) : 0,
    budget: b.budgetMicros === null || b.budgetMicros === undefined ? null : dollars(b.budgetMicros),
    test: b.paymentsMode !== 'live',
    models: (b.models || []).map((m) => ({ provider: m.provider || '', model: m.model, requests: m.requests, inputTokens: m.inputTokens || 0, outputTokens: m.outputTokens || 0, charged: dollars(m.chargedMicros) })),
  };
  return { ...base, state, models, credits };
}

// A budget typed in dollars ("5", "2.50", "$10") as micro-dollars. Empty: no budget (null). Anything else: an error.
export function budgetMicros(text) {
  const t = String(text ?? '').trim().replace(/^\$/, '').replace(',', '.');
  if (!t) return { ok: true, micros: null };
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) return { ok: false, message: 'Enter an amount in dollars, like 5 or 2.50.' };
  return { ok: true, micros: Math.round(Number(t) * 1_000_000) };
}

// The amount as it is typed back into the field.
export function budgetText(micros) {
  return micros === null || micros === undefined ? '' : String(Math.round(micros / 10_000) / 100);
}

// A shared project's Orqestra AI this month, from main's answer (orqestra-ai:project-usage). Only real numbers.
export function projectBudgetView(usage) {
  if (!usage) return null;
  const budget = usage.budgetMicros;
  return {
    budget: budget === null || budget === undefined ? null : dollars(budget),
    spent: dollars(usage.spentMicros),
    share: budget ? Math.max(0, Math.min(1, usage.spentMicros / budget)) : 0,
    members: (usage.members || []).map((m) => ({ who: m.email, requests: m.requests, charged: dollars(m.chargedMicros) })),
    agents: (usage.agents || []).map((a) => ({ agent: a.agent, requests: a.requests, tokens: (a.inputTokens || 0) + (a.outputTokens || 0), charged: dollars(a.chargedMicros) })),
  };
}
