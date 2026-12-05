import { describe, expect, it } from 'vitest';
import { chatFacts, effortLabel, modelLabel, runFacts, vendorOf } from './reply-facts.mjs';

const call = (over = {}) => ({ purpose: 'answer', provider: 'conn_orqestraai', model: 'gpt-6.2-sol', effort: 'medium', inputTokens: 800, outputTokens: 400, cachedInputTokens: 0, costMicros: 5600, elapsedMs: 9200, outcome: 'completed', ...over });

describe('model names, companies and levels', () => {
  it('names models the way people read them', () => {
    expect(modelLabel('gpt-6.2-sol')).toBe('GPT-6.2 Sol');
    expect(modelLabel('claude-sonnet-5-5')).toBe('Claude Sonnet 5.5');
    expect(modelLabel('gpt-6-luna')).toBe('GPT-6 Luna');
    expect(modelLabel('claude-haiku-5-5')).toBe('Claude Haiku 5.5');
    expect(modelLabel('default')).toBeNull();
    expect(modelLabel('weird model/name')).toBe('weird model/name');
  });
  it('finds the company from the model, else from the tool', () => {
    expect(vendorOf('claude-sonnet-5-5', 'conn_orqestraai')).toBe('anthropic');
    expect(vendorOf('gpt-6-luna', 'conn_orqestraai')).toBe('openai');
    expect(vendorOf('deepseek-v4', 'conn_x')).toBe('deepseek');
    expect(vendorOf(null, 'codex')).toBe('openai');
    expect(vendorOf(null, 'conn_orqestraai')).toBeNull();
  });
  it('writes levels in words', () => {
    expect(effortLabel('medium')).toBe('Medium');
    expect(effortLabel('xhigh')).toBe('X-high');
    expect(effortLabel('none')).toBe('Reasoning off');
    expect(effortLabel(null)).toBeNull();
  });
});

describe('a chat reply', () => {
  const route = { provider: 'conn_orqestraai', model: 'gpt-6.2-sol', modelName: 'GPT-6.2 Sol', effort: 'medium', complexity: 4, why: 'Hard derivation.', chosenBy: 'auto',
    check: { level: 4, why: 'multi-step derivation', model: 'gpt-6-luna', effort: 'none', costMicros: 90, inputTokens: 300, outputTokens: 12, elapsedMs: 800 } };

  it('one model: its name and level with its logo, and the quick check apart from the answer', () => {
    const f = chatFacts({ kind: 'assistant', status: 'done', route, calls: [call()], elapsedMs: 10_400, providerName: 'Orqestra AI' });
    expect(f.label).toEqual({ text: 'GPT-6.2 Sol · Medium', vendor: 'openai', multi: false });
    expect(f.sections.map((s) => s.title)).toEqual(['Assessed the complexity', 'Wrote the answer']);
    expect(f.sections[0].calls[0]).toMatchObject({ name: 'GPT-6 Luna', effort: 'Reasoning off', task: 'Rated the task 4/5: multi-step derivation' });
    expect(f.sections[0].calls[0].facts).toEqual(['312 tokens (300 in, 12 out)', '$0.00009', '0.8 s']);
    expect(f.sections[1].calls[0].facts).toEqual(['1,200 tokens (800 in, 400 out)', '$0.0056', '9.2 s']);
    expect(f.total).toEqual([{ label: 'Tokens', value: '1,512' }, { label: 'Cost', value: '$0.0057' }, { label: 'Response time', value: '10.4 s' }]);
    expect(f.about).toContainEqual({ label: 'Estimated complexity', value: '4/5 · Hard' });
  });

  it('several models: Orqestra AI and the count, and a switch after a usage limit', () => {
    const f = chatFacts({ kind: 'assistant', status: 'done', route, calls: [call({ provider: 'claude', model: 'claude-opus', outcome: 'limit', costMicros: null, inputTokens: null, outputTokens: null }), call(), call({ purpose: 'plan', model: 'claude-sonnet-5-5', effort: 'high' })] });
    expect(f.label).toEqual({ text: 'Orqestra AI · 2 models', vendor: null, multi: true });
    expect(f.sections[1].calls.map((c) => c.task)).toEqual(['Wrote the answer', 'Wrote the plan']);
    expect(f.changes).toEqual(['Claude Opus reached its usage limit; another AI took over.']);
  });

  it('a model the person chose says so, and a subscription tool costs nothing extra', () => {
    const f = chatFacts({ kind: 'assistant', status: 'done', route: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high', complexity: null, why: 'You chose this model.', chosenBy: 'you', check: null }, calls: [call({ provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high', costMicros: null })] });
    expect(f.label.text).toBe('Claude Sonnet 5.5 · High');
    expect(f.about).toEqual([{ label: 'Model choice', value: 'You chose this model.' }]);
    expect(f.sections[0].calls[0].facts).toContain('Included in your plan');
    expect(f.total).toContainEqual({ label: 'Cost', value: 'Included in your plan' });
  });

  it('a model with levels and no level sent ran at its default level; a model without levels shows none', () => {
    const withLevels = chatFacts({ kind: 'assistant', status: 'done', calls: [call({ effort: null, levels: true })] });
    expect(withLevels.label.text).toBe('GPT-6.2 Sol · Default level');
    expect(withLevels.sections[0].calls[0].effort).toBe('Default level');
    expect(chatFacts({ kind: 'assistant', status: 'done', calls: [call({ effort: null, levels: false })] }).label.text).toBe('GPT-6.2 Sol');
    expect(chatFacts({ kind: 'assistant', status: 'done', calls: [call({ effort: null })] }).label.text).toBe('GPT-6.2 Sol');
  });

  it('in a team project the panel says why the Lead leads, or that it took over', () => {
    const f = chatFacts({ kind: 'assistant', status: 'done', route: { ...route, lead: { change: 'handover', why: 'GPT-6.2 Sol takes over as Lead: it is clearly stronger at this analysis work (4.6 against 4.2).' } }, calls: [call()] });
    expect(f.about).toContainEqual({ label: 'Lead handover', value: 'GPT-6.2 Sol takes over as Lead: it is clearly stronger at this analysis work (4.6 against 4.2).' });
    expect(f.about.map((r) => r.label)).not.toContain('Why this model');
  });

  it('shows what the router asked for besides text', () => {
    const f = chatFacts({ kind: 'assistant', status: 'done', route: { ...route, presentation: 'text + interactive graph' }, calls: [call()] });
    expect(f.about).toContainEqual({ label: 'Presentation', value: 'text + interactive graph' });
    expect(chatFacts({ kind: 'assistant', status: 'done', route, calls: [call()] }).about.some((r) => r.label === 'Presentation')).toBe(false);
  });

  it('when a cheaper model answered a simple step, it says why that model answered and that the Lead stays', () => {
    const f = chatFacts({ kind: 'assistant', status: 'done', route: { ...route, why: 'The cheapest model that is enough for this question.', lead: { change: 'kept', answeredBy: 'other', why: 'Claude Sonnet 5.5 stays Lead: this step is simple enough for a cheaper model, so leadership does not move.' } }, calls: [call()] });
    expect(f.about.map((r) => r.label)).toEqual(expect.arrayContaining(['Why this model', 'Lead']));
  });

  it('an older reply without calls uses what the message says, and never invents a cost', () => {
    const f = chatFacts({ kind: 'assistant', status: 'done', provider: 'conn_x', providerName: 'My API', model: 'mistral-large', usage: { inputTokens: 10, outputTokens: 5 } });
    expect(f.label).toEqual({ text: 'Mistral Large', vendor: 'mistral', multi: false });
    expect(f.total).toContainEqual({ label: 'Cost', value: 'Not reported' });
  });
});

