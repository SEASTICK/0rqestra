import { describe, expect, it } from 'vitest';
import { activityText, agentFor, agentStatusText, freshnessText } from './live-work-ui.mjs';

describe('Live Sync phase 2 text', () => {
  it('names every agent status in words', () => {
    for (const s of ['waiting', 'working', 'waiting_context', 'reviewing', 'done', 'unverified', 'failed', 'blocked', 'stopped']) expect(agentStatusText(s)).toMatch(/[A-Za-z]/);
    expect(agentStatusText('reviewing')).toBe('In review');
  });

  it('says who or which agent did what', () => {
    expect(activityText({ action: 'task_done', agentName: 'Builder', title: 'Add login' }, '@sam')).toBe("@sam's Builder finished “Add login”");
    expect(activityText({ action: 'run_started', title: 'Add login' }, 'You')).toBe('You started a team run “Add login”');
  });

  it('says when the information may be out of date', () => {
    expect(freshnessText({ stale: false, updatedAt: null }, 'reconnecting')).toMatch(/may be out of date/);
    expect(freshnessText({ stale: true, updatedAt: null }, 'live')).toMatch(/may be out of date/);
    const now = Date.parse('2026-12-02T18:10:00Z');
    expect(freshnessText({ stale: false, updatedAt: '2026-12-02T18:09:50Z' }, 'live', now)).toBe('Live. Updated just now.');
    expect(freshnessText({ stale: false, updatedAt: '2026-12-02T18:05:00Z' }, 'live', now)).toBe('Live. Last update 5 min ago.');
  });

  it("finds a teammate's agent for a node in their tree", () => {
    const work = { agents: [{ userId: 'u1', agentId: 'n1', status: 'working' }, { userId: 'u2', agentId: 'n1', status: 'done' }] };
    expect(agentFor(work, 'u2', 'n1').status).toBe('done');
    expect(agentFor(work, 'u3', 'n1')).toBeNull();
    expect(agentFor(null, 'u1', 'n1')).toBeNull();
  });
});
