import { describe, expect, it } from 'vitest';
import { OWNER_KEY, asideKey, bindWorkspace, setAside } from './account-workspace.mjs';
import { PROJECTS_KEY } from './storage-keys.mjs';

const store = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};

describe('account workspace', () => {
  it('gives projects without an owner to the first account that signs in', () => {
    const s = store({ [PROJECTS_KEY]: '[1]' });
    expect(bindWorkspace(s, 'user-a')).toBe('adopt');
    expect(s.getItem(OWNER_KEY)).toBe('user-a');
    expect(s.getItem(PROJECTS_KEY)).toBe('[1]');
    expect(bindWorkspace(s, 'user-a')).toBe('keep');
  });

  it('puts one account aside when another signs in, and brings it back', () => {
    const s = store({ [PROJECTS_KEY]: '[a]', [OWNER_KEY]: 'user-a' });
    expect(bindWorkspace(s, 'user-b')).toBe('swap');
    expect(s.getItem(PROJECTS_KEY)).toBeNull();
    expect(s.getItem(asideKey('user-a'))).toBe('[a]');
    s.setItem(PROJECTS_KEY, '[b]');
    expect(bindWorkspace(s, 'user-a')).toBe('swap');
    expect(s.getItem(PROJECTS_KEY)).toBe('[a]');
    expect(s.getItem(asideKey('user-b'))).toBe('[b]');
    expect(s.getItem(asideKey('user-a'))).toBeNull();
  });

  it('clears the browser at sign-out and restores the same account', () => {
    const s = store({ [PROJECTS_KEY]: '[a]', [OWNER_KEY]: 'user-a' });
    expect(setAside(s)).toBe(true);
    expect(s.getItem(PROJECTS_KEY)).toBeNull();
    expect(bindWorkspace(s, 'user-a')).toBe('swap');
    expect(s.getItem(PROJECTS_KEY)).toBe('[a]');
  });

  it('does not hand put-aside projects to someone else', () => {
    const s = store({ [PROJECTS_KEY]: '[a]', [OWNER_KEY]: 'user-a' });
    setAside(s);
    expect(bindWorkspace(s, 'user-b')).toBe('adopt');
    expect(s.getItem(PROJECTS_KEY)).toBeNull();
    expect(s.getItem(asideKey('user-a'))).toBe('[a]');
  });

  it('refuses a strange account id', () => {
    expect(() => bindWorkspace(store(), '../x')).toThrow();
  });
});
