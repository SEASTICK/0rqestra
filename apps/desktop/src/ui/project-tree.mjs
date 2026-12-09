// The project tree (docs/project-view-plan.md): the Row view as the project's living tree. Everything is a box:
//
//   people          every member of the project, with presence or what they do now
//   Orqestra        the conductor; no AI model is a permanent Manager
//   AI families     twelve fixed boxes in a fixed order, connected or not
//   work            one box per model or agent that really works now; a sub-agent hangs from the agent that started it
//   products        one box per product, under the box that made it
//   GitHub          one box per repository the project publishes to: created, committed, waiting for a yes, PR open
//
// Built only from real records (rule 4): the chat's replies and their `working` event, team runs (outputs, tasks,
// reviews), plans being written, the Tool Engine's agents when a reply records them, teammates' agents from Live
// Sync, the project's products, and the Lead. Nothing is simulated. Finished work folds into the family's history.
//
// This module is pure: projectTree() builds the model, treeLayout() places it. Positions depend only on what is
// shown, in a stable order, so nothing jumps while work changes.
import { modelLabel, vendorOf } from './reply-facts.mjs';

// The twelve families, in their fixed order: id, name, and the company (vendor) behind each.
export const FAMILIES = [
  { id: 'claude', name: 'Claude', vendor: 'anthropic' },
  { id: 'openai', name: 'OpenAI', vendor: 'openai' },
  { id: 'gemini', name: 'Gemini', vendor: 'google' },
  { id: 'deepseek', name: 'DeepSeek', vendor: 'deepseek' },
  { id: 'kimi', name: 'Kimi', vendor: 'moonshot' },
  { id: 'mistral', name: 'Mistral', vendor: 'mistral' },
  { id: 'grok', name: 'Grok', vendor: 'xai' },
  { id: 'qwen', name: 'Qwen', vendor: 'alibaba' },
  { id: 'llama', name: 'Llama', vendor: 'meta' },
  { id: 'copilot', name: 'Copilot', vendor: 'github' },
  { id: 'perplexity', name: 'Perplexity', vendor: 'perplexity' },
  { id: 'cohere', name: 'Cohere', vendor: 'cohere' },
  // Open models served for Orqestra AI by Cloudflare, Groq or OpenRouter's free router whose maker has no family above
  // (GLM, Nemotron, whatever the free router picks). Shown only while connected or working, so it is never noise.
  { id: 'open', name: 'Open models', vendor: 'open', optional: true },
];
const BY_VENDOR = Object.fromEntries(FAMILIES.map((f) => [f.vendor, f.id]));

const usable = (model) => typeof model === 'string' && model && model !== 'auto' && model !== 'default';

// The company behind a model or tool, also for the families reply-facts does not name.
export function vendorFor(model, provider) {
  const v = vendorOf(usable(model) ? model : null, provider);
  if (v) return v;
  const m = String(model || '').toLowerCase();
  if (/^(sonar|pplx|perplexity)/.test(m)) return 'perplexity';
  if (/^(command|c4ai|aya|cohere)/.test(m)) return 'cohere';
  if (/^(copilot|github)/.test(m)) return 'github';
  const p = String(provider || '').toLowerCase();
  if (BY_VENDOR[p]) return p;
  return { perplexity: 'perplexity', cohere: 'cohere', github: 'github', antigravity: 'google', agy: 'google' }[p] || null;
}
export const familyOf = (model, provider) => BY_VENDOR[vendorFor(model, provider)] || null;

// How many finished boxes a family shows when its history is open (the counter still says how many there were).
export const HISTORY_SHOWN = 8;
const BUSY_TASK = new Set(['working', 'reviewing', 'waiting_context']);
const ACTIVE_AGENT = new Set(['working', 'reviewing']);

// The model's name on its box, without the family's name (the logo says it): "Sonnet 5.5", "GPT-6.2 Sol".
export const shortName = (model, fallback) => (modelLabel(model) || fallback || 'AI').replace(/^(Claude|Gemini)\s+(?=\S)/, '').replace(/^(\d[\d.]*)\s+(\D.*)$/, '$2 $1');
const productFiles = (t) => [...(t.deliverables || []), ...(t.files || []).map((f) => f.path)];
const inProduct = (file, p) => (p.files || []).includes(file) || (p.folder && p.folder !== '' && String(file).startsWith(`${p.folder}/`));

