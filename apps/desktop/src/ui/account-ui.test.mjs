import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_AUTO_RETRIES, USERNAME_RULE, accountLabel, cleanError, cleanUsername, createAutoRetry, gateState, passwordErrors, registerErrors, retryPlan, secondsLeft } from './account-ui.mjs';

describe('first launch and staying signed in', () => {
  const signedIn = { status: 'signed_in', email: 'ann@x.se', displayName: 'Ann' };
  it('shows a loading state until the saved session is read, so the welcome screen never flashes', () => {
    expect(gateState({ loaded: false, view: null, choice: null })).toBe('loading');
    expect(gateState({ loaded: true, view: signedIn, choice: null })).toBe('app');
  });
  it('welcomes a new user, and respects "Continue without an account"', () => {
    expect(gateState({ loaded: true, view: { status: 'signed_out' }, choice: null })).toBe('welcome');
    expect(gateState({ loaded: true, view: { status: 'signed_out' }, choice: 'local' })).toBe('app');
    expect(gateState({ loaded: true, view: { status: 'code_sent' }, choice: 'local' })).toBe('welcome');
  });
  it('needs an account in the customer app: "Continue without an account" is not offered there', () => {
    expect(gateState({ loaded: true, view: { status: 'signed_out' }, choice: 'local', requireAccount: true })).toBe('welcome');
    expect(gateState({ loaded: true, view: { status: 'signed_out' }, choice: 'local', dismissedEnd: true, requireAccount: true })).toBe('welcome');
    expect(gateState({ loaded: true, view: { status: 'signed_in', email: 'a@x.se' }, choice: null, requireAccount: true })).toBe('app');
  });
  it('asks to sign in again when the session ended, unless the user declines', () => {
    const ended = { status: 'signed_out', sessionEnded: 'Your Orqestra session has ended.' };
    expect(gateState({ loaded: true, view: ended, choice: 'local' })).toBe('welcome');
    expect(gateState({ loaded: true, view: ended, choice: 'local', dismissedEnd: true })).toBe('app');
  });
  it('opens the app when there is no account system (Teams not set up) or no bridge', () => {
    expect(gateState({ loaded: true, view: { status: 'unconfigured' }, choice: null })).toBe('app');
    expect(gateState({ loaded: true, view: null, choice: null })).toBe('app');
  });
  it('shows the cooldown, the account, and readable errors', () => {
    expect(secondsLeft(10_500, 1_000)).toBe(10);
    expect(secondsLeft(0, 1_000)).toBe(0);
    expect(accountLabel(signedIn)).toEqual({ name: 'Ann', email: 'ann@x.se' });
    expect(accountLabel({ ...signedIn, displayName: null })).toEqual({ name: 'ann', email: 'ann@x.se' });
    expect(accountLabel({ status: 'signed_out' })).toBeNull();
    expect(cleanError(new Error("Error invoking remote method 'teams:send-code': Error: No account"))).toBe('No account');
  });
});

describe('usernames', () => {
  it('asks a signed-in account without a username to choose one, and labels the account by username', () => {
    expect(gateState({ loaded: true, view: { status: 'signed_in', needsUsername: true }, choice: null })).toBe('username');
    expect(gateState({ loaded: true, view: { status: 'signed_in', needsUsername: false }, choice: null })).toBe('app');
    expect(accountLabel({ status: 'signed_in', username: 'ann_p', email: 'a@x.se' })).toEqual({ name: '@ann_p', email: 'a@x.se' });
    expect(USERNAME_RULE.test(cleanUsername(' @Ann_P '))).toBe(true);
    expect(USERNAME_RULE.test(cleanUsername('_ann'))).toBe(false);
    expect(USERNAME_RULE.test(cleanUsername('ab'))).toBe(false);
  });
});

