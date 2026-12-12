import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECTS_OPEN_KEY, readProjectsOpen, saveProjectsOpen, shownProjects, usageButtonLabel, usageDot, usageLevel, usageView } from './sidebar-ui.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), 'utf8');
const memory = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const connected = (provider, name, limits) => ({ provider, name, installed: true, signedIn: true, subscription: true, ...(limits ? { limits } : {}) });
const used = (windowMinutes, usedPercent) => ({ windowMinutes, usedPercent, label: `${windowMinutes} min` });
const FIVE = 300; const WEEK = 7 * 1440;

describe('usage dot', () => {
  it('a window is orange under 30 % left and red under 10 % left', () => {
    expect(usageLevel(62)).toBe(null);
    expect(usageLevel(30)).toBe(null);
    expect(usageLevel(29)).toBe('warn');
    expect(usageLevel(10)).toBe('warn');
    expect(usageLevel(9)).toBe('low');
    expect(usageLevel(0)).toBe('low');
  });
  it('no dot when every window has enough left, or nothing is known', () => {
    expect(usageDot(usageView([connected('claude', 'Claude', [used(FIVE, 38), used(WEEK, 20)])]))).toBe(null);
    expect(usageDot(usageView([connected('claude', 'Claude')]))).toBe(null);
    expect(usageDot(usageView([]))).toBe(null);
    expect(usageButtonLabel(null)).toBe('Usage left');
  });
  it('orange when the lowest window is under 30 %', () => {
    const dot = usageDot(usageView([connected('claude', 'Claude', [used(FIVE, 75), used(WEEK, 10)])]));
    expect(dot).toEqual({ level: 'warn', names: ['Claude'] });
    expect(usageButtonLabel(dot)).toBe('Usage left — Claude is low');
  });
  it('the lowest window of any AI decides: red under 10 %', () => {
    const rows = usageView([connected('claude', 'Claude', [used(FIVE, 75), used(WEEK, 10)]), connected('codex', 'Codex', [used(FIVE, 95)])]);
    const dot = usageDot(rows);
    expect(dot).toEqual({ level: 'low', names: ['Claude', 'ChatGPT'] });
    expect(usageButtonLabel(dot)).toBe('Usage left — Claude and ChatGPT are very low');
  });
});

describe('usage popup rows', () => {
  it('one row per connected AI with its windows, 5 hours first', () => {
    const rows = usageView([
      connected('claude', 'Claude', [used(WEEK, 20), used(FIVE, 38)]),
      connected('gemini', 'Gemini', [used(FIVE, 85)]),
      { provider: 'kimi', name: 'Kimi', installed: true, signedIn: false, subscription: true },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['Claude', 'Gemini']);
    expect(rows[0].windows.map((w) => [w.name, w.left, w.level])).toEqual([['5 hours', 62, null], ['Week', 80, null]]);
    expect(rows[1].windows.map((w) => [w.left, w.level])).toEqual([[15, 'warn']]);
    expect(rows[0].unknown).toBe(null);
  });
  it('says so in one line when usage is not known yet', () => {
    const rows = usageView([connected('claude', 'Claude'), connected('copilot', 'Copilot')]);
    expect(rows[0].unknown).toBe('Not known yet. Claude reports it when it answers.');
    expect(rows[1].unknown).toBe('Not reported yet');
  });
  it('no rows when no AI is connected', () => {
    expect(usageView([])).toEqual([]);
    expect(usageView(undefined)).toEqual([]);
    expect(usageView([{ provider: 'claude', name: 'Claude', installed: false }])).toEqual([]);
  });
  it('Settings uses the same rows and the same thresholds', () => {
    const src = read('Activity.jsx');
    expect(src).toMatch(/const rows = usageView\(statuses\)/);
    expect(src).toMatch(/is-\$\{w\.level\}/);
  });
});

describe('Projects heading', () => {
  it('open by default, and the open/closed state is saved and restored', () => {
    const storage = memory();
    expect(readProjectsOpen(storage)).toBe(true);
    expect(saveProjectsOpen(storage, false)).toBe(true);
    expect(readProjectsOpen(storage)).toBe(false);
    expect(readProjectsOpen(memory({ [PROJECTS_OPEN_KEY]: '0' }))).toBe(false);
    saveProjectsOpen(storage, true);
    expect(readProjectsOpen(storage)).toBe(true);
    expect(readProjectsOpen({ getItem: () => { throw new Error('blocked'); } })).toBe(true);
    expect(readProjectsOpen(null)).toBe(true);
  });
  it('closed still shows the project you are in', () => {
    const ps = [{ id: 'a' }, { id: 'b' }];
    expect(shownProjects(ps, true, 'b')).toEqual(ps);
    expect(shownProjects(ps, false, 'b')).toEqual([{ id: 'b' }]);
    expect(shownProjects(ps, false, null)).toEqual([]);
  });
  it('the + is its own button beside the toggle, so it opens the wizard without toggling the list', () => {
    const app = read('App.jsx');
    const heading = app.match(/<div className="nav-section-heading nav-projects-heading">[^]*?<\/div>/)?.[0] || '';
    const toggle = heading.match(/<button[^>]*nav-section-toggle[^>]*>[^]*?<\/button>/)?.[0] || '';
    expect(toggle).toMatch(/aria-expanded=\{projectsOpen\}/);
    expect(toggle).toMatch(/onClick=\{\(\)=>setProjectsOpen\(!projectsOpen\)\}/);
    expect(toggle).not.toMatch(/New project/);
    const plus = heading.slice(heading.indexOf(toggle) + toggle.length);
    expect(plus).toMatch(/<button[^>]*title="New project" aria-label="New project" onClick=\{\(\)=>setDialog\(\{kind:'new-project'\}\)\}/);
    expect(plus).not.toMatch(/setProjectsOpen/);
  });
});