// The model behind the tree. people: [{ id, name, you, presence, line, avatarId }] (already resolved by the caller,
// see peopleFor). products: the project's placed products (App.jsx placedProducts). partners: teammates' agents
// from Live Sync ([{ userId, agentId, agentName, model?, provider?, status, title }]).
export function projectTree({ tools = [], catalog = [], messages = [], graph = null, lead = null, people = [], products = [], partners = [], open = {}, now = Date.now() } = {}) {
  // Which families are connected: any tool, or any model a tool offers, from that company.
  const connected = new Set();
  for (const t of tools || []) {
    const models = (t.models || []).filter((m) => usable(m?.id));
    if (models.length) for (const m of models) { const f = familyOf(m.id, t.provider); if (f) connected.add(f); }
    else { const f = familyOf(null, t.provider); if (f) connected.add(f); }
  }
  const available = new Set();
  for (const v of Array.isArray(catalog) ? catalog : []) if (v && BY_VENDOR[v.id] && (v.methods || []).some((m) => m?.supported)) available.add(BY_VENDOR[v.id]);

  const work = [];
  const add = (w) => { if (w.family && !work.some((x) => x.id === w.id)) work.push(w); };
  const isLead = (model, provider) => Boolean(lead?.model && usable(model) && lead.model === model && (!lead.provider || !provider || lead.provider === provider));

  // Team runs: one box per agent's attempt at a task (work or review), busy while the run works on it.
  const runs = (messages || []).filter((m) => m.kind === 'team' && m.run);
  const nodeName = (agentId) => {
    const n = (graph?.nodes || []).find((x) => x.id === agentId);
    return n && typeof n.name === 'string' && n.name ? n.name.slice(0, 48) : null;
  };
  runs.forEach((m, r) => {
    const run = m.run;
    const tasks = run.tasks || [];
    for (const o of run.outputs || []) {
      const task = tasks.find((t) => t.id === o.taskId);
      const review = o.kind === 'review';
      const active = run.status === 'running' && !o.done && task && BUSY_TASK.has(task.status);
      add({
        id: `run:${m.id || r}:${o.taskId}:${o.kind}:${o.agentId}:${o.attempt || 1}`, family: familyOf(o.model, o.tool), model: o.model || null, provider: o.tool || null,
        name: shortName(o.model, o.tool), task: task?.title || null, taskId: o.taskId, runKey: m.id || String(r), agentId: o.agentId, agentName: nodeName(o.agentId),
        state: active ? (review ? 'review' : 'work') : 'past', failed: Boolean(o.failed), since: o.startedAt || o.at || 0, at: o.at || o.startedAt || 0,
        line: active ? (review ? `Reviews ${task?.title || 'a task'}` : task?.title || 'Working') : `${review ? 'Reviewed' : 'Worked on'} ${task?.title || 'a task'}${o.failed ? ' (failed)' : ''}`,
        parent: null, lead: false, source: 'run', kind: review ? 'review' : 'work',
      });
    }
  });

  // A plan being written now, by the planner agent's model.
  for (const m of messages || []) {
    const p = m.planning;
    if (!p || !['running', 'done'].includes(p.status)) continue;
    const planner = (graph?.nodes || []).find((n) => n.id === p.plannerId)?.agent || null;
    const tool = p.tool || planner?.tool || null;
    const model = p.model || planner?.model || null;
    if (!tool && !model) continue;
    const writing = p.status === 'running';
    add({ id: `plan:${m.id}`, family: familyOf(model, tool), model: usable(model) ? model : null, provider: tool, name: shortName(model, tool), task: 'The plan', state: writing ? 'work' : 'past', since: p.startedAt || 0, at: p.startedAt || 0, line: writing ? 'Writing the plan' : 'Wrote the plan', parent: null, lead: false, source: 'plan' });
  }

  // Chat replies: who answers now (the `working` event), and who answered before (the reply's calls). When a reply
  // records the Tool Engine's agents (m.agents), each agent is its own box, under the agent that started it.
  for (const m of messages || []) {
    if (m.kind !== 'assistant') continue;
    const streaming = m.status === 'streaming';
    const agents = Array.isArray(m.agents) ? m.agents : [];
    if (agents.length) {
      for (const a of agents) {
        if (!a || typeof a.id !== 'string') continue;
        const active = streaming && ACTIVE_AGENT.has(a.status);
        const what = a.task || a.summary || a.role || null;
        add({
          id: `agent:${m.id}:${a.id}`, family: familyOf(a.model, a.provider), model: a.model || null, provider: a.provider || null, name: shortName(a.model, a.name),
          agentName: a.name || null, task: what, state: active ? (a.kind === 'reviewer' || a.kind === 'review' || a.status === 'reviewing' ? 'review' : 'work') : 'past', failed: a.status === 'failed',
          since: a.startedAt || m.startedAt || 0, at: a.at || a.startedAt || m.startedAt || 0,
          line: active ? (what || 'Working') : `${a.status === 'done' ? 'Done' : a.status === 'failed' ? 'Failed' : 'Stopped'}${what ? ` · ${what}` : ''}`,
          parent: typeof a.parentId === 'string' && a.parentId ? `agent:${m.id}:${a.parentId}` : null, lead: a.lead === true || a.name === 'Lead', source: 'engine',
        });
      }
      continue;
    }
    if (streaming) {
      const w = m.working;
      if ((w?.activity === 'assessing' || w?.activity === 'searching') && !m.text) continue;
      const model = w?.model || m.route?.model || m.model;
      const provider = w?.provider || m.route?.provider || m.provider;
      const planningNow = w?.activity === 'planning';
      add({ id: `chat:${m.id}`, family: familyOf(model, provider), model: usable(model) ? model : null, provider, name: shortName(model, provider), task: planningNow ? 'The plan' : 'The reply', state: 'work', since: m.startedAt || 0, at: m.startedAt || 0, line: planningNow ? 'Planning' : m.text ? 'Writing' : 'Thinking', parent: null, lead: isLead(model, provider), source: 'chat' });
      continue;
    }
    (m.calls || []).forEach((c, i) => {
      add({ id: `chat:${m.id}:${i}`, family: familyOf(c.model, c.provider), model: usable(c.model) ? c.model : null, provider: c.provider, name: shortName(c.model, c.provider), task: c.purpose === 'plan' ? 'A plan' : 'A reply', state: 'past', since: m.startedAt || 0, at: m.startedAt || 0, line: c.purpose === 'plan' ? 'Wrote a plan in the chat' : 'Answered in the chat', parent: null, lead: false, source: 'chat' });
    });
  }

  // Teammates' agents: a box when Live Sync says which model works (and so which family); otherwise only the
  // person's line says what they do.
  const partnerLine = {};
  for (const a of partners || []) {
    if (!a || !ACTIVE_AGENT.has(a.status) && a.status !== 'waiting_context') continue;
    const family = familyOf(a.model, a.provider) || (FAMILIES.some((f) => f.id === a.family) ? a.family : null);
    partnerLine[a.userId] ||= `Working · ${a.title || a.agentName || 'a task'}`;
    if (!family) continue;
    add({ id: `partner:${a.userId}:${a.agentId}`, family, model: a.model || null, provider: a.provider || null, name: shortName(a.model, a.agentName), agentName: a.agentName || null, task: a.title || null, state: a.status === 'reviewing' ? 'review' : 'work', since: Date.parse(a.sentAt || '') || 0, at: Date.parse(a.sentAt || '') || 0, line: a.title || 'Working', parent: a.parentId ? `partner:${a.userId}:${a.parentId}` : null, lead: false, source: 'partner', userId: a.userId });
  }

  // A parent that is not shown (it finished before the reply recorded it) leaves its sub-agent under the family.
  for (const w of work) if (w.parent && !work.some((x) => x.id === w.parent)) w.parent = null;
  // Work by one model leads now: the latest active box of the Lead's model carries the mark (once).
  if (!work.some((w) => w.state !== 'past' && w.lead)) {
    const l = [...work].reverse().find((w) => w.state !== 'past' && isLead(w.model, w.provider));
    if (l) l.lead = true;
  }

  const active = work.filter((w) => w.state !== 'past');
  const past = work.filter((w) => w.state === 'past').sort((a, b) => (b.at || 0) - (a.at || 0));

  // Only the AIs the person has switched on (connected, after Settings → AI), plus any that is working right now. With
  // none switched on, every family shows dimmed, so the tree still says what can be connected.
  const shownFamily = (f) => connected.has(f.id) || active.some((w) => w.family === f.id);
  const familyList = FAMILIES.some(shownFamily) ? FAMILIES.filter(shownFamily) : FAMILIES.filter((f) => !f.optional);
  const families = familyList.map((f) => {
    const mine = active.filter((w) => w.family === f.id);
    const earlier = past.filter((w) => w.family === f.id);
    const leadHere = lead?.model && familyOf(lead.model, lead.provider) === f.id;
    const on = connected.has(f.id) || mine.length > 0;
    return {
      ...f, connected: on, available: available.has(f.id), working: mine.length, earlier: earlier.length, open: Boolean(open[f.id]) && earlier.length > 0,
      line: !on ? 'Not connected' : mine.length ? `${mine.length} working` : leadHere ? `Lead · ${shortName(lead.model)}` : 'Connected',
    };
  });

  // What is shown: all active work, and the newest finished work of each family whose history is open.
  const shown = [...active];
  for (const f of families) if (f.open) shown.push(...past.filter((w) => w.family === f.id).slice(0, HISTORY_SHOWN));
  const shownIds = new Set(shown.map((w) => w.id));

  // Products: who made each one, who built on it, who reviewed it, from the run tasks that wrote its files.
  const productBoxes = (products || []).map((p) => {
    const makers = [];
    const reviewers = [];
    for (const m of runs) {
      for (const t of m.run.tasks || []) {
        const named = t.product && (p.plannedIds || []).includes(t.product);
        if (!named && !productFiles(t).some((file) => inProduct(file, p))) continue;
        for (const w of work.filter((x) => x.source === 'run' && x.runKey === (m.id || String(runs.indexOf(m))) && x.taskId === t.id)) {
          (w.kind === 'review' ? reviewers : makers).push(w);
        }
      }
    }
    makers.sort((a, b) => (a.at || 0) - (b.at || 0));
    const maker = makers.find((w) => !w.failed) || makers[0] || null;
    const builders = makers.filter((w) => w !== maker && !w.failed);
    const visible = (w) => w && shownIds.has(w.id);
    const kind = p.kind === 'document' ? 'Document' : p.kind === 'app' ? 'App' : 'Website';
    const state = p.building ? `Building${Number.isFinite(p.progress) ? ` ${p.progress}%` : ''}` : p.planned ? 'Planned' : 'Ready';
    const contributors = [maker, ...builders].filter(Boolean);
    // The product's history, newest first: who made it, built on it and reviewed it, from the runs (nothing invented).
    const who = (w) => (w.agentName && w.agentName !== w.name ? `${w.name} (${w.agentName})` : w.name);
    const history = [...makers.map((w) => ({ w, what: w === maker ? 'Made it' : w.failed ? 'Tried to build on it (failed)' : 'Built on it' })), ...reviewers.map((w) => ({ w, what: w.failed ? 'Review failed' : 'Reviewed it' }))]
      .sort((x, y) => (y.w.at || 0) - (x.w.at || 0))
      .slice(0, HISTORY_SHOWN)
      .map(({ w, what }) => ({ at: w.at || 0, who: who(w), what, id: w.id }));
    const madeIn = contributors.map((w) => w.name).filter((n, i, all) => all.indexOf(n) === i);
    return {
      id: `prod:${p.id}`, productId: p.id, name: p.name || p.entry || 'Product', kind, state, line: p.building ? state : `${kind} · ${state}`, building: Boolean(p.building),
      maker: maker?.id || null, makerShown: visible(maker), family: maker?.family || null,
      builtBy: builders.filter(visible).map((w) => w.id), reviewedBy: reviewers.filter(visible).map((w) => w.id),
      facts: { madeBy: maker ? [maker.name] : [], builtBy: madeIn.filter((n) => n !== maker?.name), reviewedBy: reviewers.map((w) => w.name).filter((n, i, all) => all.indexOf(n) === i), updatedAt: p.updatedAt || 0, history, changes: makers.length + reviewers.length },
    };
  });

  const working = active.length;
  const replying = (messages || []).some((m) => m.kind === 'assistant' && m.status === 'streaming');
  const assessing = (messages || []).some((m) => m.kind === 'assistant' && m.status === 'streaming' && m.working?.activity === 'assessing' && !m.text);
  const running = runs.some((m) => m.run.status === 'running');
  // When the newest reply started: the person's message reached Orqestra then (a light runs from person to Orqestra).
  const askedAt = Math.max(0, ...(messages || []).filter((m) => m.kind === 'assistant' && m.status === 'streaming').map((m) => m.startedAt || 0));
  const orq = {
    busy: working > 0 || replying || running, askedAt,
    line: working > 1 ? `${working} models working` : working === 1 ? `${active[0].name} working` : assessing ? 'Assessing the task' : running ? 'Conducting the team' : replying ? 'Conducting' : 'Ready',
  };

  const peopleBoxes = (people || []).map((p) => ({ ...p, id: `person:${p.id}`, personId: p.id, line: partnerLine[p.id] || p.line }));
  return { people: peopleBoxes, orq, families, work: shown, products: productBoxes, github: githubBoxes(messages, runs), counts: { working, earlier: past.length }, now };
}

