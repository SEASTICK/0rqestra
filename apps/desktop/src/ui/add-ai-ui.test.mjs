import { describe, expect, it } from 'vitest';
import { agentsUsing, draftFor, draftProblem, mergeStatuses, removeQuestion, roleChips, savePayload, testLine, useTargets, vendorTile } from './add-ai-ui.mjs';
import { agentTarget, autoTeam, effectiveTarget, isRealAgent, nodeFieldsFor, readTarget, starterTeam, teamAgents, teamMembers } from './live-chat.mjs';
import { backupCandidates } from './backup-ui.mjs';
import { providerOf } from './capabilities-ui.mjs';
import { migrateProject } from './migrate-demo.mjs';
import { agentProblems } from './onboarding.mjs';

const CONN = 'conn_0123456789abcdef';
const cli = (provider, ready = true) => ({ provider, name: provider === 'claude' ? 'Claude Code' : 'Codex', installed: true, signedIn: ready, subscription: ready, models: [{ id: 'default', label: 'Default', efforts: ['high'], isDefault: true }] });
const conn = { provider: CONN, name: 'My Llama', installed: true, signedIn: true, subscription: true, billing: 'local', models: [{ id: 'meta-llama/Llama-4-Scout', label: 'meta-llama/Llama-4-Scout', efforts: [], isDefault: true }] };

