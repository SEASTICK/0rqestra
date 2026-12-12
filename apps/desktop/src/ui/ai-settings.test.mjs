import { describe, expect, it } from 'vitest';
import { AI_SETTINGS_KEY, cleanAISettings, dollars, forTeam, orqestraAIView, planOffers, readAISettings, saveAISettings, subscriptionNote, toggleAI, usageSummary } from './ai-settings.mjs';
import { modelLabel } from './reply-facts.mjs';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

describe('AI settings', () => {
  it('defaults to every AI on and Balanced, and keeps only known values', () => {
    expect(readAISettings(memory())).toEqual({ off: [], offModels: [], mode: 'balanced', teamSize: 'auto', noRetention: false });
    expect(cleanAISettings({ off: ['kimi', 'kimi', 'evil', 3], mode: 'turbo' })).toEqual({ off: ['kimi'], offModels: [], mode: 'balanced', teamSize: 'auto', noRetention: false });
  });
  it('saves and reads back, and survives storage that throws', () => {
    const s = memory();
    expect(saveAISettings(s, { off: ['copilot'], mode: 'economy', teamSize: 'auto', noRetention: false })).toBe(true);
    expect(JSON.parse(s.getItem(AI_SETTINGS_KEY))).toEqual({ off: ['copilot'], offModels: [], mode: 'economy', teamSize: 'auto', noRetention: false });
    expect(readAISettings(s)).toEqual({ off: ['copilot'], offModels: [], mode: 'economy', teamSize: 'auto', noRetention: false });
    const broken = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
    expect(readAISettings(broken)).toEqual({ off: [], offModels: [], mode: 'balanced', teamSize: 'auto', noRetention: false });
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
  it('adds what Orqestra AI reported it charged, and never makes a cost up for an answer without one', () => {
    const own = usageSummary([{ id: 'p', name: 'P', messages: [run(dec, [{ tool: 'orqestra-ai', inputTokens: 10, outputTokens: 2, costMicros: 1234 }, { tool: 'orqestra-ai', inputTokens: 5, outputTokens: 1, costMicros: 66 }]), { kind: 'assistant', status: 'done', startedAt: dec, provider: 'orqestra-ai', usage: { inputTokens: 1, outputTokens: 1, chargedMicros: 700 } }, { kind: 'assistant', status: 'done', startedAt: dec, provider: 'conn_x', usage: { inputTokens: 1, outputTokens: 1 } }] }], dec);
    expect(own.chargedMicros).toBe(2000);
    expect(own.charged).toBe(3);
    expect(own.calls).toBe(4);
    expect(sum.chargedMicros).toBe(0);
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

describe('Orqestra AI card', () => {
  it('shows dollars from micro-dollars, and a tiny amount is not shown as nothing', () => {
    expect(dollars(1_000_000)).toBe('$1.00');
    expect(dollars(0)).toBe('$0.00');
    expect(dollars(42)).toBe('under $0.01');
    expect(dollars(19_999_958)).toBe('$20.00');
  });
  it('shows the state with no numbers until it is on and the credits are read', () => {
    for (const state of ['off', 'no_backend', 'signed_out', 'not_enabled', 'unreachable', 'checking', 'nonsense']) {
      const v = orqestraAIView({ state, billing: { plan: 'free', balanceMicros: 5 } });
      expect(v.credits).toBeNull();
      expect(v.text.length).toBeGreaterThan(10);
    }
    expect(orqestraAIView({ state: 'signed_out' }).pill).toBe('Sign in');
    expect(orqestraAIView({ state: 'ready', billing: null, models: ['claude-x'] })).toMatchObject({ pill: 'On', credits: null, note: expect.stringContaining('could not be read'), models: ['claude-x'] });
  });
  it('shows what is left, what was used and per model, from the server', () => {
    const v = orqestraAIView({ state: 'ready', models: ['claude-x'], billing: { plan: 'free', planMicros: 1_000_000, balanceMicros: 250_000, spentMicros: 750_000, budgetMicros: null, periodStart: '2026-12-01', paymentsMode: 'test', models: [{ provider: 'anthropic', model: 'claude-x', requests: 3, inputTokens: 1200, outputTokens: 300, chargedMicros: 750_000 }] } });
    expect(v.credits).toEqual({ plan: 'Free', left: '$0.25', of: '$1.00', used: '$0.75', periodStart: '2026-12-01', share: 0.25, budget: null, test: true, models: [{ provider: 'anthropic', model: 'claude-x', requests: 3, inputTokens: 1200, outputTokens: 300, charged: '$0.75' }] });
  });
});

import { modelChoices, toggleModel } from './ai-settings.mjs';
import { familyOf } from './project-tree.mjs';

describe('Settings → AI: models switched on and off', () => {
  const base = cleanAISettings({});
  const statuses = [
    { provider: 'orqestra-ai', name: 'Orqestra AI', signedIn: true, models: [{ id: 'claude-sonnet-5-5' }, { id: 'gpt-6.2-sol' }] },
    { provider: 'codex', name: 'Codex', signedIn: true, models: [] },
    { provider: 'kimi', name: 'Kimi', signedIn: false, models: [{ id: 'kimi-k3' }] },
  ];
  it('keeps switched-off models by id, without duplicates or junk', () => {
    expect(cleanAISettings({ offModels: ['gpt-6.2-sol', 'gpt-6.2-sol', 'bad id', 7] }).offModels).toEqual(['gpt-6.2-sol']);
    const off = toggleModel(base, 'gpt-6.2-sol', false);
    expect(off.offModels).toEqual(['gpt-6.2-sol']);
    expect(toggleModel(off, 'gpt-6.2-sol', true).offModels).toEqual([]);
  });
  it('leaves switched-off models out of the team and the tree, and drops a tool with none left', () => {
    const off = toggleModel(base, 'gpt-6.2-sol', false);
    expect(forTeam(statuses, off)[0].models.map((m) => m.id)).toEqual(['claude-sonnet-5-5']);
    const none = toggleModel(off, 'claude-sonnet-5-5', false);
    expect(forTeam(statuses, none).map((s) => s.provider)).toEqual(['codex', 'kimi']);
    // A tool that lists no models is never dropped by a model switch.
    expect(forTeam(statuses, none).find((s) => s.provider === 'codex')).toBe(statuses[1]);
  });
  it('lists every usable model once, with its company and whether it is on, including ones main switched off', () => {
    const listed = [{ id: 'claude-sonnet-5-5', allowed: true }, { id: 'gpt-6.2-sol', allowed: false }, { id: 'deepseek-v4', allowed: true }];
    const rows = modelChoices(statuses, listed, toggleModel(base, 'gpt-6.2-sol', false), familyOf);
    expect(rows.map((r) => [r.id, r.family, r.on])).toEqual([['claude-sonnet-5-5', 'claude', true], ['gpt-6.2-sol', 'openai', false], ['deepseek-v4', 'deepseek', true]]);
    // Signed-out tools and tools switched off are not listed.
    expect(modelChoices(statuses, [], base, familyOf).map((r) => r.id)).toEqual(['claude-sonnet-5-5', 'gpt-6.2-sol']);
    expect(modelChoices(statuses, null, cleanAISettings({ off: ['kimi'] }), familyOf).some((r) => r.id === 'kimi-k3')).toBe(false);
  });
});

describe("team size for a run (step 4)", () => {
  it("keeps auto, solo or team, and anything else becomes auto", () => {
    expect(cleanAISettings({ teamSize: 'solo' }).teamSize).toBe('solo');
    expect(cleanAISettings({ teamSize: 'team' }).teamSize).toBe('team');
    expect(cleanAISettings({ teamSize: 'huge' }).teamSize).toBe('auto');
  });
});

describe('data rules: no mandatory retention', () => {
  it('is kept as a plain yes or no, off by default', () => {
    expect(cleanAISettings({}).noRetention).toBe(false);
    expect(cleanAISettings({ noRetention: true }).noRetention).toBe(true);
    expect(cleanAISettings({ noRetention: 'yes' }).noRetention).toBe(false);
  });
  it('shows what a model keeps, and turns it off with the reason when the rules forbid it', () => {
    const listed = [{ id: 'claude-sonnet-5-5', allowed: true }, { id: 'claude-fable-5-2', allowed: true, retentionDays: 30 }];
    const open = modelChoices([], listed, cleanAISettings({}), familyOf);
    expect(open.map((r) => [r.id, r.family, r.on, r.source])).toEqual([['claude-sonnet-5-5', 'claude', true, 'Orqestra AI'], ['claude-fable-5-2', 'claude', true, 'Orqestra AI · Keeps requests 30 days']]);
    const ruled = modelChoices([], listed, cleanAISettings({ noRetention: true }), familyOf);
    expect(ruled.find((r) => r.id === 'claude-fable-5-2')).toMatchObject({ on: false, blocked: true });
    expect(ruled.find((r) => r.id === 'claude-sonnet-5-5')).toMatchObject({ on: true });
    expect(modelLabel('claude-fable-5-2')).toBe('Claude Fable 5.2');
  });
});

describe('plans and subscription (Stripe test mode)', () => {
  const plans = [
    { id: 'free', name: 'Free', monthlyMicros: 1_000_000, priceMonthCents: 0, priceYearCents: 0, currency: 'usd', checkout: false },
    { id: 'pro', name: 'Pro', monthlyMicros: 20_000_000, priceMonthCents: 2000, priceYearCents: 20000, currency: 'usd', checkout: true },
    { id: 'max', name: 'Max', monthlyMicros: 100_000_000, priceMonthCents: 10000, priceYearCents: null, currency: 'usd', checkout: false },
  ];
  it('offers Upgrade without a subscription, and the portal with one', () => {
    const free = planOffers({ plan: 'free', plans, subscription: null });
    expect(free.map((p) => [p.id, p.action, p.label, p.price])).toEqual([['free', null, 'Current plan', 'Free'], ['pro', 'checkout', 'Upgrade to Pro', '$20'], ['max', null, 'Not available yet', '$100']]);
    expect(free[1].credits).toBe('$20.00 of AI credits a month');
    expect(planOffers({ plan: 'free', plans }, 'year')[1]).toMatchObject({ price: '$200', per: 'a year' });
    const pro = planOffers({ plan: 'pro', plans, subscription: { plan: 'pro', status: 'active' } });
    expect(pro.map((p) => [p.id, p.action, p.label])).toEqual([['free', 'portal', 'Cancel in Manage subscription'], ['pro', null, 'Current plan'], ['max', 'portal', 'Change plan']]);
    expect(planOffers(null)).toEqual([]);
  });
  it('says what is happening with the subscription', () => {
    expect(subscriptionNote({ subscription: { plan: 'pro', status: 'past_due' } }).text).toMatch(/payment did not go through/);
    expect(subscriptionNote({ subscription: { plan: 'pro', status: 'active', cancelAtPeriodEnd: true, periodEnd: '2027-01-11T00:00:00Z' } }).text).toMatch(/^Pro ends on January 1[01], 2027/);
    expect(subscriptionNote({ subscription: { plan: 'max', status: 'active', interval: 'year', periodEnd: '' } }).text).toBe('Max, paid yearly.');
    expect(subscriptionNote({ subscription: { plan: 'pro', status: 'canceled' } }).text).toMatch(/ended/);
    expect(subscriptionNote({})).toBeNull();
  });
});

describe('freeHoldNote', () => {
  it('explains held Free credits in plain words and stays quiet otherwise', async () => {
    const { freeHoldNote } = await import('./ai-settings.mjs');
    expect(freeHoldNote({ plan: 'free', freeHold: 'unconfirmed' }).text).toMatch(/Confirm your email/);
    expect(freeHoldNote({ plan: 'free', freeHold: 'something_new' }).text).toMatch(/paused/);
    expect(freeHoldNote({ plan: 'pro', freeHold: 'duplicate' })).toBeNull();
    expect(freeHoldNote({ plan: 'free', freeHold: null })).toBeNull();
    expect(freeHoldNote(null)).toBeNull();
  });
});
