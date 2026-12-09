// The orchestra view (docs/orchestra-plan.md): Orqestra in the middle as the conductor, every available AI model
// around it, lit up while it really works. Built only from real events and records, never simulated:
//
// - the models: every model the connected AIs offer (their status lists), plus any model a run or reply really used;
// - who works now: the team run's unfinished outputs (each says its tool, model and task), a plan being written, and
//   the chat reply's `working` event (which model answers or plans right now);
// - lines: Orqestra handing work to a model (a task, a reply, a plan), a model reviewing another model's work (from
//   the outputs), and the latest Lead handover (from the project's Lead log, for two minutes);
// - roles: what each model does now or did in the latest run (Lead, Builder, Reviewer, Researcher, …), never fixed;
// - numbers: tokens, cost and time from the latest run's usage entries and the project's chat calls;
// - the wider network: the models Orqestra can connect (the Add AI catalogue), dimmed and marked as not connected.
import { modelLabel, vendorOf } from './reply-facts.mjs';

export const HANDOVER_SHOWN_MS = 120_000;
const BUSY = new Set(['working', 'reviewing', 'waiting_context']);
const usable = (model) => typeof model === 'string' && model && model !== 'auto' && model !== 'default';
export const nodeKey = (provider, model) => `${provider}|${usable(model) ? model : '*'}`;

const ROLE_FOR_KIND = { review: 'Reviewer' };

