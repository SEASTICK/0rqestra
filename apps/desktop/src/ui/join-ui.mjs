// Accept & Join Project in the window (main/teams/project-join.ts does the work). What the join
// panel shows: invitations waiting for an answer, then joins that are working, wait for a sign-in or
// failed. A join that is "joined" is not shown: the window opens the project at once.

export function incomingInvites(view) {
  if (view?.status !== 'signed_in') return [];
  const joining = new Set((view.joins || []).map((j) => j.inviteId));
  return (view.projectInvites || []).filter((i) => i.direction === 'incoming' && !joining.has(i.id));
}

export function visibleJoins(view) {
  return (view?.joins || []).filter((j) => j.state !== 'joined');
}

export function joinsToOpen(view, done) {
  return (view?.joins || []).filter((j) => j.state === 'joined' && j.localProjectId && j.sharedProjectId && !done.has(j.inviteId));
}

const STEP_TEXT = { membership: 'Checking your membership…', workspace: 'Reading the project’s workspace…', provision: 'Connecting the workspace…', open: 'Opening…' };

// The line under a join, with the clone's progress when there is one.
export function joinLine(join, checkout) {
  if (!join) return '';
  if (join.state === 'working') {
    const p = join.step === 'provision' ? checkout?.progress : null;
    if (p?.message) return p.percent != null ? `${p.message} ${p.percent}%` : p.message;
    return join.message || STEP_TEXT[join.step] || 'Joining…';
  }
  return join.message || '';
}

// Which buttons a join offers: never a folder, repository, branch or server choice.
export function joinActions(join) {
  if (!join) return [];
  if (join.state === 'needs_sign_in') return ['sign_in'];
  if (join.state === 'needs_github') return ['github', 'retry'];
  if (join.state === 'failed') return join.retryable ? ['retry', 'dismiss'] : ['dismiss'];
  return [];
}

export function joinTitle(join) {
  const name = join?.projectName || 'the project';
  switch (join?.state) {
    case 'working': return `Joining ${name}`;
    case 'needs_sign_in': return `Sign in to finish joining ${name}`;
    case 'needs_github': return `GitHub sign-in needed for ${name}`;
    case 'failed': return `Could not join ${name}`;
    default: return name;
  }
}
