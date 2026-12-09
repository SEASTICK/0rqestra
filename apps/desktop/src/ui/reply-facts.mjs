// Who made a reply, from its real calls: the label under it ("GPT-6.2 Sol · Medium", or "Orqestra AI · 3 models ·
// 4 agents") and the details behind it. One builder for chat replies (route, calls) and team runs (planning and the
// runner's usage entries), so both look the same. Nothing is estimated: a value no tool reported is "Not reported",
// and a subscription tool's cost is part of the person's plan.

const SUBSCRIPTION_TOOLS = new Set(['claude', 'codex', 'gemini', 'copilot', 'kimi']);
const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Antigravity CLI', copilot: 'Copilot CLI', kimi: 'Kimi Code CLI', conn_orqestraai: 'Orqestra AI' };
const COMPLEXITY_WORDS = ['Trivial', 'Simple', 'Moderate', 'Hard', 'Very hard'];

// "gpt-6.2-sol" → "GPT-6.2 Sol", "claude-sonnet-5-5" → "Claude Sonnet 5.5". A model id without a known form is shown
// as it is.
// Orqestra AI's models whose id does not spell their name (the same names as main/model-profiles.ts).
export const MODEL_NAMES = {
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
  'gemini-3.1-pro-preview': 'Gemini 3.1 Pro (Preview)',
  'deepseek-flash': 'DeepSeek V4.1 Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'groq-gpt-oss-20b': 'GPT-OSS 20B (Groq)',
  'groq-gpt-oss-120b': 'GPT-OSS 120B (Groq)',
  'openrouter-free': 'OpenRouter Free',
  'kimi-k3.1-pro': 'Kimi K3.1 Pro',
  'command-a-plus-05-2026': 'Cohere Command A+ (Trial)',
  'cloudflare-gemma-4-26b': 'Gemma 4 26B (Cloudflare)',
  'cloudflare-glm-4.7-flash': 'GLM 4.7 Flash (Cloudflare)',
  'cloudflare-nemotron-3-120b': 'Nemotron 3 Super 120B (Cloudflare)',
  'cloudflare-llama-3.3-70b': 'Llama 3.3 70B (Cloudflare)',
  'cloudflare-mistral-small-3.1': 'Mistral Small 3.1 (Cloudflare)',
};

export function modelLabel(id) {
  const raw = String(id || '').trim();
  if (!raw || raw === 'default' || raw === 'auto') return null;
  if (Object.hasOwn(MODEL_NAMES, raw)) return MODEL_NAMES[raw];
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(raw)) return raw;
  const parts = raw.split('-');
  const words = [];
  let digits = [];
  const flush = () => { if (digits.length) { words.push(digits.join('.')); digits = []; } };
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (/^\d+(\.\d+)?$/.test(p)) { digits.push(p); continue; }
    flush();
    if (/^gpt$/i.test(p) && /^\d/.test(parts[i + 1] || '')) {
      // GPT keeps its version on the name: "GPT-6.2".
      const version = [];
      while (/^\d+(\.\d+)?$/.test(parts[i + 1] || '')) version.push(parts[++i]);
      words.push(`GPT-${version.join('.')}`);
      continue;
    }
    words.push(/^(gpt|ai|api)$/i.test(p) ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1));
  }
  flush();
  return words.join(' ');
}

// The company whose model it is, for its logo: from the model's name, else from the tool that ran it.
export function vendorOf(model, provider) {
  const m = String(model || '').toLowerCase();
  if (/^claude|anthropic/.test(m)) return 'anthropic';
  // Open models that Orqestra AI runs on Cloudflare, Groq or OpenRouter: by their maker where it has a family.
  if (/^groq-gpt-oss/.test(m)) return 'openai';
  if (/^cloudflare-gemma/.test(m)) return 'google';
  if (/^cloudflare-llama/.test(m)) return 'meta';
  if (/^cloudflare-mistral/.test(m)) return 'mistral';
  if (/^(cloudflare-|openrouter-|groq-)/.test(m)) return 'open';
  if (/^(gpt|o\d|codex|chatgpt)/.test(m)) return 'openai';
  if (/^gemini|^gemma/.test(m)) return 'google';
  if (/^(kimi|moonshot)/.test(m)) return 'moonshot';
  if (/^(cohere|command|aya)/.test(m)) return 'cohere';
  if (/^deepseek/.test(m)) return 'deepseek';
  if (/^(mistral|codestral|magistral|devstral)/.test(m)) return 'mistral';
  if (/^grok/.test(m)) return 'xai';
  if (/^qwen/.test(m)) return 'alibaba';
  if (/^llama/.test(m)) return 'meta';
  const tool = String(provider || '');
  return { claude: 'anthropic', codex: 'openai', gemini: 'google', copilot: 'github', kimi: 'moonshot' }[tool] || null;
}