describe('passwords on the account screens', () => {
  it('shows field errors for passwords that do not match and a weak password', () => {
    expect(passwordErrors('Correct-horse-9', 'Correct-horse-9')).toEqual({});
    expect(passwordErrors('Correct-horse-9', 'Correct-horse-8')).toEqual({ confirm: 'The passwords do not match.' });
    expect(passwordErrors('short', 'short').password).toMatch(/at least 8/);
    expect(passwordErrors('        ', '        ').password).toMatch(/only spaces/);
    expect(passwordErrors('å'.repeat(40), 'å'.repeat(40)).password).toMatch(/at most 72/);
  });
  it('checks every register field before anything is sent', () => {
    expect(registerErrors({ email: 'ann@x.se', username: 'Ann_P', password: 'Correct-horse-9', confirm: 'Correct-horse-9' })).toEqual({});
    expect(Object.keys(registerErrors({ email: 'nope', username: '_a', password: 'x', confirm: 'y' })).sort()).toEqual(['confirm', 'email', 'password', 'username']);
  });
  it('asks for a new password after a reset code, before the app opens', () => {
    expect(gateState({ loaded: true, view: { status: 'signed_in', needsPassword: true }, choice: null })).toBe('password');
    expect(gateState({ loaded: true, view: { status: 'signed_in', needsPassword: true }, choice: 'local' })).toBe('password');
  });
});

