import { describe, expect, it } from 'vitest';
import { githubLine } from './calm-run.mjs';
import { applyTeamEvent, githubOf } from './live-chat.mjs';

describe('GitHub after a run', () => {
  it('keeps only what the app needs from the event, and only a real pull request link', () => {
    expect(githubOf({ state: 'pr', repo: 'acme/padel', branch: 'orqestra/r/x', url: 'https://github.com/acme/padel/pull/7', detail: 'Opened.' })).toEqual({ state: 'pr', repo: 'acme/padel', branch: 'orqestra/r/x', detail: 'Opened.', url: 'https://github.com/acme/padel/pull/7' });
    expect(githubOf({ state: 'pr', repo: 'a/b', url: 'https://evil.example/a/b/pull/7' }).url).toBeUndefined();
    expect(githubOf({ state: 'merged' })).toBeNull();
  });
  it('adds the state to the run', () => {
    const run = applyTeamEvent({ id: 'r', status: 'done' }, { type: 'github', state: 'ask', repo: 'acme/padel', branch: 'orqestra/r/x', question: 'Push?' });
    expect(run.github).toMatchObject({ state: 'ask', detail: 'Push?' });
  });
  it('says what happened in one sentence, and asks only at level 1', () => {
    const g = (github) => githubLine({ github });
    expect(g({ state: 'committed', repo: 'acme/padel', branch: 'b' }).text).toBe('Committed on b in acme/padel.');
    expect(g({ state: 'ask', repo: 'acme/padel', branch: 'b' })).toMatchObject({ ask: true });
    expect(g({ state: 'pr', repo: 'acme/padel', branch: 'b', url: 'https://github.com/acme/padel/pull/7' })).toMatchObject({ url: 'https://github.com/acme/padel/pull/7' });
    expect(g({ state: 'refused', repo: 'a/b', detail: 'The origin is not a/b.' }).text).toBe('Not sent to GitHub: The origin is not a/b.');
    expect(githubLine({})).toBeNull();
  });
});