describe('upgrade: projects saved before Add AI', () => {
  // The browser storage of an earlier version: agents on Claude Code and Codex, a backup, and a Manager choice.
  const storage = new Map([['orqestra-chat-target', JSON.stringify({ provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' })]]);
  const fake = { getItem: (k) => storage.get(k) ?? null };
  const graph = { nodes: [
    { id: 'm', role: 'Manager', name: 'Manager', agent: { tool: 'claude', model: 'opus', effort: null }, provider: 'Claude Code', model: 'Opus' },
    { id: 'b1', role: 'Builder', name: 'Builder', priority: 1, agent: { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }, provider: 'Codex', backups: ['b2'] },
    { id: 'b2', role: 'Builder', name: 'Builder 2', priority: 2, agent: { tool: 'claude', model: 'sonnet', effort: null }, provider: 'Claude Code' },
  ], edges: [] };

  it('keeps every assignment and the Manager choice exactly as saved', () => {
    expect(readTarget(fake)).toEqual({ provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
    expect(graph.nodes.every(isRealAgent)).toBe(true);
    expect(agentTarget(graph.nodes[0])).toEqual({ provider: 'claude', model: 'opus', effort: null });
    const statuses = [cli('claude'), cli('codex'), conn];
    expect(teamAgents(graph, statuses).map((a) => [a.id, a.tool, a.model, a.effort, a.backups])).toEqual([['b1', 'codex', 'gpt-6.2-sol', 'high', ['b2']], ['b2', 'claude', 'sonnet', null, undefined]]);
    expect(effectiveTarget(readTarget(fake), statuses)).toMatchObject({ provider: 'codex' });
  });
});

describe('agents on an Add AI connection', () => {
  it('can be chosen for the Manager, a worker and a backup, and are sent with the connection name', () => {
    expect(nodeFieldsFor({ provider: CONN, model: 'meta-llama/Llama-4-Scout', effort: null }, conn, 'Builder')).toEqual({ agent: { tool: CONN, model: 'meta-llama/Llama-4-Scout', effort: null }, provider: 'My Llama', model: 'meta-llama/Llama-4-Scout' });
    const graph = { nodes: [
      { id: 'm', role: 'Manager', name: 'Manager', agent: { tool: CONN, model: null, effort: null }, provider: 'My Llama' },
      { id: 'w1', role: 'Builder', name: 'Main builder', priority: 1, agent: { tool: 'codex', model: null, effort: null }, provider: 'Codex', backups: ['w2'] },
      { id: 'w2', role: 'Builder', name: 'Local builder', priority: 2, agent: { tool: CONN, model: 'meta-llama/Llama-4-Scout', effort: null }, provider: 'My Llama' },
    ] };
    expect(effectiveTarget(agentTarget(graph.nodes[0]), [conn])).toMatchObject({ provider: CONN, name: 'My Llama' });
    const agents = teamAgents(graph, [cli('codex'), conn]);
    expect(agents.find((a) => a.id === 'w2')).toMatchObject({ tool: CONN, toolName: 'My Llama', model: 'meta-llama/Llama-4-Scout' });
    expect(agents.find((a) => a.id === 'w1').backups).toEqual(['w2']);
    expect(teamMembers(graph, [conn]).find((m) => m.name === 'Local builder')).toMatchObject({ tool: CONN, ready: true });
    expect(backupCandidates(graph, graph.nodes[1], [conn])).toEqual([{ id: 'w2', name: 'Local builder', tool: CONN, toolName: 'My Llama', model: 'meta-llama/Llama-4-Scout', ready: true }]);
    expect(providerOf(graph.nodes[2])).toMatchObject({ id: CONN, name: 'My Llama', connection: true });
    // A removed connection: the agent keeps its choice but is reported as not ready, by the connection's name.
    expect(teamAgents(graph, [cli('codex')]).find((a) => a.id === 'w2').ready).toBe(false);
    expect(agentProblems(graph, [cli('codex')]).find((p) => p.id === 'w2').problem).toBe('runs on My Llama, which was removed. Choose another connection');
  });
});

describe('loading saved projects at start', () => {
  it('keeps Claude Code, Codex and connection agents through the start-up clean-up', () => {
    const saved = { id: 'p1', name: 'Site', graph: { nodes: [
      { id: 'a', role: 'Builder', name: 'Local builder', agent: { tool: CONN, model: 'meta-llama/Llama-4-Scout', effort: null }, provider: 'My Llama', model: 'meta-llama/Llama-4-Scout' },
      { id: 'b', role: 'Builder', name: 'Codex builder', agent: { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }, provider: 'Codex', model: 'GPT' },
      { id: 'c', role: 'Planner', name: 'Planner', agent: { tool: 'claude', model: null, effort: null }, provider: 'Claude Code' },
      { id: 'd', role: 'Builder', name: 'Old demo', agent: { tool: 'demo' }, provider: 'Demo', model: 'demo-1' },
    ] } };
    const [a, b, c, d] = migrateProject(saved).graph.nodes;
    expect(a).toMatchObject({ agent: { tool: CONN, model: 'meta-llama/Llama-4-Scout' }, provider: 'My Llama' });
    expect(b).toMatchObject({ agent: { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }, provider: 'Codex' });
    expect(c.agent.tool).toBe('claude');
    expect(d.agent).toBeNull();
  });
});

describe('automatic team setup', () => {
  it('never puts an agent on an Add AI connection by itself (it may be billed per use)', () => {
    const graph = { nodes: [{ id: 'm', role: 'Manager', name: 'Manager', agent: null }], edges: [] };
    const team = starterTeam(graph, [cli('codex'), conn]).graph;
    expect(team.nodes.filter((n) => n.role !== 'Manager').every((n) => n.agent?.tool === 'codex')).toBe(true);
    expect(starterTeam(graph, [conn]).changed).toEqual([]);
    expect(autoTeam({ nodes: [{ id: 'b', role: 'Builder', name: 'B', agent: null }] }, [conn]).changed).toEqual([]);
  });
});

describe('Add AI screen helpers', () => {
  const custom = { id: 'custom', name: 'My own LLM', product: 'OpenAI-compatible endpoint', methods: [{ id: 'custom-ollama', kind: 'custom', supported: true, baseUrl: 'http://localhost:11434/v1', keyRequired: false, roles: ['chat'] }] };
  const xai = { id: 'xai', name: 'xAI', product: 'Grok', methods: [{ id: 'grok-cli', kind: 'cli', supported: false }, { id: 'xai-api', kind: 'api', supported: true, baseUrl: 'https://api.x.ai/v1', keyRequired: true, roles: ['chat'] }] };
  const github = { id: 'github', name: 'GitHub', product: 'Copilot', methods: [{ id: 'copilot-cli', kind: 'cli', supported: false }] };

  it('describes tiles, drafts and what is missing', () => {
    expect(vendorTile(github)).toMatchObject({ available: false, line: 'Not available yet' });
    expect(vendorTile(xai)).toMatchObject({ available: true, connected: false, line: 'API key' });
    expect(vendorTile(custom, [], [{ vendor: 'custom' }])).toMatchObject({ connected: true, line: 'Connected' });
    const d = draftFor(custom, custom.methods[0]);
    expect(d).toMatchObject({ id: null, method: 'custom-ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', key: '' });
    // The Ollama preset only needs a model; no key.
    expect(draftProblem(d, custom.methods[0])).toMatch(/model/);
    expect(draftProblem({ ...d, model: 'llama3.2' }, custom.methods[0])).toBeNull();
    expect(draftProblem({ ...d, name: ' ' }, custom.methods[0])).toMatch(/name/);
    expect(draftProblem({ ...d, name: 'Llama', model: 'llama3.2:3b' }, custom.methods[0])).toBeNull();
    const k = draftFor(xai, xai.methods[1]);
    expect(draftProblem({ ...k, model: 'grok' }, xai.methods[1])).toMatch(/API key/);
    expect(draftProblem({ ...k, model: 'grok', key: 'xai-1' }, xai.methods[1])).toBeNull();
  });

  it('sends a key only when one was typed, and keeps the saved one while editing', () => {
    const editing = draftFor(xai, xai.methods[1], { id: CONN, method: 'xai-api', name: 'Grok', baseUrl: 'https://api.x.ai/v1', model: 'grok', models: [], hasKey: true });
    expect(draftProblem(editing, xai.methods[1])).toBeNull();
    expect(savePayload(editing)).not.toHaveProperty('key');
    expect(savePayload({ ...editing, key: ' new ' }).key).toBe('new');
    expect(savePayload({ ...editing, removeKey: true }).key).toBeNull();
  });

  it('lists the agents that need another connection before one is removed', () => {
    const projects = [
      { id: 'p1', name: 'Site', graph: { nodes: [{ id: 'a', name: 'Local builder', role: 'Builder', agent: { tool: CONN } }, { id: 'b', name: 'Planner', role: 'Planner', agent: { tool: 'claude' } }] } },
      { id: 'p2', name: 'App', graph: { nodes: [{ id: 'c', name: 'Manager', role: 'Manager', agent: { tool: CONN } }] } },
    ];
    const using = agentsUsing(projects, CONN);
    expect(using.map((a) => `${a.name}@${a.projectName}`)).toEqual(['Local builder@Site', 'Manager@App']);
    expect(removeQuestion({ name: 'My Llama' }, using)).toMatch(/2 agents run on My Llama: Local builder \(Builder, Site\), Manager \(Manager, App\)\. After removing it, they need another connection/);
    expect(removeQuestion({ name: 'My Llama' }, [])).toMatch(/saved key is deleted/);
    // The chat's own Manager choice counts too.
    expect(agentsUsing([], CONN, CONN)).toEqual([{ projectId: null, projectName: 'Chat', nodeId: null, name: 'Manager', role: 'Manager' }]);
    expect(agentsUsing([], CONN, 'claude')).toEqual([]);
  });

  it('shows roles, test results, targets, and keeps connections when AI accounts refreshes', () => {
    expect(roleChips(['chat', 'files']).filter((r) => r.on).map((r) => r.id)).toEqual(['chat', 'files']);
    expect(roleChips([]).find((r) => r.id === 'tools').on).toBe(false);
    expect(testLine(null).text).toBe('Not tested yet');
    expect(testLine({ ok: true, at: 0 }, 5 * 60_000).text).toBe('Connected · checked 5 min ago');
    expect(useTargets([{ id: 'x', name: 'Zed', role: 'Builder' }, { id: 'm', name: 'Boss', role: 'Manager' }, { id: 'a', name: 'Amy', role: 'Planner' }]).map((n) => n.id)).toEqual(['m', 'a', 'x']);
    expect(mergeStatuses([cli('claude', false), conn], [cli('claude'), cli('codex')]).map((s) => s.provider)).toEqual(['claude', 'codex', CONN]);
    expect(mergeStatuses([cli('claude', false), conn], [cli('claude')])[0].subscription).toBe(true);
    expect(mergeStatuses([cli('codex'), conn], []).map((s) => s.provider)).toEqual(['codex', CONN]);
  });
});

import { agentFieldsToSave, runProblem } from './live-chat.mjs';
describe('agent picker: a saved connection or tool that needs reconfiguring', () => {
  const connected = { ...conn, connection: { id: CONN, roles: ['chat', 'planning', 'research', 'files', 'commands'] } };
  const node = { id: 'b1', role: 'Builder', name: 'Local builder', provider: 'My Llama', model: 'meta-llama/Llama-4-Scout', agent: { tool: CONN, model: 'meta-llama/Llama-4-Scout', effort: null } };

  it('says what to fix: a removed connection, a missing model, a signed-out tool; nothing while it works', () => {
    const run = agentTarget(node);
    expect(runProblem(run, [cli('claude'), connected])).toBeNull();
    expect(runProblem(run, [cli('claude')], 'My Llama')).toMatch(/My Llama was removed under Add AI/);
    expect(runProblem({ ...run, model: 'deleted:7b' }, [connected])).toMatch(/deleted:7b is no longer on My Llama/);
    expect(runProblem(run, [{ ...connected, subscription: false, problem: 'Add the API key under Add AI.' }])).toMatch(/Add the API key/);
    expect(runProblem({ provider: 'codex', model: 'default', effort: null }, [cli('codex', false)])).toMatch(/Codex is not connected/);
    expect(runProblem({ provider: 'claude', model: 'default', effort: null }, [cli('claude')])).toBeNull();
    expect(runProblem({ provider: 'none' }, [])).toBeNull();
  });

  it('keeps the agent on its saved connection when the editor is saved while it is unavailable', () => {
    // Removed connection: no status. Saving the editor without changing the tool keeps it.
    expect(agentFieldsToSave(node, agentTarget(node), undefined, 'Builder')).toEqual({ agent: node.agent, provider: 'My Llama', model: 'meta-llama/Llama-4-Scout' });
    // The user picks another tool: that one is saved.
    expect(agentFieldsToSave(node, { provider: 'claude', model: 'default', effort: null }, cli('claude'), 'Builder')).toMatchObject({ agent: { tool: 'claude', model: 'default' }, provider: 'Claude Code' });
    // The user picks "No tool yet": cleared.
    expect(agentFieldsToSave(node, { provider: 'none', model: null, effort: null }, undefined, 'Builder')).toMatchObject({ agent: null });
  });

  it('existing Claude Code and Codex agents save exactly as before through the same picker', () => {
    const codexAgent = { id: 'c1', role: 'Builder', name: 'Code builder', provider: 'Codex', model: 'Default', agent: { tool: 'codex', model: 'default', effort: 'high' } };
    expect(agentFieldsToSave(codexAgent, agentTarget(codexAgent), cli('codex'), 'Builder')).toEqual({ agent: { tool: 'codex', model: 'default', effort: 'high' }, provider: 'Codex', model: 'Default' });
    const claudeManager = { id: 'm', role: 'Manager', name: 'Martin', provider: 'Claude Code', model: 'Default', agent: { tool: 'claude', model: 'default', effort: null } };
    expect(agentFieldsToSave(claudeManager, agentTarget(claudeManager), cli('claude'), 'Manager')).toEqual({ agent: { tool: 'claude', model: 'default', effort: null }, provider: 'Claude Code', model: 'Default' });
    // Codex signed out for a moment (statuses still loading or a lapsed sign-in): the agent keeps Codex.
    expect(agentFieldsToSave(codexAgent, agentTarget(codexAgent), undefined, 'Builder')).toMatchObject({ agent: { tool: 'codex' } });
    // The Manager's Auto stays Auto.
    expect(agentFieldsToSave({ ...claudeManager, agent: { tool: 'auto', model: 'auto', effort: null } }, { provider: 'auto', model: 'auto', effort: null }, undefined, 'Manager')).toMatchObject({ agent: { tool: 'auto' } });
  });
});

import { aiTiles } from './add-ai-ui.mjs';

describe('one tile per AI', () => {
  const catalog = [
    { id: 'xai', name: 'xAI', product: 'Grok', methods: [{ id: 'x', kind: 'api', supported: true }] },
    { id: 'anthropic', name: 'Anthropic', product: 'Claude Code', methods: [{ id: 'c', kind: 'cli', supported: true, tool: 'claude' }] },
    { id: 'moonshot', name: 'Moonshot', product: 'Kimi', methods: [{ id: 'k', kind: 'cli', supported: true, tool: 'kimi' }, { id: 'ka', kind: 'api', supported: true }] },
  ];
  it('puts subscriptions first and shows each tool’s state', () => {
    const accounts = [
      { provider: 'claude', setup: 'signed_in', plan: 'Max', lastTest: { ok: true }, limits: [{ usedPercent: 12 }, { usedPercent: 40.4 }] },
      { provider: 'kimi', setup: 'signed_out', limits: [] },
    ];
    const tiles = aiTiles(catalog, accounts, []);
    expect(tiles.map((t) => t.id)).toEqual(['anthropic', 'moonshot', 'xai']);
    expect(tiles[0]).toMatchObject({ name: 'Claude', status: 'Connected', tone: 'is-ready', plan: 'Max', used: 40 });
    expect(tiles[1]).toMatchObject({ name: 'Kimi', status: 'Not signed in', used: null });
    expect(tiles[2]).toMatchObject({ name: 'xAI', status: 'API key', subscription: false });
  });
  it('counts connections you added, and shows a sign-in in progress', () => {
    const tiles = aiTiles(catalog, [{ provider: 'claude', setup: 'signed_out', activity: { kind: 'signing_in' } }], [{ vendor: 'xai' }, { vendor: 'xai' }]);
    expect(tiles.find((t) => t.id === 'xai').status).toBe('2 connected');
    expect(tiles.find((t) => t.id === 'anthropic').status).toBe('Signing in…');
  });
});