describe('retry after a busy server', () => {
  const busy = 'Many people are signing up right now, so email is slow. We will retry in 30 seconds.';
  it('counts down, waits longer each time, and spreads people out with jitter', () => {
    expect(retryPlan(busy, 0, () => 0)).toEqual({ retryInMs: 31_000, text: 'Many people are signing up right now, so email is slow.' });
    expect(retryPlan(busy, 1, () => 0).retryInMs).toBe(61_000);
    expect(retryPlan(busy, 0, () => 0.99).retryInMs).toBeGreaterThan(36_000);
  });
  it('gives up after the last try and keeps the words plain', () => {
    const plan = retryPlan(busy, MAX_AUTO_RETRIES);
    expect(plan.giveUp).toBe(true);
    expect(plan.text).toMatch(/still busy.*press the button again/);
  });
  it('never retries by itself for other errors (a wrong code, a wrong password)', () => {
    expect(retryPlan('That code is wrong or has expired.')).toBeNull();
    expect(retryPlan('You can ask for a new code in 42 seconds.')).toBeNull();
  });

  function fakeTimers() {
    let clock = 10_000;
    let nextId = 1;
    const queue = new Map();
    return {
      now: () => clock,
      setTimer: (fn, ms) => { const id = nextId++; queue.set(id, { fn, at: clock + ms }); return id; },
      clearTimer: (id) => { queue.delete(id); },
      pendingCount: () => queue.size,
      flushNext: async () => {
        const entries = [...queue.entries()].sort((a, b) => a[1].at - b[1].at);
        if (!entries.length) return false;
        const [id, item] = entries[0];
        queue.delete(id);
        clock = item.at;
        item.fn();
        await Promise.resolve();
        await Promise.resolve();
        return true;
      },
    };
  }

  it('editing a field while a retry is waiting or in flight cancels it so stale values are never sent', async () => {
    const timers = fakeTimers();
    const states = [];
    const sent = [];
    const runner = createAutoRetry({ ...timers, rand: () => 0, onRetry: (s) => states.push(s) });

    // 1. Initial attempt with a typo fails with busy -> schedules retry #1.
    await runner.submit(async () => { sent.push({ email: 'typo@x.se', code: '111111' }); throw new Error(busy); });
    expect(sent).toEqual([{ email: 'typo@x.se', code: '111111' }]);
    expect(runner.state()).toMatchObject({ attempt: 1, text: 'Many people are signing up right now, so email is slow.' });
    expect(timers.pendingCount()).toBe(1);

    // 2. Person edits email/OTP/password -> cancel() clears the timer and hides the retry banner.
    runner.cancel();
    expect(runner.state()).toBeNull();
    expect(timers.pendingCount()).toBe(0);
    expect(await timers.flushNext()).toBe(false);
    expect(sent).toHaveLength(1);

    // 3. Edit happens while an in-flight request is still awaiting the server: no retry is scheduled on rejection.
    let rejectInFlight;
    const inflight = runner.submit(() => new Promise((_, rej) => { rejectInFlight = rej; }));
    runner.cancel();
    rejectInFlight(new Error(busy));
    await inflight;
    expect(runner.state()).toBeNull();
    expect(timers.pendingCount()).toBe(0);
    expect(states.at(-1)).toBeNull();
  });

  it('Cancel stops a waiting retry, and a manual submit replaces any waiting retry with the new values', async () => {
    const timers = fakeTimers();
    const sent = [];
    const failures = [];
    const runner = createAutoRetry({ ...timers, rand: () => 0 });
    const hooks = { onFailure: (msg, plan) => failures.push({ msg, giveUp: Boolean(plan?.giveUp) }) };

    // Cancel button clears the waiting retry.
    await runner.submit(async () => { sent.push('old@x.se'); throw new Error(busy); }, hooks);
    expect(timers.pendingCount()).toBe(1);
    runner.cancel();
    expect(timers.pendingCount()).toBe(0);
    expect(runner.state()).toBeNull();

    // Waiting retry followed by a manual submit sends only the new values and never fires the old closure.
    let staleCalls = 0;
    let savedCallback = null;
    const rawTimers = {
      now: () => 1_000,
      setTimer: (fn) => { savedCallback = fn; return 77; },
      clearTimer: () => {},
    };
    const runner2 = createAutoRetry({ ...rawTimers, rand: () => 0 });
    await runner2.submit(async () => { staleCalls += 1; throw new Error(busy); }, hooks);
    expect(staleCalls).toBe(1);
    expect(typeof savedCallback).toBe('function');

    const freshResults = [];
    await runner2.submit(async () => { freshResults.push('corrected@x.se'); return { status: 'code_sent' }; }, hooks);
    // Even if a stale timer callback somehow fired late, token invalidation blocks it.
    savedCallback();
    await Promise.resolve();
    expect(staleCalls).toBe(1);
    expect(freshResults).toEqual(['corrected@x.se']);
  });

  it('retries automatically up to MAX_AUTO_RETRIES when untouched, then stops with the give-up notice', async () => {
    const timers = fakeTimers();
    let calls = 0;
    const failures = [];
    const runner = createAutoRetry({ ...timers, rand: () => 0 });
    await runner.submit(async () => { calls += 1; throw new Error(busy); }, { onFailure: (msg, plan) => failures.push({ msg, plan }) });
    while (await timers.flushNext()) { /* advance through automatic retries */ }
    expect(calls).toBe(MAX_AUTO_RETRIES + 1);
    expect(runner.state()).toBeNull();
    expect(failures).toHaveLength(1);
    expect(failures[0].plan.giveUp).toBe(true);
  });

  it('wires every AccountForms input and submit handler to cancel pending retries', () => {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'AccountWelcome.jsx');
    const src = fs.readFileSync(file, 'utf8');
    const formsBlock = src.slice(src.indexOf('export function AccountForms'), src.indexOf('export function NewPasswordForm'));
    const inputChanges = [...formsBlock.matchAll(/onChange=\{([^}]+)\}/g)].map((m) => m[1]);
    expect(inputChanges.length).toBeGreaterThanOrEqual(10);
    for (const handler of inputChanges) {
      expect(handler).toMatch(/\bedit\(/);
    }
    const formSubmits = [...formsBlock.matchAll(/<form\b[\s\S]*?onSubmit=\{([\s\S]*?)\}>/g)].map((m) => m[1]);
    expect(formSubmits).toHaveLength(4);
    for (const handler of formSubmits) {
      expect(handler).toMatch(/\bcancelRetry\(\)/);
    }
  });
});