// "medium" → "Medium", "xhigh" → "X-high", "none" → "Reasoning off".
export function effortLabel(effort) {
  const e = String(effort || '').trim().toLowerCase();
  if (!e) return null;
  if (e === 'none') return 'Reasoning off';
  if (e === 'xhigh') return 'X-high';
  return e.charAt(0).toUpperCase() + e.slice(1);
}

export function usd(micros) {
  const value = micros / 1_000_000;
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.01) return `$${value.toFixed(4)}`;
  return `$${Number(value.toPrecision(2))}`;
}
const num = (v) => (Number.isFinite(v) ? v : null);
const n = (v) => Number(v || 0).toLocaleString('en-US');
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

// The level a call ran at: its effort, "Default level" when the model has levels and none was sent (the provider
// chose), nothing when it has none or it is not known.
const levelText = (c) => effortLabel(c.effort) || (c.levels === true ? 'Default level' : null);

// One call, as the details show it.
function callRow(c) {
  const name = modelLabel(c.model) || TOOL_NAMES[c.provider] || c.provider || 'Unknown model';
  const tokens = c.inputTokens != null || c.outputTokens != null ? `${n((c.inputTokens || 0) + (c.outputTokens || 0))} tokens (${n(c.inputTokens)} in, ${n(c.outputTokens)} out${c.cachedInputTokens ? `, ${n(c.cachedInputTokens)} cached` : ''})` : 'Tokens not reported';
  const cost = num(c.costMicros) != null ? usd(c.costMicros) : SUBSCRIPTION_TOOLS.has(c.provider) ? 'Included in your plan' : 'Cost not reported';
  return {
    name, vendor: vendorOf(c.model, c.provider), effort: levelText(c), task: c.task || null,
    facts: [tokens, cost, num(c.elapsedMs) != null ? secs(c.elapsedMs) : null].filter(Boolean),
  };
}

// The totals of a list of calls: tokens and cost only from what was reported, and whether something is missing.
function totals(calls) {
  let tokens = 0; let cost = 0; let costKnown = 0; let tokensKnown = 0; let subscription = 0;
  for (const c of calls) {
    if (c.inputTokens != null || c.outputTokens != null) { tokens += (c.inputTokens || 0) + (c.outputTokens || 0); tokensKnown += 1; }
    if (num(c.costMicros) != null) { cost += c.costMicros; costKnown += 1; } else if (SUBSCRIPTION_TOOLS.has(c.provider)) subscription += 1;
  }
  const rows = [];
  if (tokensKnown) rows.push({ label: 'Tokens', value: `${n(tokens)}${tokensKnown < calls.length ? ' (some calls did not report tokens)' : ''}` });
  if (costKnown) rows.push({ label: 'Cost', value: `${usd(cost)}${costKnown + subscription < calls.length ? ' (some calls did not report cost)' : subscription ? ' plus use of your plan' : ''}` });
  else if (subscription === calls.length && calls.length) rows.push({ label: 'Cost', value: 'Included in your plan' });
  else if (calls.length) rows.push({ label: 'Cost', value: 'Not reported' });
  return rows;
}

const modelKey = (c) => `${c.provider}|${c.model || ''}`;

