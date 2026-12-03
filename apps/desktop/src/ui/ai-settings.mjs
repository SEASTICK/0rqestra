// AI & Billing: which of the person's AIs the team may use, how Orqestra chooses a model, and what was used.
// Kept in this window's storage (per app: Orqestra Dev and Orqestra each have their own). Every read and write is
// guarded: without storage the defaults apply.

export const AI_SETTINGS_KEY = 'orqestra-ai-settings';
export const ROUTING_MODES = [
  { id: 'economy', name: 'Economy', text: 'Light tasks on the cheapest model that can do them. A stronger model only when a task needs it.' },
  { id: 'balanced', name: 'Balanced', text: 'A light model for simple tasks, a strong one for planning, hard code and the final review.' },
  { id: 'performance', name: 'Performance', text: 'The strongest model for every task that writes or decides. Uses your limits faster.' },
];
export const DEFAULT_AI_SETTINGS = { off: [], mode: 'balanced' };
const TOOLS = ['claude', 'codex', 'gemini', 'copilot', 'kimi'];

export function cleanAISettings(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const off = Array.isArray(v.off) ? [...new Set(v.off.filter((t) => TOOLS.includes(t)))] : [];
  const mode = ROUTING_MODES.some((m) => m.id === v.mode) ? v.mode : DEFAULT_AI_SETTINGS.mode;
  return { off, mode };
}

export function readAISettings(storage) {
  try { return cleanAISettings(JSON.parse(storage?.getItem(AI_SETTINGS_KEY) || 'null')); } catch { return { ...DEFAULT_AI_SETTINGS }; }
}

export function saveAISettings(storage, settings) {
  try { storage?.setItem(AI_SETTINGS_KEY, JSON.stringify(cleanAISettings(settings))); return true; } catch { return false; }
}

export const toggleAI = (settings, tool, on) => cleanAISettings({ ...settings, off: on ? settings.off.filter((t) => t !== tool) : [...settings.off, tool] });

// The AI statuses a team run may use: the ones switched off here are left out (they stay usable in the chat).
export const forTeam = (statuses, settings) => (Array.isArray(statuses) ? statuses : []).filter((s) => !settings.off.includes(s?.provider));

// What was used in a month, from the app's own records: every team request (its usage ledger) and every chat
// answer. Tokens only where the AI reported them; nothing is estimated. `at` is the month (any date in it).
export function usageSummary(projects, at = Date.now()) {
  const d = new Date(at);
  const from = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const to = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  const inMonth = (t) => typeof t === 'number' && t >= from && t < to;
  const byTool = new Map();
  const byProject = [];
  let calls = 0, inputTokens = 0, outputTokens = 0, unreported = 0, teamCalls = 0, chatCalls = 0;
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
  return { from, calls, teamCalls, chatCalls, inputTokens, outputTokens, unreported, tools, projects: byProject.sort((a, b) => b.calls - a.calls) };
}
