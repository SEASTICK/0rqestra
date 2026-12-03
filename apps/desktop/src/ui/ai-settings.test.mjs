import { describe, expect, it } from 'vitest';
import { AI_SETTINGS_KEY, cleanAISettings, forTeam, readAISettings, saveAISettings, toggleAI, usageSummary } from './ai-settings.mjs';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

describe('AI settings', () => {
  it('defaults to every AI on and Balanced, and keeps only known values', () => {
    expect(readAISettings(memory())).toEqual({ off: [], mode: 'balanced' });
    expect(cleanAISettings({ off: ['kimi', 'kimi', 'evil', 3], mode: 'turbo' })).toEqual({ off: ['kimi'], mode: 'balanced' });
  });
  it('saves and reads back, and survives storage that throws', () => {
    const s = memory();
    expect(saveAISettings(s, { off: ['copilot'], mode: 'economy' })).toBe(true);
    expect(JSON.parse(s.getItem(AI_SETTINGS_KEY))).toEqual({ off: ['copilot'], mode: 'economy' });
    expect(readAISettings(s)).toEqual({ off: ['copilot'], mode: 'economy' });
    const broken = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
    expect(readAISettings(broken)).toEqual({ off: [], mode: 'balanced' });
    expect(saveAISettings(broken, {})).toBe(false);
  });
  it('switches an AI off and on for the team only', () => {
    let s = toggleAI({ off: [], mode: 'balanced' }, 'kimi', false);
    expect(s.off).toEqual(['kimi']);
    expect(forTeam([{ provider: 'claude' }, { provider: 'kimi' }], s).map((x) => x.provider)).toEqual(['claude']);
    s = toggleAI(s, 'kimi', true);
    expect(s.off).toEqual([]);
  });
});

describe('usageSummary', () => {
  const dec = new Date(2026, 11, 3).getTime();
  const nov = new Date(2026, 10, 20).getTime();
  const run = (startedAt, entries) => ({ kind: 'team', run: { startedAt, usageEntries: entries } });
  const e = (tool, i, o) => ({ tool, inputTokens: i, outputTokens: o });
  const projects = [
    { id: 'p1', name: 'App', chatId: 'c0', messages: [run(dec, [e('codex', 100, 10), e('claude', 50, 5), e('codex', null, null)]), { kind: 'assistant', status: 'done', startedAt: dec, provider: 'claude', usage: { inputTokens: 7, outputTokens: 3 } }], chats: [{ id: 'c0' }, { id: 'c1', messages: [run(dec, [e('gemini', 1, 1)])] }] },
    { id: 'p2', name: 'Old', messages: [run(nov, [e('codex', 999, 999)])] },
  ];
  const sum = usageSummary(projects, dec);
  it('counts this month only, from team runs and chat answers in every chat', () => {
    expect(sum.calls).toBe(5);
    expect(sum.teamCalls).toBe(4);
    expect(sum.chatCalls).toBe(1);
    expect(sum.projects).toEqual([{ id: 'p1', name: 'App', calls: 5 }]);
  });
  it('adds only reported tokens and says how many were not reported', () => {
    expect(sum.inputTokens).toBe(158);
    expect(sum.outputTokens).toBe(19);
    expect(sum.unreported).toBe(1);
  });
  it('splits the work per AI, largest first', () => {
    expect(sum.tools.map((t) => [t.tool, t.calls])).toEqual([['codex', 2], ['claude', 2], ['gemini', 1]]);
    expect(sum.tools[0].share).toBeCloseTo(0.4);
  });
  it('is empty without anything this month', () => {
    expect(usageSummary([], dec)).toMatchObject({ calls: 0, tools: [], projects: [] });
  });
});