// The label under a reply or run: one model → "GPT-6.2 Sol · Medium" with its company's logo; more than one model or
// agent → "Orqestra AI · 3 models · 4 agents". `writers` are the calls that made the content (the quick check that
// rated the task is shown in the details, not counted here).
function labelFor(writers, agents, fallback) {
  const models = [...new Map(writers.map((c) => [modelKey(c), c])).values()];
  if (models.length === 1 && agents <= 1) {
    const c = models[0];
    const name = modelLabel(c.model) || TOOL_NAMES[c.provider] || fallback || null;
    return name ? { text: [name, levelText(c)].filter(Boolean).join(' · '), vendor: vendorOf(c.model, c.provider), multi: false } : null;
  }
  if (!models.length) return fallback ? { text: fallback, vendor: null, multi: false } : null;
  return { text: ['Orqestra AI', `${models.length} model${models.length === 1 ? '' : 's'}`, agents > 1 ? `${agents} agents` : null].filter(Boolean).join(' · '), vendor: null, multi: true };
}

// A chat reply: the route (how the model was chosen, with the quick check) and the calls the reply made.
export function chatFacts(m) {
  if (!m || m.kind !== 'assistant') return null;
  const route = m.route && typeof m.route === 'object' ? m.route : null;
  let calls = Array.isArray(m.calls) ? m.calls.filter((c) => c && typeof c === 'object') : [];
  // A reply from before calls were reported (or from a tool that works directly): what the message itself says.
  if (!calls.length && m.status === 'done') {
    const model = route?.model || (m.model && m.model !== 'auto' && m.model !== 'default' ? m.model : null);
    const u = m.usage || {};
    calls = [{ purpose: 'answer', provider: m.provider, model, effort: route?.effort ?? m.effort ?? null, inputTokens: u.inputTokens ?? null, outputTokens: u.outputTokens ?? null, cachedInputTokens: u.cachedInputTokens ?? null, costMicros: num(u.chargedMicros) != null && route?.check?.costMicros ? u.chargedMicros - route.check.costMicros : u.chargedMicros ?? null, elapsedMs: m.elapsedMs ?? null, outcome: 'completed' }];
  }
  const written = calls.filter((c) => c.outcome === 'completed');
  const check = route?.check && (Number.isFinite(Number(route.check.level)) || route.check.model) ? route.check : null;
  const sections = [];
  if (check) {
    const checkCall = { provider: 'conn_orqestraai', model: check.model, effort: check.effort, inputTokens: check.inputTokens ?? null, outputTokens: check.outputTokens ?? null, costMicros: check.costMicros ?? null, elapsedMs: check.elapsedMs ?? null };
    const level = Number(check.level);
    sections.push({ title: 'Assessed the complexity', calls: [{ ...callRow(checkCall), task: Number.isFinite(level) ? `Rated the task ${Math.round(level)}/5${check.why ? `: ${check.why}` : ''}` : 'Gave no usable rating' }] });
  }
  const what = { answer: 'Wrote the answer', detail: 'Answered again with the task details', plan: 'Wrote the plan' };
  if (written.length) sections.push({ title: 'Wrote the answer', calls: written.map((c) => ({ ...callRow(c), task: written.length > 1 || c.purpose !== 'answer' ? what[c.purpose] || null : null })) });
  const changes = calls.filter((c) => c.outcome === 'limit' || c.outcome === 'failed').map((c) => {
    const name = modelLabel(c.model) || TOOL_NAMES[c.provider] || c.provider;
    return c.outcome === 'limit' ? `${name} reached its usage limit; another AI took over.` : `${name} failed; the reply did not finish there.`;
  });
  const about = [];
  if (route) {
    const level = Number(route.complexity);
    if (route.chosenBy === 'you') about.push({ label: 'Model choice', value: 'You chose this model.' });
    else {
      if (Number.isFinite(level) && level >= 1 && level <= 5) about.push({ label: 'Estimated complexity', value: `${Math.round(level)}/5 · ${COMPLEXITY_WORDS[Math.round(level) - 1]}` });
      // In a team project Orqestra chose the Lead: why it leads (chosen, kept or taken over) says more than the router's
      // reason for one reply.
      // When a cheaper model answered a simple step, both are shown: who answered and why, and that the Lead stays.
      if (route.lead && route.lead.why) {
        if (route.lead.answeredBy === 'other' && route.why) about.push({ label: 'Why this model', value: String(route.why) });
        about.push({ label: route.lead.change === 'handover' ? 'Lead handover' : 'Lead', value: String(route.lead.why) });
      } else if (route.why) about.push({ label: 'Why this model', value: String(route.why) });
    }
    // What the router asked for besides text (a graph, a chart, a figure): the model adds it only when it helps.
    if (route.presentation) about.push({ label: 'Presentation', value: String(route.presentation) });
  }
  const all = [...(check ? [{ provider: 'conn_orqestraai', inputTokens: check.inputTokens ?? null, outputTokens: check.outputTokens ?? null, costMicros: check.costMicros ?? null }] : []), ...calls.filter((c) => c.outcome !== 'cancelled' || c.inputTokens != null)];
  const total = [...totals(all), ...(Number.isFinite(m.elapsedMs) ? [{ label: 'Response time', value: secs(m.elapsedMs) }] : [])];
  const label = labelFor(written.length ? written : calls.slice(-1), 1, m.providerName || null);
  return { label, about, sections, changes, review: null, total };
}

