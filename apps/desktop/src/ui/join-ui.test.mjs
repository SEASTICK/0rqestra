import { describe, expect, it } from 'vitest';
import { incomingInvites, joinActions, joinLine, joinsToOpen, joinTitle, visibleJoins } from './join-ui.mjs';

const join = (over) => ({ inviteId: 'i1', sharedProjectId: 'p1', projectName: 'Site', state: 'working', step: 'membership', message: '', retryable: true, localProjectId: null, ...over });

describe('Accept & Join Project in the window', () => {
  it('lists incoming invitations, minus those already joining', () => {
    const view = { status: 'signed_in', projectInvites: [{ id: 'i1', direction: 'incoming' }, { id: 'i2', direction: 'incoming' }, { id: 'i3', direction: 'outgoing' }], joins: [join()] };
    expect(incomingInvites(view).map((i) => i.id)).toEqual(['i2']);
    expect(incomingInvites({ status: 'signed_out', projectInvites: [{ id: 'x', direction: 'incoming' }] })).toEqual([]);
  });

  it('opens joined projects once, and shows the rest', () => {
    const view = { joins: [join({ state: 'joined', localProjectId: 'shared-p1' }), join({ inviteId: 'i2', state: 'needs_github' })] };
    expect(joinsToOpen(view, new Set()).map((j) => j.inviteId)).toEqual(['i1']);
    expect(joinsToOpen(view, new Set(['i1']))).toEqual([]);
    expect(visibleJoins(view).map((j) => j.inviteId)).toEqual(['i2']);
  });

  it('shows clone progress while connecting, and the reason otherwise', () => {
    expect(joinLine(join({ step: 'provision', message: 'Connecting…' }), { progress: { message: 'Cloning seastick/site: receiving objects…', percent: 40 } })).toBe('Cloning seastick/site: receiving objects… 40%');
    expect(joinLine(join({ step: 'membership' }), null)).toBe('Checking your membership…');
    expect(joinLine(join({ state: 'failed', message: 'GitHub could not be reached.' }))).toBe('GitHub could not be reached.');
  });

  it('offers only sign-ins, Retry and Dismiss: never a folder or repository choice', () => {
    expect(joinActions(join({ state: 'needs_sign_in' }))).toEqual(['sign_in']);
    expect(joinActions(join({ state: 'needs_github' }))).toEqual(['github', 'retry']);
    expect(joinActions(join({ state: 'failed' }))).toEqual(['retry', 'dismiss']);
    expect(joinActions(join({ state: 'failed', retryable: false }))).toEqual(['dismiss']);
    expect(joinActions(join())).toEqual([]);
    expect(joinTitle(join({ state: 'needs_github' }))).toBe('GitHub sign-in needed for Site');
  });
});
