import { describe, expect, it } from 'vitest';
import { PROJECTS_KEY, UNREADABLE_PREFIX, keepUnreadable, readStored } from './storage-keys.mjs';

const memoryStorage = (entries = {}) => ({
  entries,
  getItem: (key) => (key in entries ? entries[key] : null),
  setItem: (key, value) => { entries[key] = String(value); },
});

describe('unreadable saved projects', () => {
  it('copies the damaged save aside and returns its key', () => {
    const storage = memoryStorage();
    const key = keepUnreadable(storage, '{broken', new Date('2026-01-02T03:04:05.000Z'));
    expect(key).toBe(`${UNREADABLE_PREFIX}2026-01-02T03:04:05.000Z`);
    expect(storage.entries[key]).toBe('{broken');
  });

  it('keeps nothing when nothing was saved', () => {
    expect(keepUnreadable(memoryStorage(), null)).toBeNull();
    expect(keepUnreadable(memoryStorage(), '')).toBeNull();
  });

  it('returns null when the copy cannot be written, for example when storage is full', () => {
    const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
    expect(keepUnreadable(full, '{broken')).toBeNull();
  });
});

const storageWith = (entries) => ({ getItem: (key) => (key in entries ? entries[key] : null) });

describe('stored projects after the rename', () => {
  it('reads the current key when present, even if the earlier key exists', () => {
    expect(readStored(storageWith({ [PROJECTS_KEY]: 'new', 'worktreeai-ui-v1': 'old' }), PROJECTS_KEY)).toBe('new');
  });

  it('falls back to the earlier key so saved projects survive', () => {
    expect(readStored(storageWith({ 'worktreeai-ui-v1': '[{"id":"p1"}]' }), PROJECTS_KEY)).toBe('[{"id":"p1"}]');
  });

  it('returns null when nothing was ever saved', () => {
    expect(readStored(storageWith({}), PROJECTS_KEY)).toBeNull();
    expect(readStored(storageWith({}), 'unrelated')).toBeNull();
  });
});
