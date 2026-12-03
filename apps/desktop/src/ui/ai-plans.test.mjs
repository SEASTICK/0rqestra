import { describe, expect, it } from 'vitest';
import { AI_PLANS, failureAdvice, setupSteps } from './ai-plans.mjs';

const states = (account) => setupSteps(account).map((s) => s.state);

describe('the steps to a working AI', () => {
  it('starts at the step the person is on', () => {
    expect(states({ provider: 'copilot', setup: 'missing' })).toEqual(['current', 'todo', 'todo', 'todo']);
    expect(states({ provider: 'copilot', setup: 'signed_out' })).toEqual(['current', 'done', 'todo', 'todo']);
    expect(states({ provider: 'claude', setup: 'signed_in', lastTest: { ok: true } })).toEqual(['done', 'done', 'done', 'done']);
    expect(states({ provider: 'claude', setup: 'signed_in', lastTest: null })).toEqual(['done', 'done', 'done', 'current']);
    expect(setupSteps({ provider: 'xai', setup: 'missing' })).toEqual([]);
  });

  it('sends a Kimi account without Kimi Code back to the account step, with the reason and the links', () => {
    const kimi = { provider: 'kimi', setup: 'failed', error: { message: 'The test did not work: Kimi stopped without an answer (exit 1). error: failed to run prompt: Prompt turn ended with reason: failed' } };
    const [account, install, signIn, test] = setupSteps(kimi);
    expect(account).toMatchObject({ state: 'current', problem: true });
    expect(account.text).toMatch(/free Kimi plan does not include it/);
    expect(account.links).toEqual([{ label: 'See the plans', url: AI_PLANS.kimi.planLink }]);
    expect([install.state, signIn.state, test.state]).toEqual(['done', 'done', 'todo']);
    expect(failureAdvice({ provider: 'kimi', setup: 'failed', error: { message: 'network down' } })).toBeNull();
  });

  it('says Copilot Free works, and Kimi Code needs a paid membership', () => {
    expect(AI_PLANS.copilot.free).toBe(true);
    expect(AI_PLANS.kimi.free).toBe(false);
    expect(Object.values(AI_PLANS).every((p) => /^https:\/\//.test(p.signUp) && /^https:\/\//.test(p.planLink))).toBe(true);
  });
});
