import { describe, expect, it } from 'vitest';
import { appShortcut, isDictateShortcut, shortcutLabel } from './shortcuts.mjs';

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
    expect(shortcutLabel('dictate', false)).toBe('Ctrl+Shift+M');
  });
  it('starts and stops voice input with Ctrl+Shift+M or Cmd+Shift+M, which is not an app-wide shortcut', () => {
    expect(isDictateShortcut(key('M', { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isDictateShortcut(key('m', { metaKey: true, shiftKey: true }))).toBe(true);
    expect(isDictateShortcut(key('m', { ctrlKey: true }))).toBe(false);
    expect(isDictateShortcut(key('m', { ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
    expect(appShortcut(key('M', { ctrlKey: true, shiftKey: true }))).toBeNull();
  });
});
