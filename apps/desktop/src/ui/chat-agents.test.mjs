import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentChatTarget, agentWarning, chatAgentChoice, modelSwitch, pickerAgents, targetAfterSwitch } from './chat-agents.mjs';
import { historyFor, newAssistant, pickerGroups, readyProviders } from './live-chat.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), 'utf8');

const statuses = [
  { provider: 'claude', name: 'Claude Code', installed: true, subscription: true, models: [{ id: 'default', label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }] },
  { provider: 'codex', name: 'Codex', installed: true, subscription: true, models: [{ id: 'gpt-x', label: 'GPT X' }] },
];
const groups = pickerGroups(readyProviders(statuses));
const agent = (id, name, role, a) => ({ id, name, role, agent: a, instructions: '' });
const profiles = [
  agent('a1', 'Reviewer', 'Reviewer', { tool: 'claude', model: 'sonnet', effort: null }),
  agent('a2', 'Font End Builder', 'Developer', { tool: 'claude', model: 'opus', effort: 'high' }),
  agent('a3', 'Coder', 'Developer', { tool: 'codex', model: 'gpt-x', effort: null }),
  agent('a4', 'Anything', 'Researcher', { tool: 'auto', model: null, effort: null }),
  agent('a5', 'Unset', 'Tester', null),
  agent('a6', 'Boss', 'Manager', { tool: 'claude', model: 'opus', effort: null }),
];

describe('saved agents in the picker', () => {
  it('are grouped under their AI, Auto agents under the top Auto, and agents with no AI (or Managers) are hidden', () => {
    const rows = pickerAgents(profiles, groups, statuses, {});
    expect(rows.byGroup.claude.map((r) => [r.name, r.line])).toEqual([['Font End Builder', 'Developer · Opus'], ['Reviewer', 'Reviewer · Sonnet']]);
    expect(rows.byGroup.codex.map((r) => r.name)).toEqual(['Coder']);
    expect(rows.auto.map((r) => [r.name, r.line])).toEqual([['Anything', 'Researcher · Auto']]);
    const all = [...rows.auto, ...Object.values(rows.byGroup).flat()].map((r) => r.name);
    expect(all).not.toContain('Unset');
    expect(all).not.toContain('Boss');
  });
  it('picking one answers with its AI, model and effort', () => {
    expect(agentChatTarget(profiles[1], statuses, {})).toEqual({ provider: 'claude', model: 'opus', effort: 'high', agentKey: 'a2', agentName: 'Font End Builder', agentRole: 'Developer', agentTool: 'claude' });
    expect(agentChatTarget(profiles[3], statuses, {})).toMatchObject({ provider: 'auto', model: 'auto', agentKey: 'a4' });
  });
  it('a reply shows who answered, and switching agents keeps the earlier messages', () => {
    const reply = newAssistant('m2', { provider: 'claude', name: 'Claude Code', model: 'opus', effort: 'high', agentKey: 'a2', agentName: 'Font End Builder' });
    expect(reply.agent).toEqual({ key: 'a2', name: 'Font End Builder' });
    expect(newAssistant('m3', { provider: 'claude', name: 'Claude Code', model: 'opus', effort: null }).agent).toBeUndefined();
    const messages = [{ kind: 'user', text: 'Plan a site' }, { kind: 'assistant', status: 'done', text: 'A plan.' }, { kind: 'user', text: 'Build it' }, { ...reply, status: 'done', text: 'Built.' }];
    expect(historyFor(messages)).toEqual([{ role: 'user', text: 'Plan a site' }, { role: 'assistant', text: 'A plan.' }, { role: 'user', text: 'Build it' }, { role: 'assistant', text: 'Built.' }]);
  });
  it('a deleted agent falls back to its AI\'s Auto with a note', () => {
    expect(chatAgentChoice({ key: 'a2', name: 'Font End Builder', tool: 'claude' }, profiles, statuses, {})).toEqual({ target: agentChatTarget(profiles[1], statuses, {}), note: null });
    expect(chatAgentChoice({ key: 'gone', name: 'Old helper', tool: 'claude' }, profiles, statuses, {})).toEqual({ target: { provider: 'claude', model: 'auto', effort: null }, note: 'Old helper was deleted, so Claude Auto answers in this chat.' });
    expect(chatAgentChoice(null, profiles, statuses, {})).toBeNull();
  });
});

