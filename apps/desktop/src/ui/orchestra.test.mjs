import { describe, expect, it } from 'vitest';
import { HANDOVER_SHOWN_MS, nodeFacts, orchestraLayout, orchestraModel, workingSummary } from './orchestra.mjs';
import { liveStatus } from './reply-facts.mjs';

// The connected AIs as AI & Billing lists them: Orqestra AI with its models, and a CLI tool that lists none.
const tools = [
  { provider: 'conn_orqestraai', name: 'Orqestra AI', models: [{ id: 'auto' }, { id: 'gpt-6.2-sol' }, { id: 'gpt-6-luna' }, { id: 'claude-sonnet-5-5' }] },
  { provider: 'gemini', name: 'Antigravity', models: [] },
];
const graph = { nodes: [{ id: 'a1', name: 'Ada', role: 'Builder' }, { id: 'a2', name: 'Cy', role: 'Code Reviewer' }] };
const byName = (m, name) => m.nodes.find((n) => n.name === name);

describe('the orchestra: every available model around Orqestra, from real records only', () => {
  it('shows every connected model, idle and without invented numbers, when nothing has run', () => {
    const m = orchestraModel({ tools, messages: [] });
    expect(m.nodes.map((n) => n.name).sort()).toEqual(['Antigravity', 'Claude Sonnet 5.5', 'GPT-6 Luna', 'GPT-6.2 Sol']);
    expect(m.nodes.every((n) => n.state === 'idle' && !n.active)).toBe(true);
    expect(m.edges).toEqual([]);
    expect(workingSummary(m)).toBeNull();
    expect(nodeFacts(byName(m, 'GPT-6 Luna'))).toEqual([{ label: 'Status', value: 'Idle' }, { label: 'Roles', value: 'None yet in this project' }, { label: 'Last action', value: 'Nothing in this project yet' }]);
  });

  it('lights up the models a team run really uses, with lines for assignments and reviews', () => {
    const run = {
      status: 'running',
      tasks: [{ id: 't1', title: 'Build the login', role: 'Builder', status: 'reviewing' }, { id: 't2', title: 'Write tests', role: 'Tester', status: 'working' }],
      outputs: [
        { taskId: 't1', agentId: 'a1', kind: 'work', attempt: 1, done: true, tool: 'conn_orqestraai', model: 'gpt-6.2-sol', at: 10 },
        { taskId: 't1', agentId: 'a2', kind: 'review', attempt: 1, done: false, tool: 'conn_orqestraai', model: 'claude-sonnet-5-5', at: 20, startedAt: 15 },
        { taskId: 't2', agentId: 'a1', kind: 'work', attempt: 1, done: false, tool: 'conn_orqestraai', model: 'gpt-6.2-sol', at: 30, startedAt: 25 },
      ],
      usageEntries: [{ tool: 'conn_orqestraai', model: 'gpt-6.2-sol', role: 'Builder', agentName: 'Ada', kind: 'worker', inputTokens: 900, outputTokens: 300, costMicros: 4000, timing: { durationMs: 8000 } }],
    };
    const m = orchestraModel({ tools, messages: [{ kind: 'team', run }], graph });
    const sol = byName(m, 'GPT-6.2 Sol');
    const sonnet = byName(m, 'Claude Sonnet 5.5');
    expect(sol).toMatchObject({ active: true, state: 'working', task: 'Write tests', since: 25 });
    expect(sonnet).toMatchObject({ active: true, state: 'reviewing', task: 'Build the login' });
    expect(byName(m, 'GPT-6 Luna').active).toBe(false);
    expect(m.edges.map((e) => e.kind).sort()).toEqual(['assign', 'assign', 'review']);
    expect(m.edges.find((e) => e.kind === 'review')).toMatchObject({ from: sonnet.id, to: sol.id });
    expect(workingSummary(m)).toBe('2 models working');
    expect(sonnet.roles).toEqual(['Reviewer']);
    const facts = Object.fromEntries(nodeFacts(sol).map((r) => [r.label, r.value]));
    expect(facts).toMatchObject({ Agents: 'Ada', Calls: '1', Tokens: '1,200 (900 in, 300 out)', Cost: '$0.0040', 'Response time': '8.0 s on average' });
    // A finished run leaves its roles and numbers, but nothing moves.
    const done = orchestraModel({ tools, messages: [{ kind: 'team', run: { ...run, status: 'done' } }], graph });
    expect(done.working).toEqual([]);
    expect(done.edges).toEqual([]);
  });

  it('follows the chat reply from its real working events, and Orqestra while it assesses the task', () => {
    const assessing = orchestraModel({ tools, messages: [{ kind: 'assistant', status: 'streaming', text: '', working: { activity: 'assessing', provider: 'conn_orqestraai', model: null } }] });
    expect(assessing.working).toEqual([]);
    expect(workingSummary(assessing)).toBe('Orqestra · Assessing the task');
    const searching = orchestraModel({ tools, messages: [{ kind: 'assistant', status: 'streaming', text: '', working: { activity: 'searching', provider: 'conn_orqestraai', model: null } }] });
    expect(searching.working).toEqual([]);
    expect(workingSummary(searching)).toBe('Orqestra · Searching the web');
    const writing = orchestraModel({ tools, messages: [{ kind: 'assistant', status: 'streaming', text: 'Hej', startedAt: 5, working: { activity: 'answering', provider: 'conn_orqestraai', model: 'gpt-6-luna' } }] });
    expect(workingSummary(writing)).toBe('GPT-6 Luna · Writing');
    expect(writing.edges).toEqual([expect.objectContaining({ from: 'orqestra', to: byName(writing, 'GPT-6 Luna').id, kind: 'assign' })]);
  });

  it('marks the Lead, and shows a handover only while it is recent', () => {
    const lead = { provider: 'conn_orqestraai', model: 'gpt-6.2-sol' };
    const leadLog = [{ at: 1000, change: 'handover', provider: 'conn_orqestraai', model: 'gpt-6.2-sol', from: { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5' } }];
    const recent = orchestraModel({ tools, messages: [], lead, leadLog, now: 1000 + 5000 });
    expect(byName(recent, 'GPT-6.2 Sol')).toMatchObject({ lead: true, roles: ['Lead'] });
    expect(recent.edges).toEqual([expect.objectContaining({ kind: 'handover', from: byName(recent, 'Claude Sonnet 5.5').id, to: byName(recent, 'GPT-6.2 Sol').id })]);
    expect(orchestraModel({ tools, messages: [], lead, leadLog, now: 1000 + HANDOVER_SHOWN_MS + 1 }).edges).toEqual([]);
  });

  it('places Orqestra in the middle and the models on a circle, or in rows under it', () => {
    const circle = orchestraLayout(4, 'circle');
    expect(circle.center).toEqual({ x: 50, y: 50 });
    for (const p of circle.nodes) expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(36);
    const row = orchestraLayout(4, 'row');
    expect(row.center.y).toBeLessThan(Math.min(...row.nodes.map((p) => p.y)));
    expect(new Set(row.nodes.map((p) => p.y)).size).toBe(1);
  });
});

describe('the status line while a reply is written', () => {
  it('names the model that works now, what it does, and Orqestra while it assesses', () => {
    expect(liveStatus({ text: '', working: { activity: 'assessing', provider: 'conn_orqestraai', model: null } })).toMatchObject({ name: 'Orqestra', activity: 'Assessing the task', orqestra: true });
    expect(liveStatus({ text: '', working: { activity: 'answering', provider: 'conn_orqestraai', model: 'gpt-6.2-sol' } })).toMatchObject({ name: 'GPT-6.2 Sol', vendor: 'openai', activity: 'Thinking' });
    expect(liveStatus({ text: 'Hej', working: { activity: 'answering', provider: 'conn_orqestraai', model: 'claude-sonnet-5-5' } })).toMatchObject({ name: 'Claude Sonnet 5.5', vendor: 'anthropic', activity: 'Writing' });
    expect(liveStatus({ text: '', working: { activity: 'planning', provider: 'conn_orqestraai', model: 'gpt-6.2-sol' } }).activity).toBe('Planning');
    // Before any working event: the tool's own answer, or the route.
    expect(liveStatus({ text: '', provider: 'claude', providerName: 'Claude Code', model: 'default' })).toMatchObject({ name: 'Claude Code', vendor: 'anthropic' });
    expect(liveStatus({ text: 'x', provider: 'claude', model: 'opus' }, 'Ran 2 commands').activity).toBe('Ran 2 commands');
  });
});