// { center, nodes, edges, working }: nodes are models with their state now; edges are real handovers of work.
export function orchestraModel({ tools = [], messages = [], lead = null, leadLog = [], graph = null, catalog = [], now = Date.now() } = {}) {
  const nodes = new Map();
  const toolName = (provider) => tools.find((t) => t.provider === provider)?.name || provider;
  const ensure = (provider, model) => {
    if (!provider) return null;
    // A tool that lists no models is one node; a call that did not name its model goes to the tool's only node.
    const listed = [...nodes.values()].filter((n) => n.provider === provider);
    let key = nodeKey(provider, model);
    if (!usable(model) && listed.length === 1) key = listed[0].id;
    if (!nodes.has(key)) {
      nodes.set(key, { id: key, provider, model: usable(model) ? model : null, name: modelLabel(model) || toolName(provider), vendor: vendorOf(usable(model) ? model : null, provider), tool: toolName(provider), state: 'idle', activity: null, task: null, since: null, roles: new Set(), lead: false, agents: new Set(), calls: 0, inputTokens: 0, outputTokens: 0, tokensKnown: false, costMicros: 0, costKnown: false, ms: 0, msCalls: 0, last: null });
    }
    return nodes.get(key);
  };
  for (const t of tools) {
    const models = (t.models || []).filter((m) => usable(m.id));
    if (models.length) for (const m of models) ensure(t.provider, m.id);
    else ensure(t.provider, null);
  }
  const agentName = (id) => (graph?.nodes || []).find((n) => n.id === id)?.name || null;
  const edges = [];
  const edge = (e) => { if (!edges.some((x) => x.id === e.id)) edges.push(e); };
  const busy = (node, state, activity, task, since) => {
    // The busiest state wins when one model does several things at once.
    const order = { idle: 0, done: 1, planning: 2, working: 3, reviewing: 3, answering: 3 };
    if ((order[state] ?? 0) >= (order[node.state] ?? 0)) Object.assign(node, { state, activity, task, since });
    node.parallel = (node.parallel || 0) + 1;
  };
  let center = { state: 'idle', activity: null };

  // The latest team run: who works now (unfinished outputs) and what each model did (usage entries).
  const runs = messages.filter((m) => m.kind === 'team' && m.run);
  const run = runs.at(-1)?.run || null;
  if (run) {
    const tasks = run.tasks || [];
    for (const e of run.usageEntries || []) {
      const node = ensure(e.tool, e.model);
      if (!node) continue;
      node.calls += 1;
      if (Number.isFinite(e.inputTokens) || Number.isFinite(e.outputTokens)) { node.tokensKnown = true; node.inputTokens += e.inputTokens || 0; node.outputTokens += e.outputTokens || 0; }
      if (Number.isFinite(e.costMicros)) { node.costKnown = true; node.costMicros += e.costMicros; }
      if (Number.isFinite(e.timing?.durationMs)) { node.ms += e.timing.durationMs; node.msCalls += 1; }
      if (e.role) node.roles.add(e.kind === 'review' ? 'Reviewer' : e.role);
      if (e.agentName) node.agents.add(e.agentName);
    }
    if (run.planning?.tool) {
      const planner = ensure(run.planning.tool, run.planning.model);
      if (planner) planner.roles.add('Planner');
    }
    const outputs = run.outputs || [];
    for (const o of outputs) {
      const node = ensure(o.tool, o.model);
      if (!node) continue;
      const task = tasks.find((t) => t.id === o.taskId);
      const name = agentName(o.agentId);
      if (name) node.agents.add(name);
      if (task?.role) node.roles.add(ROLE_FOR_KIND[o.kind] || task.role);
      const at = o.at || o.startedAt || 0;
      if (!node.last || at >= node.last.at) node.last = { at, text: `${o.kind === 'review' ? 'Reviewed' : 'Worked on'} “${task?.title || 'a task'}”${o.failed ? ' (failed)' : o.done ? '' : ' (now)'}` };
      if (run.status !== 'running' || o.done || !task || !BUSY.has(task.status)) continue;
      busy(node, o.kind === 'review' ? 'reviewing' : 'working', o.kind === 'review' ? 'Reviewing' : 'Working', task.title, o.startedAt || null);
      edge({ id: `assign:${node.id}:${o.taskId}`, from: 'orqestra', to: node.id, kind: 'assign', label: task.title });
      if (o.kind === 'review') {
        const author = outputs.filter((w) => w.taskId === o.taskId && w.kind === 'work').sort((a, b) => (b.attempt - a.attempt) || ((b.at || 0) - (a.at || 0)))[0];
        const by = author ? ensure(author.tool, author.model) : null;
        if (by && by.id !== node.id) edge({ id: `review:${node.id}>${by.id}:${o.taskId}`, from: node.id, to: by.id, kind: 'review', label: task.title });
      }
    }
    if (run.status === 'running') center = { state: 'working', activity: 'Conducting the team' };
  }

  // A plan being written now.
  const planning = messages.find((m) => m.planning?.status === 'running');
  if (planning) {
    const plannerNode = (graph?.nodes || []).find((n) => n.id === planning.planning.plannerId);
    const node = plannerNode?.agent ? ensure(plannerNode.agent.tool, plannerNode.agent.model) : null;
    if (node) {
      node.roles.add('Planner');
      busy(node, 'planning', 'Planning', null, planning.planning.startedAt || null);
      edge({ id: `plan:${node.id}`, from: 'orqestra', to: node.id, kind: 'assign', label: 'The plan' });
    }
  }

  // Chat replies in this project: what each model answered (calls), and who works on the reply now.
  for (const m of messages) {
    if (m.kind !== 'assistant') continue;
    for (const c of m.calls || []) {
      const node = ensure(c.provider, c.model);
      if (!node) continue;
      node.calls += 1;
      if (Number.isFinite(c.inputTokens) || Number.isFinite(c.outputTokens)) { node.tokensKnown = true; node.inputTokens += c.inputTokens || 0; node.outputTokens += c.outputTokens || 0; }
      if (Number.isFinite(c.costMicros)) { node.costKnown = true; node.costMicros += c.costMicros; }
      if (Number.isFinite(c.elapsedMs)) { node.ms += c.elapsedMs; node.msCalls += 1; }
      const at = m.startedAt || 0;
      if (!node.last || at >= node.last.at) node.last = { at, text: c.purpose === 'plan' ? 'Wrote a plan in the chat' : 'Answered in the chat' };
    }
  }
  const replying = [...messages].reverse().find((m) => m.kind === 'assistant' && m.status === 'streaming');
  if (replying) {
    const w = replying.working;
    if (w && w.activity === 'assessing' && !replying.text) center = { state: 'working', activity: 'Assessing the task' };
    else if (w && w.activity === 'searching' && !replying.text) center = { state: 'working', activity: 'Searching the web' };
    else {
      const node = ensure(w?.provider || replying.route?.provider || replying.provider, w?.model || replying.route?.model || replying.model);
      if (node) {
        const planningNow = w?.activity === 'planning';
        busy(node, planningNow ? 'planning' : 'answering', planningNow ? 'Planning' : replying.text ? 'Writing' : 'Thinking', null, replying.startedAt || null);
        edge({ id: `reply:${node.id}`, from: 'orqestra', to: node.id, kind: 'assign', label: planningNow ? 'The plan' : 'The reply' });
        if (center.state === 'idle') center = { state: 'working', activity: 'Conducting' };
      }
    }
  }

  // The Lead for now, and the latest handover while it is recent.
  if (lead?.provider && lead?.model) {
    const node = ensure(lead.provider, lead.model);
    if (node) { node.lead = true; node.roles.add('Lead'); }
  }
  const handover = [...(Array.isArray(leadLog) ? leadLog : [])].reverse().find((e) => e.change === 'handover' && e.from);
  if (handover && now - handover.at <= HANDOVER_SHOWN_MS) {
    const from = ensure(handover.from.provider, handover.from.model);
    const to = ensure(handover.provider, handover.model);
    if (from && to && from.id !== to.id) edge({ id: `handover:${from.id}>${to.id}:${handover.at}`, from: from.id, to: to.id, kind: 'handover', label: 'Took over as Lead' });
  }

  const list = [...nodes.values()].map((n) => ({ ...n, roles: [...n.roles], agents: [...n.agents], active: ['working', 'reviewing', 'planning', 'answering'].includes(n.state) }));
  // Busy and leading models first; then by AI and name, so the circle keeps its order between updates.
  list.sort((a, b) => a.tool.localeCompare(b.tool) || a.name.localeCompare(b.name));
  const working = list.filter((n) => n.active);
  return { center, nodes: list, edges, working, network: networkNodes(catalog, list) };
}

