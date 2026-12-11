import { describe, expect, it } from 'vitest';
import { DOCKER_STEP_KEY, dockerCard, frameSize, inContainer, requestProblem, saveKind, savedKind, showBody, showDockerStep } from './app-run-ui.mjs';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

describe('the Docker setup card', () => {
  it('shows one thing to do in each state', () => {
    expect(dockerCard({ state: 'ready' })).toMatchObject({ tone: 'done', title: 'Docker is ready', action: null });
    expect(dockerCard({ state: 'not_running' }).action).toEqual({ kind: 'start', label: 'Start Docker' });
    expect(dockerCard({ state: 'not_installed', canInstall: true })).toMatchObject({ action: { kind: 'install', label: 'Install Docker' }, license: true });
    expect(dockerCard({ state: 'not_installed', canInstall: false }).action.kind).toBe('docs');
    expect(dockerCard({ state: 'downloading', progress: 40 })).toMatchObject({ busy: true, progress: 40, action: null });
    expect(dockerCard({ state: 'failed', message: 'No.' })).toMatchObject({ tone: 'problem', text: 'No.', action: { kind: 'check' } });
    expect(dockerCard(null).busy).toBe(true);
  });
  it('is shown once in the first-time setup, and not at all without the installed app', () => {
    const s = memory();
    expect(showDockerStep(s, true)).toBe(true);
    s.setItem(DOCKER_STEP_KEY, 'later');
    expect(showDockerStep(s, true)).toBe(false);
    expect(showDockerStep(memory(), false)).toBe(false);
  });
});

describe('apps in the preview', () => {
  it('keeps the kind the user chose, and sizes the frame for phones and tablets', () => {
    const s = memory();
    expect(savedKind(s, 'p', 'a')).toBeNull();
    saveKind(s, 'p', 'a', 'api');
    saveKind(s, 'p', 'b', 'nonsense');
    expect([savedKind(s, 'p', 'a'), savedKind(s, 'p', 'b')]).toEqual(['api', null]);
    expect(frameSize('web', 'desktop', false)).toBeNull();
    expect(frameSize('web', 'phone', false)).toEqual({ width: 390, height: null });
    expect(frameSize('mobile-web', 'desktop', true)).toEqual({ width: 844, height: 390 });
    expect(['web', 'api', 'mobile-web', 'mobile-native', 'desktop'].map(inContainer)).toEqual([true, true, true, false, false]);
  });
  it('checks the tester form and shows JSON answers readably', () => {
    expect(requestProblem({ method: 'GET', path: '/items', body: '' })).toBeNull();
    expect(requestProblem({ method: 'GET', path: 'items', body: '' })).toMatch(/starts with \//);
    expect(requestProblem({ method: 'POST', path: '/items', body: '{bad' })).toMatch(/not valid JSON/);
    expect(showBody('{"a":1}', 'application/json')).toBe('{\n  "a": 1\n}');
    expect(showBody('hi', 'text/plain')).toBe('hi');
  });
});