// A team run: the planning call and every call the runner made (its usage entries), by what each model did.
export function runFacts(run) {
  if (!run) return null;
  const entries = (run.usageEntries || []).filter((e) => e && typeof e === 'object');
  const plan = run.planning || null;
  const toCall = (e) => ({ provider: e.tool, model: e.model, effort: e.effort ?? null, inputTokens: e.inputTokens ?? null, outputTokens: e.outputTokens ?? null, cachedInputTokens: e.cachedInputTokens ?? null, costMicros: e.costMicros ?? null, elapsedMs: e.timing?.durationMs ?? null });
  const taskTitle = (id) => (run.tasks || []).find((t) => t.id === id)?.title || id;
  // Calls by model: the agents that ran on it and what they did, summed.
  const group = (list, what) => {
    const by = new Map();
    for (const e of list) {
      const key = modelKey({ provider: e.tool, model: e.model });
      const g = by.get(key) || { ...toCall(e), inputTokens: null, outputTokens: null, cachedInputTokens: null, costMicros: null, elapsedMs: null, agents: new Set(), tasks: new Set(), efforts: new Set(), calls: 0 };
      const c = toCall(e);
      for (const k of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'costMicros', 'elapsedMs']) if (c[k] != null) g[k] = (g[k] || 0) + c[k];
      g.agents.add(e.agentName); g.tasks.add(taskTitle(e.taskId)); if (e.effort) g.efforts.add(e.effort); g.calls += 1;
      by.set(key, g);
    }
    return [...by.values()].map((g) => ({ ...callRow({ ...g, effort: g.efforts.size === 1 ? [...g.efforts][0] : null }), effort: g.efforts.size > 1 ? [...g.efforts].map(effortLabel).join(', ') : effortLabel([...g.efforts][0]), task: `${what} ${[...g.tasks].slice(0, 3).join(', ')}${g.tasks.size > 3 ? ` and ${g.tasks.size - 3} more` : ''} · ${[...g.agents].join(', ')} · ${g.calls} call${g.calls === 1 ? '' : 's'}` }));
  };
  const workers = entries.filter((e) => e.kind !== 'review' && e.outcome === 'completed');
  const reviews = entries.filter((e) => e.kind === 'review' && e.outcome === 'completed');
  const sections = [];
  if (plan) {
    const planCall = { provider: plan.tool, model: plan.model, effort: plan.effort, inputTokens: plan.usage?.inputTokens ?? null, outputTokens: plan.usage?.outputTokens ?? null, cachedInputTokens: plan.usage?.cachedInputTokens ?? null, costMicros: plan.usage?.chargedMicros ?? null, elapsedMs: plan.elapsedMs ?? null };
    sections.push({ title: 'Planned the work', calls: [{ ...callRow(planCall), name: modelLabel(plan.model) || TOOL_NAMES[plan.tool] || plan.name, task: `${plan.by === 'Planner' ? 'Planner' : 'Manager'} · ${plan.name}` }] });
  }
  if (workers.length) sections.push({ title: 'Did the work', calls: group(workers, 'Worked on') });
  if (reviews.length) sections.push({ title: 'Reviewed the result', calls: group(reviews, 'Reviewed') });
  // Model changes: a task's later attempt on another model or agent than the attempt before.
  const changes = [];
  const byTask = new Map();
  for (const e of entries.filter((x) => x.kind === 'worker').sort((a, b) => a.attempt - b.attempt || a.seq - b.seq)) {
    const prev = byTask.get(e.taskId);
    if (prev && e.attempt > prev.attempt && (prev.model !== e.model || prev.agentId !== e.agentId)) {
      const from = modelLabel(prev.model) || TOOL_NAMES[prev.tool] || prev.tool;
      const to = modelLabel(e.model) || TOOL_NAMES[e.tool] || e.tool;
      changes.push(`${taskTitle(e.taskId)}: attempt ${e.attempt} moved from ${prev.agentName} (${from}) to ${e.agentName} (${to}).`);
    }
    byTask.set(e.taskId, e);
  }
  for (const e of entries.filter((x) => x.outcome === 'failed')) changes.push(`${e.agentName} (${modelLabel(e.model) || TOOL_NAMES[e.tool] || e.tool}) failed on ${taskTitle(e.taskId)}.`);
  // An independent review: a reviewer on another model than the one that wrote the work it reviewed.
  let review = null;
  if (reviews.length) {
    const independent = reviews.some((r) => workers.some((w) => w.taskId === r.taskId && modelKey({ provider: w.tool, model: w.model }) !== modelKey({ provider: r.tool, model: r.model })));
    review = independent ? 'Yes: reviewed by another model than the one that wrote the work.' : 'Reviewed, but by the same model that wrote the work.';
  } else if (entries.length) review = 'No independent review in this run.';
  const planCalls = plan ? [{ provider: plan.tool, model: plan.model, effort: plan.effort, inputTokens: plan.usage?.inputTokens ?? null, outputTokens: plan.usage?.outputTokens ?? null, costMicros: plan.usage?.chargedMicros ?? null }] : [];
  const elapsed = Number.isFinite(run.startedAt) && Number.isFinite(run.endedAt) ? run.endedAt - run.startedAt : null;
  const total = [...totals([...planCalls, ...entries.map(toCall)]), ...(elapsed != null ? [{ label: 'Time', value: elapsed >= 60_000 ? `${Math.floor(elapsed / 60_000)} min ${Math.round((elapsed % 60_000) / 1000)} s` : secs(elapsed) }] : [])];
  const writers = [...planCalls, ...workers.map(toCall), ...reviews.map(toCall)];
  const agents = new Set(entries.map((e) => e.agentId)).size + (plan?.by === 'Planner' ? 1 : 0);
  return { label: labelFor(writers, agents, null), about: [], sections, changes, review, total };
}

// The status line while a reply is written: which model works now (from the real `working` event, else the route or
// the tool's answer), what it does and, for work directly, its current step. Orqestra itself while it assesses the
// task. { name, vendor, activity, orqestra }.
export function liveStatus(m, step = null) {
  const w = m && m.working ? m.working : null;
  if (w && w.activity === 'assessing' && !m.text) return { name: 'Orqestra', vendor: null, activity: 'Assessing the task', orqestra: true };
  if (w && w.activity === 'searching' && !m.text) return { name: 'Orqestra', vendor: null, activity: 'Searching the web', orqestra: true };
  const routeModel = m?.route?.model || null;
  const model = (w && w.model) || routeModel || (m?.model && m.model !== 'auto' && m.model !== 'default' ? m.model : null);
  const provider = (w && w.provider) || m?.route?.provider || m?.provider || null;
  const name = modelLabel(model) || m?.providerName || TOOL_NAMES[provider] || null;
  const activity = step || (w && w.activity === 'planning' ? (m.text ? 'Writing the plan' : 'Planning')
    : w && w.activity === 'details' ? 'Reading task details'
      : m?.text ? 'Writing' : 'Thinking');
  return { name, vendor: vendorOf(model, provider), activity, orqestra: false };
}
