// The AI view of the team tree: the Manager on top, one box per AI (Claude Code, Codex, ...) under it, and each
// agent's role box (Builder, Architect, ...) under the AI it runs on. While a team works, "arms" show who works with
// whom right now: an AI's arm to its own role box while that agent works, and an arm from a reviewer's AI to the
// work it reviews. An arm goes away again when that work is done, so only the collaboration happening now shows.
// Pure, so it is unit-tested; the positions are only for this view and are never saved on the tree.

import { TOOL_NAMES, isRealAgent } from './live-chat.mjs';
import { LAYOUT } from './tree-layout.mjs';

export const AI_BOX_HEIGHT = 92;
const ORDER = ['claude', 'codex', 'gemini', 'copilot', 'kimi'];
const rank = (tool) => (ORDER.includes(tool) ? ORDER.indexOf(tool) : ORDER.length);
const byPriority = (a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0) || String(a.name).localeCompare(String(b.name));

export const aiBoxId = (tool) => `ai:${tool}`;

// The AI an agent runs on: its tool, or for the extra review panel ("panel-claude") the AI in its name.
function toolOf(graph, agentId) {
  const node = (graph?.nodes || []).find((n) => n.id === agentId);
  if (node) return isRealAgent(node) && node.agent.tool !== 'auto' ? node.agent.tool : null;
  const panel = /^panel-([a-z]+)$/.exec(String(agentId || ''));
  return panel ? panel[1] : null;
}

// The AIs in the tree with the agents on each, in a fixed order. Agents without an AI have no AI box.
export function aiGroups(graph) {
  const groups = new Map();
  for (const n of [...(graph?.nodes || [])].sort(byPriority)) {
    if (n.role === 'Manager') continue;
    const tool = toolOf(graph, n.id);
    const key = tool || '';
    if (!groups.has(key)) groups.set(key, { tool, name: tool ? TOOL_NAMES[tool] || n.provider || tool : null, nodes: [] });
    groups.get(key).nodes.push(n);
  }
  return [...groups.values()].sort((a, b) => (a.tool ? 0 : 1) - (b.tool ? 0 : 1) || rank(a.tool) - rank(b.tool) || String(a.tool).localeCompare(String(b.tool)));
}

// Where everything goes: the Manager, then a row of AI boxes, then a row of role boxes, each AI box centred over
// its own agents. Agents without an AI sit at the end of the role row and hang from the Manager directly.
export function aiLayout(graph, layout = LAYOUT) {
  const nodes = graph?.nodes || [];
  if (!nodes.length) return { positions: {}, boxes: [], links: [] };
  const step = layout.width + layout.gapX;
  const groups = aiGroups(graph);
  const slots = groups.reduce((sum, g) => sum + g.nodes.length, 0);
  const managers = nodes.filter((n) => n.role === 'Manager');
  const width = Math.max(slots, managers.length, 1);
  const aiY = layout.top + layout.height + layout.gapY;
  const roleY = aiY + AI_BOX_HEIGHT + layout.gapY;
  const positions = {};
  managers.forEach((m, i) => { positions[m.id] = { x: Math.round(layout.left + ((width - managers.length) * step) / 2 + i * step), y: layout.top }; });
  const boxes = [];
  const links = [];
  const manager = managers[0];
  let slot = (width - slots) / 2;
  for (const g of groups) {
    const first = slot;
    for (const n of g.nodes) { positions[n.id] = { x: Math.round(layout.left + slot * step), y: roleY }; slot += 1; }
    if (g.tool) {
      const id = aiBoxId(g.tool);
      const centre = first + (g.nodes.length - 1) / 2;
      boxes.push({ id, tool: g.tool, name: g.name, agentIds: g.nodes.map((n) => n.id), x: Math.round(layout.left + centre * step), y: aiY });
      if (manager) links.push({ id: `${manager.id}>${id}`, from: manager.id, to: id, kind: 'lead' });
      for (const n of g.nodes) links.push({ id: `${id}>${n.id}`, from: id, to: n.id, kind: 'home' });
    } else if (manager) {
      for (const n of g.nodes) links.push({ id: `${manager.id}>${n.id}`, from: manager.id, to: n.id, kind: 'lead' });
    }
  }
  return { positions, boxes, links };
}

// The arms right now: an AI to its agent while that agent works on a task, and a reviewer's AI to the work it reviews
// (the author's role box). Several reviewers of one AI on the same work make one arm. Empty when nothing runs.
const WORKING = new Set(['working', 'waiting_context']);
export function aiArms(graph, run) {
  if (!run || run.status !== 'running') return [];
  const arms = new Map();
  const add = (arm) => { if (!arms.has(arm.id)) arms.set(arm.id, arm); };
  const tasks = run.tasks || [];
  for (const t of tasks) {
    if (!WORKING.has(t.status) || !t.agentId) continue;
    const tool = toolOf(graph, t.agentId);
    if (tool) add({ id: `work:${aiBoxId(tool)}>${t.agentId}`, from: aiBoxId(tool), to: t.agentId, kind: 'work', task: t.title });
  }
  for (const o of run.outputs || []) {
    if (o.done || o.kind !== 'review') continue;
    const task = tasks.find((t) => t.id === o.taskId);
    if (!task || task.status !== 'reviewing' || !task.agentId) continue;
    const tool = toolOf(graph, o.agentId);
    if (!tool || !(graph?.nodes || []).some((n) => n.id === task.agentId)) continue;
    add({ id: `review:${aiBoxId(tool)}>${task.agentId}`, from: aiBoxId(tool), to: task.agentId, kind: 'review', task: task.title, cross: toolOf(graph, task.agentId) !== tool });
  }
  return [...arms.values()];
}

// How many of each AI's agents are busy right now, for the AI box ("2 working").
export function aiBusy(arms) {
  const out = {};
  for (const a of arms) out[a.from] = (out[a.from] || 0) + 1;
  return out;
}

// Whether the AI view has anything to show: at least one agent on an AI besides the Manager.
export const hasAIView = (graph) => aiGroups(graph).some((g) => g.tool);