// The models Orqestra can connect but this person has not (the Add AI catalogue): one node per listed model, or one
// per AI when the catalogue names no model. Anything already connected is left out, and so is "Local or self-hosted",
// which has no model of its own. These never work, lead or show numbers: they only show how wide the network is.
export function networkNodes(catalog = [], connected = []) {
  const models = new Set(connected.map((n) => n.model).filter(Boolean));
  const vendors = new Set(connected.map((n) => n.vendor).filter(Boolean));
  const out = [];
  const seen = new Set();
  for (const v of Array.isArray(catalog) ? catalog : []) {
    if (!v || typeof v.id !== 'string' || v.id === 'custom') continue;
    const methods = (v.methods || []).filter((m) => m && m.supported);
    if (!methods.length) continue;
    const listed = [...new Set(methods.flatMap((m) => (Array.isArray(m.models) ? m.models : [])).filter(usable))];
    const product = String(v.product || v.name || v.id);
    const tool = `${String(v.name || v.id)} · not connected`;
    if (listed.length) {
      for (const model of listed) {
        const id = `network|${v.id}|${model}`;
        if (models.has(model) || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, vendor: v.id, model, name: modelLabel(model) || model, tool, network: true });
      }
    } else if (!vendors.has(v.id)) {
      const id = `network|${v.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, vendor: v.id, model: null, name: product.split(/\s+(and|or)\s+|,/)[0], tool, network: true });
    }
  }
  return out;
}

// One line for the panel's header or the chat while the team works: "GPT-6.2 Sol · Working" or "3 models working".
export function workingSummary(model) {
  const n = model.working.length;
  if (!n) return model.center.state === 'working' ? `Orqestra · ${model.center.activity}` : null;
  if (n === 1) return `${model.working[0].name} · ${model.working[0].activity}`;
  return `${n} models working`;
}

// Where each node sits, in a 0-100 square: Orqestra in the middle and the models on a circle around it, or Orqestra on
// top and the models in rows below. Positions depend only on the order, so nothing jumps while work changes.
export function orchestraLayout(count, view = 'circle', network = 0) {
  if (view === 'row') {
    // Rows: the connected models as before, then the wider network in its own rows below them.
    if (network) {
      const base = orchestraLayout(count, 'row');
      const top = { ...base, center: { x: 50, y: 12 }, nodes: base.nodes.map((n) => ({ x: n.x, y: 32 + (n.y - 44) * 0.55 })) };
      const lastY = top.nodes.length ? Math.max(...top.nodes.map((n) => n.y)) : 30;
      const perRow = Math.min(6, network);
      const rows = Math.ceil(network / perRow);
      const span = Math.max(8, 94 - (lastY + 16));
      const ring = Array.from({ length: network }, (_, i) => {
        const row = Math.floor(i / perRow);
        const inRow = Math.min(perRow, network - row * perRow);
        const col = i - row * perRow;
        return { x: 50 + (col - (inRow - 1) / 2) * (90 / perRow), y: lastY + 16 + (rows > 1 ? row * (span / (rows - 1 || 1)) : 0) };
      });
      return { ...top, network: ring };
    }
    const perRow = count <= 4 ? Math.max(1, count) : Math.ceil(count / Math.ceil(count / 4));
    const rows = Math.ceil(count / perRow) || 1;
    const nodes = Array.from({ length: count }, (_, i) => {
      const row = Math.floor(i / perRow);
      const inRow = Math.min(perRow, count - row * perRow);
      const col = i - row * perRow;
      return { x: 50 + (col - (inRow - 1) / 2) * (84 / Math.max(perRow, 2)), y: 44 + row * (46 / Math.max(rows, 1)) };
    });
    return { center: { x: 50, y: 16 }, nodes, network: [] };
  }
  // With the wider network around it, the connected models move a little inwards and the rest sit on an outer ring,
  // turned half a step so the two rings do not line up.
  const radius = network ? 27 : count <= 3 ? 30 : 36;
  const nodes = Array.from({ length: count }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(count, 1);
    return { x: 50 + radius * Math.cos(a), y: 50 + radius * Math.sin(a) };
  });
  const outer = 42;
  const ring = Array.from({ length: network }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * (i + 0.5)) / Math.max(network, 1);
    return { x: 50 + outer * Math.cos(a), y: 50 + outer * Math.sin(a) };
  });
  return { center: { x: 50, y: 50 }, nodes, radius, network: ring, outer: network ? outer : null };
}

// The facts shown when a model is clicked.
export function nodeFacts(node) {
  if (node.network) return [
    { label: 'Status', value: 'Not connected' },
    { label: 'Company', value: node.tool.replace(/ · not connected$/, '') },
    { label: 'To use it', value: 'Connect it in AI accounts, and Orqestra can give it work.' },
  ];
  const usd = (micros) => { const v = micros / 1e6; return v === 0 ? '$0' : v < 0.01 ? `$${v.toPrecision(2)}` : `$${v.toFixed(v < 1 ? 3 : 2)}`; };
  const rows = [
    { label: 'Status', value: node.active ? `${node.activity}${node.task ? ` · ${node.task}` : ''}` : node.lead ? 'Leads the work' : 'Idle' },
    { label: 'Roles', value: node.roles.length ? node.roles.join(', ') : 'None yet in this project' },
  ];
  if (node.agents.length) rows.push({ label: 'Agents', value: node.agents.join(', ') });
  if (node.calls) {
    rows.push({ label: 'Calls', value: String(node.calls) });
    rows.push({ label: 'Tokens', value: node.tokensKnown ? `${(node.inputTokens + node.outputTokens).toLocaleString('en-US')} (${node.inputTokens.toLocaleString('en-US')} in, ${node.outputTokens.toLocaleString('en-US')} out)` : 'Not reported' });
    rows.push({ label: 'Cost', value: node.costKnown ? usd(node.costMicros) : 'Not reported' });
    if (node.msCalls) rows.push({ label: 'Response time', value: `${(node.ms / node.msCalls / 1000).toFixed(1)} s on average` });
  }
  rows.push({ label: 'Last action', value: node.last?.text || 'Nothing in this project yet' });
  return rows;
}

// Each company's colour, as a thin accent on its models (lines, the glow around an active model).
const ACCENTS = { anthropic: '#d97757', openai: '#10a37f', google: '#4c8df6', mistral: '#fa520f', deepseek: '#4d6bfe', moonshot: '#16b5d4', xai: '#6b7280', alibaba: '#615ced', meta: '#0082fb', github: '#9b6bf2' };
export const accentFor = (vendor) => ACCENTS[vendor] || '#8b5cf6';
