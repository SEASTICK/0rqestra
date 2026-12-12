// Saved agents and per-project model switches in the chat's "Who answers" menu (LiveChat.jsx ChatTargetPicker).
// The rules for what is off live in main/model-switches.ts, shared with the chat's Auto and the team engine.
import { allModelsOff, isModelOff, switchModel } from '../main/model-switches.ts';

const AI_SHORT = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', kimi: 'Kimi' };
const isManager = (role) => /manager/i.test(String(role || ''));

// The AI's short name ("Claude") and a model's short name ("Haiku") for one-line notes.
export function aiName(provider, statuses = []) {
  return AI_SHORT[provider] || (statuses || []).find((s) => s.provider === provider)?.name || String(provider || 'This AI');
}
export function modelName(provider, model, statuses = []) {
  const status = (statuses || []).find((s) => s.provider === provider);
  const label = status?.models?.find((m) => m.id === model)?.label || String(model || '');
  const ai = aiName(provider, statuses);
  const short = label.startsWith(`${ai} `) ? label.slice(ai.length + 1) : label;
  return short.charAt(0).toUpperCase() + short.slice(1);
}

// The note for an agent whose model is turned off here, or null.
export function agentWarning(profile, statuses, off) {
  const a = profile?.agent;
  if (!a || a.tool === 'auto' || !isModelOff(off, a.tool, a.model)) return null;
  return `${modelName(a.tool, a.model, statuses)} is turned off in this project. Using ${aiName(a.tool, statuses)} Auto instead.`;
}

// What a saved agent answers with in this project: its AI, model and effort, or its AI's Auto when its model is off
// (the saved agent itself is not changed). Agents on Auto answer with the top Auto.
export function agentChatTarget(profile, statuses, off) {
  const a = profile.agent;
  const who = { agentKey: profile.id, agentName: profile.name, agentRole: profile.role, agentTool: a.tool };
  if (a.tool === 'auto') return { provider: 'auto', model: 'auto', effort: null, ...who };
  const warning = agentWarning(profile, statuses, off);
  if (warning) return { provider: a.tool, model: 'auto', effort: null, ...who, warning };
  return { provider: a.tool, model: a.model && a.model !== 'default' ? a.model : 'auto', effort: a.model ? a.effort ?? null : null, ...who };
}

// The saved agents for the menu: under the top Auto the agents set to Auto, and under each AI's models the agents that
// run on it (in the group that has the agent's model). Managers, agents with no AI and agents on an AI that is not
// connected are not listed.
export function pickerAgents(profiles, groups, statuses, off) {
  const auto = [];
  const byGroup = {};
  const sorted = [...(profiles || [])].filter((p) => p && p.id && p.name && !isManager(p.role) && p.agent && p.agent.tool).sort((x, y) => String(x.name).localeCompare(String(y.name)));
  for (const p of sorted) {
    const target = agentChatTarget(p, statuses, off);
    const model = p.agent.tool === 'auto' ? 'Auto' : p.agent.model && p.agent.model !== 'default' && p.agent.model !== 'auto' ? modelName(p.agent.tool, p.agent.model, statuses) : 'Auto';
    const row = { key: p.id, name: p.name, role: p.role, line: [p.role, model].filter(Boolean).join(' · '), target, warning: target.warning || null };
    if (p.agent.tool === 'auto') { auto.push(row); continue; }
    const mine = (groups || []).filter((g) => g.provider === p.agent.tool);
    const group = mine.find((g) => g.models.some((m) => m.id === p.agent.model)) || mine[0];
    if (!group) continue;
    (byGroup[group.key] ||= []).push(row);
  }
  return { auto, byGroup };
}

// The chat's saved agent choice (kept on the project as { key, name, tool }) as it stands now: the agent's target, or,
// when the agent was deleted, that AI's Auto with a one-line note.
export function chatAgentChoice(choice, profiles, statuses, off) {
  if (!choice || !choice.key) return null;
  const profile = (profiles || []).find((p) => p.id === choice.key);
  if (profile && profile.agent && profile.agent.tool) return { target: agentChatTarget(profile, statuses, off), note: null };
  const tool = choice.tool && choice.tool !== 'auto' ? choice.tool : 'auto';
  return {
    target: { provider: tool, model: 'auto', effort: null },
    note: `${choice.name || 'The chosen agent'} was deleted, so ${tool === 'auto' ? 'Auto' : `${aiName(tool, statuses)} Auto`} answers in this chat.`,
  };
}

// Turning a model on or off: the new setting, and when it would turn off an AI's last model, the question to ask first.
export function modelSwitch(off, provider, models, model, on, statuses = []) {
  const next = switchModel(off, provider, model, on);
  const ai = aiName(provider, statuses);
  const ask = !on && allModelsOff(next, provider, models || [])
    ? `${modelName(provider, model, statuses)} is the last ${ai} model that is on. With it off, ${ai} can't be used in this project. Turn it off?`
    : null;
  return { next, ask };
}

// After a switch: the chat's own choice, moved to that AI's Auto when its model was just turned off (with a one-line note).
export function targetAfterSwitch(target, off, statuses = []) {
  if (!target || !isModelOff(off, target.provider, target.model)) return { target, note: null };
  return {
    target: { ...target, model: 'auto', effort: null },
    note: `${modelName(target.provider, target.model, statuses)} is turned off in this project, so this chat now uses ${aiName(target.provider, statuses)} Auto.`,
  };
}

export { isModelOff };
