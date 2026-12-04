// The AI view of the team tree: the Manager on top, a row with every AI that can work (Claude Code, Codex, ...),
// and a row with the agents' jobs (Builder, Architect, Code Reviewer, ...). No AI owns a job: in a team run every
// signed-in AI works for every role (the run's AI pool), and the AI is chosen when the work starts. So the arms
// between an AI and a job are only there while that AI does that work, and move as the work moves:
// - an arm from an AI to a job while the AI does that job's work (writing, or reviewing as the reviewer);
// - a dotted arm from an AI to the job whose work it reviews.
// Pure, so it is unit-tested; the positions are only for this view and are never saved on the tree.

import { TOOL_NAMES, isConnectionId, isRealAgent } from './live-chat.mjs';
import { LAYOUT } from './tree-layout.mjs';

export const AI_BOX_HEIGHT = 92;
const ORDER = ['claude', 'codex', 'gemini', 'copilot', 'kimi'];
const rank = (tool) => (ORDER.includes(tool) ? ORDER.indexOf(tool) : ORDER.length);
const byPriority = (a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0) || String(a.role).localeCompare(String(b.role)) || String(a.name).localeCompare(String(b.name));

export const aiBoxId = (tool) => `ai:${tool}`;
const isConnection = (tool) => isConnectionId(tool) || !ORDER.includes(tool);

// The AI an agent's own setting names, or for the extra review panel ("panel-claude") the AI in its name.
function ownTool(graph, agentId) {
  const node = (graph?.nodes || []).find((n) => n.id === agentId);
  if (node) return isRealAgent(node) && node.agent.tool !== 'auto' ? node.agent.tool : null;
  const panel = /^panel-([a-z]+)$/.exec(String(agentId || ''));
  return panel ? panel[1] : null;
}

// The AIs to show: every AI that can work (`tools`, the signed-in ones, in the app's order), and an AI an agent is
// tied to that is not among them (an Add AI connection, which stays with its agent). With none signed in, the AIs the
// agents are set to.
export function aiList(graph, tools = []) {
  const out = new Map();
  for (const t of tools) if (t?.provider && !out.has(t.provider)) out.set(t.provider, { tool: t.provider, name: TOOL_NAMES[t.provider] || t.name || t.provider });
  for (const n of graph?.nodes || []) {
    if (n.role === 'Manager') continue;
    const tool = ownTool(graph, n.id);
    // Before any AI is signed in, the AIs the agents are set to.
    if (tool && (isConnection(tool) || !tools.length) && !out.has(tool)) out.set(tool, { tool, name: TOOL_NAMES[tool] || n.provider || 'AI connection' });
  }
  return [...out.values()].sort((a, b) => rank(a.tool) - rank(b.tool));
}

// Whether the agent always works on its own AI (an Add AI connection) instead of any free AI.
export const tiedToOwnAI = (graph, node) => {
  const tool = ownTool(graph, node?.id);
  return Boolean(tool && isConnection(tool));
};

// Where everything goes: the Manager, then the row of AIs, then the row of jobs, each row centred.
export function aiLayout(graph, tools = [], layout = LAYOUT) {
  const nodes = graph?.nodes || [];
  if (!nodes.length) return { positions: {}, boxes: [], links: [] };
  const step = layout.width + layout.gapX;
  const ais = aiList(graph, tools);
  const jobs = nodes.filter((n) => n.role !== 'Manager').sort(byPriority);
  const managers = nodes.filter((n) => n.role === 'Manager');
  const width = Math.max(ais.length, jobs.length, managers.length, 1);
  const x = (i, count) => Math.round(layout.left + ((width - count) * step) / 2 + i * step);
  const aiY = layout.top + layout.height + layout.gapY;
  const jobY = aiY + AI_BOX_HEIGHT + layout.gapY + 40;
  const positions = {};
  managers.forEach((m, i) => { positions[m.id] = { x: x(i, managers.length), y: layout.top }; });
  jobs.forEach((n, i) => { positions[n.id] = { x: x(i, jobs.length), y: jobY }; });
  const boxes = ais.map((a, i) => ({ id: aiBoxId(a.tool), tool: a.tool, name: a.name, x: x(i, ais.length), y: aiY }));
  const manager = managers[0];
  const links = manager ? boxes.map((b) => ({ id: `${manager.id}>${b.id}`, from: manager.id, to: b.id, kind: 'lead' })) : [];
  return { positions, boxes, links };
}

// The arms right now, from the run's requests that are going on: which AI does which job's work, and which AI reviews
// which job's work. `busy` counts the requests going on per AI. Nothing when no run is going on.
const BUSY = new Set(['working', 'waiting_context', 'reviewing']);
export function aiActivity(graph, run) {
  const arms = new Map();
  const busy = {};
  const nowOn = {};
  if (!run || run.status !== 'running') return { arms: [], busy, nowOn };
  const inTree = (id) => (graph?.nodes || []).some((n) => n.id === id);
  const tasks = run.tasks || [];
  const add = (arm) => { if (!arms.has(arm.id)) arms.set(arm.id, arm); };
  for (const o of run.outputs || []) {
    if (o.done) continue;
    const task = tasks.find((t) => t.id === o.taskId);
    if (!task || !BUSY.has(task.status)) continue;
    const tool = o.tool || ownTool(graph, o.agentId);
    if (!tool) continue;
    const from = aiBoxId(tool);
    busy[from] = (busy[from] || 0) + 1;
    if (inTree(o.agentId)) {
      add({ id: `work:${from}>${o.agentId}`, from, to: o.agentId, kind: 'work', task: task.title, reviewing: o.kind === 'review' });
      nowOn[o.agentId] = tool;
    }
    // The author: whoever wrote the latest version (during a review the task names its reviewer).
    const author = o.kind === 'review' ? (run.outputs || []).filter((w) => w.taskId === o.taskId && w.kind === 'work').sort((a, b) => (b.attempt - a.attempt) || ((b.at || 0) - (a.at || 0)))[0]?.agentId : null;
    if (author && author !== o.agentId && inTree(author)) {
      add({ id: `review:${from}>${author}`, from, to: author, kind: 'review', task: task.title });
    }
  }
  return { arms: [...arms.values()], busy, nowOn };
}

// Whether the AI view has anything to show: an AI that can work, or an agent with an AI.
export const hasAIView = (graph, tools = []) => aiList(graph, tools).length > 0 || (graph?.nodes || []).some((n) => n.role !== 'Manager' && ownTool(graph, n.id));


// Produkterna hör till projektet även i AI-vyn: egna rader under AI:er och roller.
export function aiProducts(products, nodes, boxes = []) {
  const all = [...nodes, ...boxes];
  const center = all.length ? (Math.min(...all.map(n => n.x)) + Math.max(...all.map(n => n.x + 224))) / 2 : 112;
  const bottom = all.length ? Math.max(...nodes.map(n => n.y + 159), ...boxes.map(b => b.y + AI_BOX_HEIGHT)) : 0;
  const columns = Math.min(3, products.length);
  return products.map((p,i) => ({ ...p, x: center - 112 + ((i % columns) - (columns - 1) / 2) * 280, y: bottom + 72 + Math.floor(i / columns) * 230 }));
}
