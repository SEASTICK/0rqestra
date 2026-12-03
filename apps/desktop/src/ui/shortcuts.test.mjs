import { describe, expect, it } from 'vitest';
import { appShortcut, shortcutLabel } from './shortcuts.mjs';

const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

describe('keyboard shortcuts', () => {
  it('knows search, new chat and the sidebar, with Ctrl or Cmd', () => {
    expect(appShortcut(key('k', { ctrlKey: true }))).toBe('search');
    expect(appShortcut(key('K', { metaKey: true }))).toBe('search');
    expect(appShortcut(key('O', { ctrlKey: true, shiftKey: true }))).toBe('newChat');
    expect(appShortcut(key('b', { ctrlKey: true }))).toBe('sidebar');
  });
  it('leaves ordinary typing and other shortcuts alone', () => {
    expect(appShortcut(key('k'))).toBeNull();
    expect(appShortcut(key('o', { ctrlKey: true }))).toBeNull();
    expect(appShortcut(key('z', { ctrlKey: true }))).toBeNull();
    expect(appShortcut(key('k', { ctrlKey: true, altKey: true }))).toBeNull();
  });
  it('shows the keys the way each system writes them', () => {
    expect(shortcutLabel('newChat', false)).toBe('Ctrl+Shift+O');
    expect(shortcutLabel('search', true)).toBe('⌘K');
  });
});