describe('a team run', () => {
  const entry = (over) => ({ seq: 1, taskId: 't1', agentId: 'a1', agentName: 'Ada', role: 'Builder', tool: 'conn_orqestraai', model: 'gpt-6.2-sol', effort: 'medium', kind: 'worker', attempt: 1, outcome: 'completed', inputTokens: 1000, outputTokens: 500, cachedInputTokens: 0, costMicros: 7000, timing: { queueMs: 0, firstOutputMs: 900, durationMs: 12_000 }, ...over });
  const run = {
    startedAt: 0, endedAt: 95_000, tasks: [{ id: 't1', title: 'Derive the load' }, { id: 't2', title: 'Write the report' }],
    planning: { by: 'Planner', name: 'Pia', tool: 'conn_orqestraai', model: 'claude-sonnet-5-5', effort: 'high', elapsedMs: 4000, usage: { inputTokens: 2000, outputTokens: 300, chargedMicros: 7000 } },
    usageEntries: [
      entry({}),
      entry({ seq: 2, taskId: 't2', agentId: 'a2', agentName: 'Bo', role: 'Writer', model: 'gpt-6-luna', effort: 'low', costMicros: 300 }),
      entry({ seq: 3, taskId: 't1', agentId: 'a3', agentName: 'Cy', role: 'Reviewer', kind: 'review', model: 'claude-sonnet-5-5', effort: 'high', costMicros: 4000 }),
      entry({ seq: 4, taskId: 't2', attempt: 2, agentId: 'a1', agentName: 'Ada', model: 'gpt-6.2-sol', costMicros: 6000 }),
    ],
  };

  it('counts the models and agents that really worked, and sorts them by what they did', () => {
    const f = runFacts(run);
    expect(f.label).toEqual({ text: 'Orqestra AI · 3 models · 4 agents', vendor: null, multi: true });
    expect(f.sections.map((s) => s.title)).toEqual(['Planned the work', 'Did the work', 'Reviewed the result']);
    expect(f.sections[1].calls.map((c) => c.name)).toEqual(['GPT-6.2 Sol', 'GPT-6 Luna']);
    expect(f.sections[1].calls[0].task).toBe('Worked on Derive the load, Write the report · Ada · 2 calls');
    expect(f.sections[2].calls[0]).toMatchObject({ name: 'Claude Sonnet 5.5', effort: 'High' });
    expect(f.total).toContainEqual({ label: 'Cost', value: '$0.0243' });
    expect(f.total).toContainEqual({ label: 'Time', value: '1 min 35 s' });
  });

  it('shows a task moved to another agent or model, and whether the review was independent', () => {
    const f = runFacts(run);
    expect(f.changes).toEqual(['Write the report: attempt 2 moved from Bo (GPT-6 Luna) to Ada (GPT-6.2 Sol).']);
    expect(f.review).toBe('Yes: reviewed by another model than the one that wrote the work.');
    expect(runFacts({ ...run, usageEntries: run.usageEntries.filter((e) => e.kind !== 'review') }).review).toBe('No independent review in this run.');
  });

  it('a run with one model and one agent is named like a chat reply', () => {
    const f = runFacts({ usageEntries: [entry({})], tasks: run.tasks });
    expect(f.label).toEqual({ text: 'GPT-6.2 Sol · Medium', vendor: 'openai', multi: false });
  });
});