describe('models turned off in a project', () => {
  it('an agent on a model that is off falls back to that AI\'s Auto with a warning, and its saved setting is unchanged', () => {
    const before = JSON.stringify(profiles[1]);
    const off = { claude: ['opus'] };
    expect(agentWarning(profiles[1], statuses, off)).toBe('Opus is turned off in this project. Using Claude Auto instead.');
    expect(agentChatTarget(profiles[1], statuses, off)).toMatchObject({ provider: 'claude', model: 'auto', effort: null, warning: 'Opus is turned off in this project. Using Claude Auto instead.' });
    expect(pickerAgents(profiles, groups, statuses, off).byGroup.claude.find((r) => r.key === 'a2').warning).toMatch(/Opus is turned off/);
    expect(JSON.stringify(profiles[1])).toBe(before);
    // In another project, where Opus is on, nothing changes.
    expect(agentWarning(profiles[1], statuses, {})).toBeNull();
  });
  it('turning off the last model of an AI asks first', () => {
    const models = statuses[0].models;
    expect(modelSwitch({}, 'claude', models, 'haiku', false, statuses)).toEqual({ next: { claude: ['haiku'] }, ask: null });
    const last = modelSwitch({ claude: ['opus', 'sonnet'] }, 'claude', models, 'haiku', false, statuses);
    expect(last.next).toEqual({ claude: ['opus', 'sonnet', 'haiku'] });
    expect(last.ask).toBe("Haiku is the last Claude model that is on. With it off, Claude can't be used in this project. Turn it off?");
    expect(modelSwitch({ claude: ['opus', 'sonnet', 'haiku'] }, 'claude', models, 'haiku', true, statuses).ask).toBeNull();
  });
  it('a chat set to a model that is turned off moves to that AI\'s Auto and says so', () => {
    const target = { provider: 'claude', model: 'haiku', effort: 'low' };
    expect(targetAfterSwitch(target, { claude: ['haiku'] }, statuses)).toEqual({ target: { provider: 'claude', model: 'auto', effort: null }, note: 'Haiku is turned off in this project, so this chat now uses Claude Auto.' });
    expect(targetAfterSwitch(target, { claude: ['opus'] }, statuses)).toEqual({ target, note: null });
  });
  it('the setting is kept per project and sent with each chat message and team request', () => {
    const app = read('App.jsx');
    expect(app).toMatch(/const modelsOff=project\.modelsOff\|\|\{\};/);
    expect(app).toMatch(/\.\.\.\(Object\.keys\(modelsOff\)\.length\?\{modelsOff\}:\{\}\)/);
    for (const call of ['team.plan(', 'team.direct(', 'team.retry(', 'team.start(']) {
      const at = app.indexOf(call);
      expect(app.slice(at, at + 400), call).toMatch(/modelsOff:modelsOffFor\(projectId\)/);
    }
  });
  it('in the picker, a model that is off can\'t be picked, and its switch is a separate control', () => {
    const src = read('LiveChat.jsx');
    const row = src.slice(src.indexOf('className={`picker-model-row'), src.indexOf('</div>;', src.indexOf('className={`picker-model-row')));
    // Clicking the name never flips the switch, and picks only a model that is on.
    expect(row).toMatch(/onClick=\{\(\) => \{ if \(!off\) choose\(/);
    expect(row.slice(0, row.indexOf('role="switch"'))).not.toMatch(/onToggleModel/);
    // The switch is its own button: it never picks the model.
    const sw = row.slice(row.indexOf('role="switch"'));
    expect(sw).toMatch(/aria-checked=\{!off\} aria-label=\{`Use \$\{short\(inGroup, m\)\} in this project`\}/);
    expect(sw).toMatch(/onClick=\{\(\) => onToggleModel\(inGroup\.provider, m\.id, off\)\}/);
    expect(sw).not.toMatch(/choose\(/);
  });
});
