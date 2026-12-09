import { describe, expect, it } from 'vitest';
import { runNeedsAttention } from './live-chat.mjs';

describe('compact run status', () => {
  it('does not announce routine successful or ongoing work', () => {
    expect(runNeedsAttention({ status: 'done', tasks: [{ status: 'done' }] })).toBe(false);
    expect(runNeedsAttention({ status: 'running', tasks: [{ status: 'working' }] })).toBe(false);
  });
  it('surfaces failures, stopped and unverified work, and integration problems', () => {
    for (const status of ['failed', 'stopped']) expect(runNeedsAttention({ status })).toBe(true);
    for (const status of ['failed', 'blocked', 'unverified', 'stopped', 'waiting_context']) expect(runNeedsAttention({ status: 'done', tasks: [{ status }] })).toBe(true);
    expect(runNeedsAttention({ status: 'done', integration: { state: 'failed' } })).toBe(true);
    expect(runNeedsAttention({ status: 'done', capacity: [{ kind: 'provider' }] })).toBe(true);
  });
});
