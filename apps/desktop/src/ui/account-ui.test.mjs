import { describe, expect, it } from 'vitest';
import { USERNAME_RULE, accountLabel, cleanError, cleanUsername, gateState, passwordErrors, registerErrors, secondsLeft } from './account-ui.mjs';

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
    const ended = { status: 'signed_out', sessionEnded: 'Your 0rqestra session has ended.' };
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
