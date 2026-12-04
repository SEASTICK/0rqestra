import { describe, expect, it } from 'vitest';
import { splitQuestion } from './confirm-ui.mjs';

describe('the confirm dialog', () => {
  it('makes the first paragraph the heading and the rest the explanation', () => {
    expect(splitQuestion('Remove @kim from your friends?\n\nPending invitations are cancelled.\n\nProjects stay.')).toEqual({
      title: 'Remove @kim from your friends?',
      body: ['Pending invitations are cancelled.', 'Projects stay.'],
    });
  });
  it('has no explanation for a one-line question', () => {
    expect(splitQuestion('Revoke all?')).toEqual({ title: 'Revoke all?', body: [] });
  });
});
