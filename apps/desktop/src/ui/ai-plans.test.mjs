import { describe, expect, it } from 'vitest';
import { AI_PLANS, failureAdvice, planInfo, setupSteps } from './ai-plans.mjs';

describe('the steps to a working AI', () => {
  const stepsOf = (account) => setupSteps(account).map((s) => `${s.id}:${s.state}`);
  const base = { provider: 'claude', installed: true, subscription: true };

  it('is Install, Sign in, Test connection, and starts at the step the person is on', () => {
    expect(setupSteps({ provider: 'claude', setup: 'missing' }).map((s) => s.title)).toEqual(['Install', 'Sign in', 'Test connection']);
    expect(stepsOf({ provider: 'copilot', setup: 'missing' })).toEqual(['install:current', 'signIn:todo', 'test:todo']);
    expect(stepsOf({ ...base, setup: 'signed_out' })).toEqual(['install:done', 'signIn:current', 'test:todo']);
    expect(stepsOf({ ...base, setup: 'api_key' })).toEqual(['install:done', 'signIn:current', 'test:todo']);
    expect(stepsOf({ ...base, setup: 'signed_in', lastTest: null })).toEqual(['install:done', 'signIn:done', 'test:current']);
    expect(stepsOf({ ...base, setup: 'signed_in', lastTest: { ok: true } })).toEqual(['install:done', 'signIn:done', 'test:done']);
    expect(setupSteps({ provider: 'xai', setup: 'missing' })).toEqual([]);
  });

  it('gives only the step to do now its one action, in plain words', () => {
    const [install, signIn, test] = setupSteps({ provider: 'claude', setup: 'missing' });
    expect(install.action).toEqual({ kind: 'install', label: 'Install' });
    expect([signIn.action, test.action]).toEqual([null, null]);
    expect(setupSteps({ ...base, setup: 'signed_out' })[1].action).toEqual({ kind: 'signIn', label: 'Sign in' });
    expect(setupSteps({ ...base, setup: 'signed_in' })[2].action).toEqual({ kind: 'test', label: 'Test connection' });
    expect(setupSteps({ ...base, setup: 'signed_in', lastTest: { ok: true } }).every((s) => s.action === null)).toBe(true);
    const text = setupSteps({ provider: 'claude', setup: 'missing' }).map((s) => s.text).join(' ');
    expect(text).not.toMatch(/\b(CLI|PATH|terminal)\b/i);
  });

  it('marks an expired sign-in as a problem on Sign in, and a failed test as a problem on the test', () => {
    const expired = { ...base, setup: 'failed', lastTest: { ok: false, reason: 'not_signed_in' } };
    expect(stepsOf(expired)).toEqual(['install:done', 'signIn:problem', 'test:todo']);
    expect(setupSteps(expired)[1].action).toEqual({ kind: 'signIn', label: 'Sign in again' });
    const limited = { ...base, setup: 'failed', lastTest: { ok: false, reason: 'usage_limit' } };
    expect(stepsOf(limited)).toEqual(['install:done', 'signIn:done', 'test:problem']);
    expect(setupSteps(limited)[2].action).toEqual({ kind: 'test', label: 'Test connection again' });
    expect(stepsOf({ ...base, setup: 'failed', checkFailed: true })[0]).toBe('install:problem');
  });

  it('explains a Kimi account without Kimi Code on the test step, and keeps the account and plan links separate', () => {
    const kimi = { provider: 'kimi', installed: true, setup: 'failed', error: { message: 'The test did not work: Kimi stopped without an answer (exit 1). error: failed to run prompt: Prompt turn ended with reason: failed' } };
    expect(setupSteps(kimi)[2].text).toMatch(/free Kimi plan does not include it/);
    const info = planInfo(kimi);
    expect(info.text).toMatch(/free Kimi plan does not include it/);
    expect(info.links[0]).toEqual({ label: 'Create an account', url: AI_PLANS.kimi.signUp });
    expect(failureAdvice({ provider: 'kimi', setup: 'failed', error: { message: 'network down' } })).toBeNull();
    expect(planInfo({ provider: 'xai' })).toBeNull();
  });

  it('says Copilot Free works, and Kimi Code needs a paid membership', () => {
    expect(AI_PLANS.copilot.free).toBe(true);
    expect(AI_PLANS.kimi.free).toBe(false);
    expect(Object.values(AI_PLANS).every((p) => /^https:\/\//.test(p.signUp) && /^https:\/\//.test(p.planLink))).toBe(true);
  });
});