// GitHub, from what really happened (the chat's repository card, and each run's github event from the broker): one box
// per repository with its newest state, its history, and the run it came from (the line is drawn from that run's work).
const GITHUB_LINE = { created: 'Private repository created', committed: 'Committed on a work branch', ask: 'Waiting for your yes', pr: 'Pull request open', refused: 'Not sent · see the chat' };
export function githubBoxes(messages = [], runs = (messages || []).filter((m) => m.kind === 'team' && m.run)) {
  const byRepo = new Map();
  const note = (repo, e) => {
    if (typeof repo !== 'string' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return;
    const key = repo.toLowerCase();
    const box = byRepo.get(key) || { id: `gh:${key}`, repo, name: repo, history: [] };
    box.history.unshift({ ...e, line: GITHUB_LINE[e.state] });
    Object.assign(box, { state: e.state, line: GITHUB_LINE[e.state], branch: e.branch || null, url: e.url || box.url || null, runKey: e.runKey ?? box.runKey ?? null, at: e.at || 0 });
    byRepo.set(key, box);
  };
  for (const m of messages || []) {
    if (m.kind === 'githubRepo' && m.status === 'created') note(m.repo, { state: 'created', url: m.url || null, at: 0, id: m.id });
    if (m.kind === 'team' && m.run?.github?.state) {
      const g = m.run.github;
      note(g.repo, { state: g.state, branch: g.branch || null, url: g.state === 'pr' ? g.url || null : null, runKey: m.id || String(runs.indexOf(m)), at: m.run.endedAt || m.run.startedAt || 0, id: `${m.id}:${g.state}` });
    }
  }
  return [...byRepo.values()].map((b) => ({ ...b, history: b.history.slice(0, 8) }));
}

// The people in the project: the members of the shared project it is linked to (with presence), or only you.
// status(userId) and label(member) come from teams-ui.mjs, so this stays a pure function.
export function peopleFor({ linked = null, selfName = 'You', selfId = null, status = () => 'online', label = (m) => m.name, busy = false } = {}) {
  const STATUS = { online: 'Online', away: 'Away', offline: 'Offline', connecting: 'Connecting…', reconnecting: 'Reconnecting…', unavailable: 'Status unavailable' };
  if (!linked?.team?.members?.length) return [{ id: selfId || 'you', name: selfName || 'You', you: true, presence: 'online', line: busy ? 'Working' : 'You', avatarId: selfId }];
  const members = [...linked.team.members].sort((a, b) => (b.isYou ? 1 : 0) - (a.isYou ? 1 : 0));
  return members.map((m) => {
    const presence = status(m.userId);
    return { id: m.userId, name: label(m), you: Boolean(m.isYou), presence, line: m.isYou && busy ? 'Working' : STATUS[presence] || 'Offline', avatarId: m.userId };
  });
}

// ---- layout ------------------------------------------------------------------------------------------------------

// The world: 1440 wide, with the fixed layer on top. COL is one family column; the second row of families is shifted
// half a column, so a branch from the first row drops through the gap in the second and never crosses a box.
export const WORLD = { width: 1440, mid: 720, COL: 196, PEOPLE: 56, ORQ: 152, RAIL: 238, ROW1: 300, ROW2: 372, LANE: 508, STEP: 120, GAP: 30, MIN: 110, MAX: 1330 };
export const BOX = { person: { w: 168, h: 44 }, orq: { w: 216, h: 52 }, fam: { w: 150, h: 46 }, agent: { w: 184, h: 52 }, prod: { w: 178, h: 52 }, gh: { w: 196, h: 52 } };
const SLOT = 196;

// In a narrow panel the families are compact (logo and name), so the whole tree stays readable.
export const COMPACT = { COL: 132, famW: 120 };
// With a thirteenth family (Open models), the first row holds seven and moves half a column left, so the second row
// still sits in its gaps.
export function familyPositions(COL = WORLD.COL, ids = FAMILIES.filter((f) => !f.optional).map((f) => f.id)) {
  const { mid, ROW1, ROW2 } = WORLD;
  if (ids.length === 13) {
    return Object.fromEntries(ids.map((id, i) => {
      const row = i < 7 ? 0 : 1;
      const c = row ? i - 7 : i;
      return [id, { x: row ? mid - 2.5 * COL + c * COL : mid - 3 * COL + c * COL, y: row ? ROW2 : ROW1, row }];
    }));
  }
  // At most six a row, the families shared evenly over the rows (nine: five and four, not six and three), each row
  // centred. A row sits in the gaps of the row above: with one box fewer that is so by centring; with as many, the
  // rows are moved a quarter column apart (twelve families: the same places as always). A line down to the second row
  // then runs between the first row's boxes, never behind one, so no box seems to hang from another.
  const list = ids.map((id) => FAMILIES.find((f) => f.id === id)).filter(Boolean);
  const rows = Math.ceil(list.length / 6);
  const sizes = Array.from({ length: rows }, (_, r) => Math.floor(list.length / rows) + (r < list.length % rows ? 1 : 0));
  const out = {};
  let i = 0;
  sizes.forEach((n, row) => {
    const other = sizes[row % 2 ? row - 1 : row + 1];
    const shift = other !== undefined && (other - n) % 2 === 0 ? (row % 2 ? 0.25 : -0.25) * COL : 0;
    for (let c = 0; c < n; c += 1, i += 1) {
      out[list[i].id] = { x: mid + (c - (n - 1) / 2) * COL + shift, y: row % 2 ? ROW2 : ROW1 + Math.floor(row / 2) * 2 * (ROW2 - ROW1), row };
    }
  });
  return out;
}

// Items with a wanted x, placed in order at least `gap` apart, then moved together so their centre stays where they
// wanted to be: boxes centre under their family and push their neighbours aside, never stack.
export function spread(items, gap = SLOT) {
  const out = [...items].sort((a, b) => a.want - b.want || String(a.order).localeCompare(String(b.order)));
  for (let i = 0; i < out.length; i += 1) out[i].x = i ? Math.max(out[i].want, out[i - 1].x + gap) : out[i].want;
  if (out.length) {
    const shift = (out.reduce((s, a) => s + a.want, 0) - out.reduce((s, a) => s + a.x, 0)) / out.length;
    for (const a of out) a.x += shift;
  }
  return out;
}
// A row that would be wider than the families' span wraps into more rows below it (WRAP apart), in the same order:
// the tree grows deeper instead of wider, so 10 to 20 agents stay readable. Returns how many rows it used.
export const WRAP = 84;
export function placeRows(items, lo = WORLD.MIN, hi = WORLD.MAX) {
  const cap = Math.max(1, Math.floor((hi - lo) / SLOT) + 1);
  const ordered = [...items].sort((a, b) => a.want - b.want || String(a.order).localeCompare(String(b.order)));
  if (ordered.length <= cap) {
    clamp(spread(ordered), lo, hi);
    for (const a of ordered) a.row = 0;
    return 1;
  }
  // More than one row: fixed columns across the span, and each box goes to the column nearest the box it hangs from
  // that is least full, so a family's work stacks under it (and spills to the next column) instead of scattering.
  const step = cap > 1 ? (hi - lo) / (cap - 1) : SLOT;
  const cols = Array.from({ length: cap }, (_, i) => ({ x: lo + i * step, h: 0 }));
  for (const a of ordered) {
    let best = cols[0];
    let cost = Infinity;
    for (const c of cols) {
      const k = c.h * SLOT * 1.2 + Math.abs(c.x - (a.anchor ?? a.want));
      if (k < cost) { cost = k; best = c; }
    }
    a.x = best.x;
    a.row = best.h;
    a.step = step;
    best.h += 1;
  }
  return Math.max(...cols.map((c) => c.h));
}

// Keep a row inside the families' span when it fits there, so work never drifts off the edge.
export function clamp(items, lo = WORLD.MIN, hi = WORLD.MAX) {
  if (!items.length) return items;
  const left = Math.min(...items.map((a) => a.x));
  const right = Math.max(...items.map((a) => a.x));
  const d = right - left > hi - lo ? (lo + hi) / 2 - (left + right) / 2 : left < lo ? lo - left : right > hi ? hi - right : 0;
  for (const a of items) a.x += d;
  return items;
}

const half = (kind) => BOX[kind].h / 2;

// Where every box sits and the path of every line, from the model. Lines: rails from Orqestra to the families
// (dashed for families that are not connected), branches to work (violet; gold for a review), sub-agents under their
// parent, products under their maker (gold), built on (gold), reviewed by (gold, dashed), and quiet dotted lines to
// history and to products whose maker has folded away.
export function treeLayout(tree, { compact = false } = {}) {
  const { mid, PEOPLE, ORQ, RAIL, ROW2, LANE, STEP } = WORLD;
  const fam = familyPositions(compact ? COMPACT.COL : WORLD.COL, tree.families.map((f) => f.id));
  const box = compact ? { ...BOX, fam: { ...BOX.fam, w: COMPACT.famW } } : BOX;
  // Work spreads over the full width of all twelve families, however few are shown, so boxes never squeeze together.
  const famXs = [...Object.values(fam), ...Object.values(familyPositions(compact ? COMPACT.COL : WORLD.COL))].map((p) => p.x);
  // Work and products stay within the families' outer edges.
  const inset = BOX.agent.w / 2 - box.fam.w / 2;
  const lo = Math.min(...famXs) + inset, hi = Math.max(...famXs) - inset;
  const pos = {};
  const kinds = {};
  // Boxes below the first row of a stacked column: their line runs down the gap beside the column and turns in above
  // the box, so it never passes behind the boxes above it (and a box never seems to hang from the one above).
  const via = {};
  const put = (id, kind, x, y) => { pos[id] = { x, y }; kinds[id] = kind; };

  const people = tree.people || [];
  people.forEach((p, i) => put(p.id, 'person', mid + (i - (people.length - 1) / 2) * 200, PEOPLE));
  put('orq', 'orq', mid, ORQ);
  for (const f of tree.families) put(`fam:${f.id}`, 'fam', fam[f.id].x, fam[f.id].y);
  const famBottom = Math.max(...Object.values(fam).map((p) => p.y));

  // Work in levels: level 0 hangs from its family, level n from its parent at level n-1.
  const byId = Object.fromEntries((tree.work || []).map((w) => [w.id, w]));
  const depth = (w, seen = new Set()) => (w.parent && byId[w.parent] && !seen.has(w.id) ? 1 + depth(byId[w.parent], seen.add(w.id)) : 0);
  const levels = [];
  for (const w of tree.work || []) (levels[depth(w)] ||= []).push(w);
  const lane0 = Math.max(LANE, famBottom + 136);
  let y = lane0;
  levels.forEach((list, level) => {
    const groups = new Map();
    // Within a family (or parent), oldest first, so a new box joins at the end and the rest keep their order.
    for (const w of [...list].sort((a, b) => (a.since || 0) - (b.since || 0) || a.id.localeCompare(b.id))) {
      const key = level ? w.parent : `fam:${w.family}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w);
    }
    const lane = [];
    for (const [key, ws] of groups) {
      const at = pos[key]?.x ?? mid;
      ws.forEach((w, i) => lane.push({ id: w.id, anchor: at, want: at + (i - (ws.length - 1) / 2) * SLOT, order: `${key}:${String(i).padStart(4, '0')}` }));
    }
    const rows = placeRows(lane, lo, hi);
    for (const p of lane) { put(p.id, 'agent', p.x, y + p.row * WRAP); if (p.row > 0) via[p.id] = { up: p.row * WRAP, gutter: (p.step || SLOT) / 2 }; }
    y += (rows - 1) * WRAP + STEP;
  });
  const workBottom = y - STEP;

  // Products under their maker, or under the maker's family when it has folded away.
  const prodY = workBottom + 152;
  const plist = (tree.products || []).map((p, i) => {
    const anchor = p.makerShown ? pos[p.maker] : p.family ? pos[`fam:${p.family}`] : null;
    return { id: p.id, want: anchor ? anchor.x : mid, order: String(i).padStart(4, '0') };
  });
  const prodRows = placeRows(plist, lo, hi);
  for (const p of plist) { put(p.id, 'prod', p.x, prodY + p.row * WRAP); if (p.row > 0) via[p.id] = { up: p.row * WRAP, gutter: (p.step || SLOT) / 2 }; }

  // GitHub under the products the run made (else under the run's work), where the team's work goes in the end.
  const runWork = (runKey) => (tree.work || []).filter((w) => w.source === 'run' && w.runKey === runKey && pos[w.id]);
  const runProducts = (runKey) => (tree.products || []).filter((p) => (p.facts?.history || []).some((h) => String(h.id).startsWith(`run:${runKey}:`)) && pos[p.id]);
  const ghY = (plist.length ? prodY + (prodRows - 1) * WRAP : workBottom) + 152;
  const glist = (tree.github || []).map((g, i) => {
    const from = g.runKey != null ? [...runProducts(g.runKey), ...runWork(g.runKey)][0] : null;
    return { id: g.id, want: from ? pos[from.id].x : mid, order: String(i).padStart(4, '0') };
  });
  placeRows(glist, lo, hi);
  for (const g of glist) put(g.id, 'gh', g.x, ghY + g.row * WRAP);

  // Lines.
  const edges = [];
  const link = (from, to, kind, extra = {}) => {
    const d = pathBetween(from, to, pos, kinds, fam, ROW2, RAIL, via[to]);
    if (d) edges.push({ id: `${from}>${to}`, from, to, kind, d, ...extra });
  };
  for (const p of people) link(p.id, 'orq', 'quiet');
  for (const f of tree.families) link('orq', `fam:${f.id}`, f.connected ? 'rail' : 'rail off');
  for (const w of tree.work || []) {
    const from = w.parent && pos[w.parent] ? w.parent : `fam:${w.family}`;
    link(from, w.id, w.state === 'past' ? 'quiet' : w.state === 'review' ? 'link review' : 'link');
  }
  for (const p of tree.products || []) {
    if (p.makerShown) link(p.maker, p.id, 'make');
    else if (p.family && !p.builtBy.length) link(`fam:${p.family}`, p.id, 'quiet');
    for (const b of p.builtBy) link(b, p.id, 'make', { built: true });
    for (const r of p.reviewedBy) link(r, p.id, 'rev');
  }
  for (const g of tree.github || []) {
    if (g.runKey == null) continue;
    const products = runProducts(g.runKey);
    const sources = products.length ? products : runWork(g.runKey).slice(-1);
    for (const s of sources) link(s.id, g.id, g.state === 'pr' ? 'make' : 'quiet');
  }

  // The bounds of everything shown, for Fit.
  const xs = Object.entries(pos).flatMap(([id, p]) => [p.x - box[kinds[id]].w / 2, p.x + box[kinds[id]].w / 2]);
  const ys = Object.entries(pos).flatMap(([id, p]) => [p.y - half(kinds[id]), p.y + half(kinds[id])]);
  const bounds = { x: Math.min(...xs) - 24, y: Math.min(...ys) - 24, w: Math.max(...xs) - Math.min(...xs) + 48, h: Math.max(...ys) - Math.min(...ys) + 48 };
  return { pos, kinds, edges, bounds, compact, fam, via };
}

// The same layout with its boxes at other positions (part-way through a move): every line is drawn again from those
// positions, so lines, lights and boxes always meet, also while the tree rearranges itself.
export function relayout(layout, pos) {
  if (pos === layout.pos) return layout;
  const { ROW2, RAIL } = WORLD;
  return { ...layout, pos, edges: layout.edges.map((e) => ({ ...e, d: pathBetween(e.from, e.to, pos, layout.kinds, layout.fam, ROW2, RAIL, layout.via?.[e.to]) ?? e.d })) };
}

// Positions part-way (t from 0 to 1, eased) from where the boxes were to where they go. A new box is at its place
// at once (it fades and grows in there); a box that went is left out.
export const MOVE_MS = 800;
const ease = (t) => 1 - (1 - t) ** 3;
export function between(from, to, t) {
  if (t >= 1 || !from) return to;
  const k = ease(Math.max(0, t));
  const out = {};
  for (const [id, b] of Object.entries(to)) {
    const a = from[id];
    out[id] = a ? { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k } : b;
  }
  return out;
}

// One line's path. Orqestra to a family: an orthogonal rail with rounded corners. A family in the first row drops
// through the gap in the second row before it bends. Everything else: a soft curve down.
function pathBetween(a, b, pos, kinds, fam, row2, rail, via = null) {
  const pa = pos[a], pb = pos[b];
  if (!pa || !pb) return null;
  const r = 10;
  const ka = kinds[a], kb = kinds[b];
  const f = (n) => Math.round(n * 10) / 10;
  if (ka === 'orq' && kb === 'fam') {
    const y1 = pa.y + half('orq'), top = pb.y - half('fam');
    if (Math.abs(pb.x - pa.x) < 1) return `M ${f(pa.x)} ${f(y1)} V ${f(top)}`;
    const s = Math.sign(pb.x - pa.x);
    return `M ${f(pa.x)} ${f(y1)} V ${rail - r} Q ${f(pa.x)} ${rail} ${f(pa.x + s * r)} ${rail} H ${f(pb.x - s * r)} Q ${f(pb.x)} ${rail} ${f(pb.x)} ${rail + r} V ${f(top)}`;
  }
  const y1 = pa.y + half(ka), y2 = pb.y - half(kb);
  const famRow = ka === 'fam' ? fam[a.slice(4)]?.row : null;
  const y0 = famRow != null && famRow % 2 === 0 && pb.y > row2 ? row2 + 30 : y1;
  if (via) {
    // Down to the gap beside the target's column (on the side of the line's source), down that gap, then in above
    // the target through the space between the rows.
    const side = pa.x < pb.x - 0.5 ? -1 : 1;
    const gx = pb.x + side * via.gutter;
    const laneY = pb.y - via.up - half(kb) - 18;
    const hook = y2 - 16;
    const mm = (y0 + laneY) / 2;
    const r = 8;
    const in1 = -side;
    return `M ${f(pa.x)} ${f(y1)} V ${f(y0)} C ${f(pa.x)} ${f(mm)}, ${f(gx)} ${f(mm)}, ${f(gx)} ${f(laneY)} V ${f(hook - r)} Q ${f(gx)} ${f(hook)} ${f(gx + in1 * r)} ${f(hook)} H ${f(pb.x - in1 * r)} Q ${f(pb.x)} ${f(hook)} ${f(pb.x)} ${f(hook + r)} V ${f(y2)}`;
  }
  const m = (y0 + y2) / 2;
  return `M ${f(pa.x)} ${f(y1)} V ${f(y0)} C ${f(pa.x)} ${f(m)}, ${f(pb.x)} ${f(m)}, ${f(pb.x)} ${f(y2)}`;
}

// ---- lights --------------------------------------------------------------------------------------------------------

// How long a light runs after a one-off event (a message reaching Orqestra, work handed to a model, a delegation).
export const LIGHT_MS = 3200;

// The lights that run now, each along a line the layout drew, only for real events: the person's message reaching
// Orqestra, work handed to a model (Orqestra → family → box) or to a sub-agent, a product being written by its maker,
// and a review of a product (gold). [{ id, d, tone: 'v' | 'g' }]
export function treeLights(tree, layout, now = Date.now()) {
  const out = [];
  const edge = (from, to) => layout.edges.find((e) => e.from === from && e.to === to);
  const light = (from, to, tone) => { const e = edge(from, to); if (e && !out.some((l) => l.id === e.id)) out.push({ id: e.id, d: e.d, tone }); };
  const fresh = (t) => Number.isFinite(t) && t > 0 && now - t >= 0 && now - t < LIGHT_MS;
  if (fresh(tree.orq.askedAt)) {
    const you = tree.people.find((p) => p.you);
    if (you) light(you.id, 'orq', 'g');
  }
  for (const w of tree.work || []) {
    if (w.state === 'past' || !fresh(w.since)) continue;
    if (w.parent) light(w.parent, w.id, 'v');
    else { light('orq', `fam:${w.family}`, 'v'); light(`fam:${w.family}`, w.id, w.state === 'review' ? 'g' : 'v'); }
  }
  for (const p of tree.products || []) {
    if (p.building && p.makerShown && tree.work.some((w) => w.id === p.maker && w.state === 'work')) light(p.maker, p.id, 'g');
    for (const r of p.reviewedBy) if (tree.work.some((w) => w.id === r && w.state === 'review')) light(r, p.id, 'g');
  }
  return out;
}

// Whether any light depends on the clock now (so the view only ticks while one runs).
export function lightsPending(tree, now = Date.now()) {
  const soon = (t) => Number.isFinite(t) && t > 0 && now - t < LIGHT_MS;
  return soon(tree.orq.askedAt) || (tree.work || []).some((w) => w.state !== 'past' && soon(w.since));
}

// ---- working together from the tree (phase 4) -----------------------------------------------------------------------

export const MESSAGE_MAX = 4000;
export const TASK_TITLE_MAX = 200;

// What a click on a box lets the person do, from what really exists: the team chat and the shared checklist (a shared
// project), a direct request to a team agent (the team runner), the chat (Orqestra's own agents), and the product
// preview. ctx: { shared, canAsk(agentId) }. Each action: { id, label, hint, kind: 'compose' | 'button' }.
export function actionsFor(item, ctx = {}) {
  if (!item) return [];
  const shared = Boolean(ctx.shared);
  if (item.kind === 'person') {
    if (!shared) return [];
    const p = item.data;
    const name = p.you ? 'yourself' : p.name;
    return [
      ...(p.you ? [] : [{ id: 'message', kind: 'compose', label: `Message ${p.name}`, hint: `Goes to the group chat, addressed to ${p.name}.`, placeholder: `Write to ${p.name}…`, max: MESSAGE_MAX }]),
      { id: 'task', kind: 'compose', label: p.you ? 'Give yourself a task' : `Give ${p.name} a task`, hint: `Added to the shared tasks with ${name} as holder.`, placeholder: 'What should be done?', max: TASK_TITLE_MAX },
    ];
  }
  if (item.kind === 'agent') {
    const w = item.data;
    const name = w.agentName || w.name;
    if (w.source === 'partner') {
      if (!shared) return [];
      const owner = ctx.personName?.(w.userId) || 'the teammate';
      return [{ id: 'message', kind: 'compose', label: `Message ${owner} about it`, hint: `${name} runs on ${owner}'s computer; the message goes to the group chat.`, placeholder: `Write to ${owner}…`, max: MESSAGE_MAX }];
    }
    if (w.source === 'run' && w.agentId && ctx.canAsk?.(w.agentId)) {
      return [{ id: 'ask', kind: 'compose', label: `Ask ${name}`, hint: `A direct request: ${name} works on it alone, on its own model.`, placeholder: `What should ${name} do?`, max: MESSAGE_MAX }];
    }
    return [{ id: 'chat', kind: 'button', label: 'Write to it in the chat', hint: 'Starts a message in the chat addressed to it. Orqestra reads it and decides who answers.' }];
  }
  if (item.kind === 'prod') return [{ id: 'open', kind: 'button', label: 'Open', hint: '' }];
  if (item.kind === 'gh') return item.data.url ? [{ id: 'github', kind: 'button', label: item.data.state === 'pr' ? 'Open the pull request' : 'Open on GitHub', hint: '' }] : [];
  return [];
}

// The start of a chat message addressed to an agent: "To Writer 1 (GPT-6.1 Sol): ".
export function chatAddress(w) {
  const name = String(w?.agentName || w?.name || 'the agent').replace(/\s+/g, ' ').trim().slice(0, 60);
  const model = w?.agentName && w.name && w.name !== w.agentName ? ` (${w.name})` : '';
  return `To ${name}${model}: `;
}

// A group chat message addressed to a person, optionally about one of their agents' tasks. null when nothing to send.
export function addressed(name, text, about = null) {
  const body = String(text || '').trim();
  if (!body) return null;
  const head = `@${String(name || '').replace(/\s+/g, ' ').trim() || 'teammate'}${about ? ` (about “${String(about).slice(0, 120)}”)` : ''}`;
  const out = `${head} ${body}`;
  return out.length > MESSAGE_MAX ? null : out;
}

// A task title for the shared checklist: one line, trimmed. null when empty or too long.
export function taskTitle(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t && t.length <= TASK_TITLE_MAX ? t : null;
}
