// The New project wizard's decisions (NewProject.jsx): the steps, which choices can be made now and why
// not, when Next is allowed, the summary, and the create plan with Retry / Continue without it. Nothing here
// talks to the main process, so every rule is unit-tested.

export const STEPS = [
  { id: 'name', title: 'Name' },
  { id: 'storage', title: 'Where the files live' },
  { id: 'repo', title: 'Repository' },
  { id: 'team', title: 'Friends and team' },
  { id: 'create', title: 'Create' },
];
// "Add repository" on an existing project: the same repository step, then Create.
export const REPO_ONLY_STEPS = [STEPS[2], STEPS[4]];

export const NEW_STATE = { name: '', description: '', storage: null, folder: null, endpoint: '', repo: null, existing: null, owner: null, repoName: '', repoNameTouched: false, visibility: null, nameFree: null, invite: false, team: 'none' };

const HTTPS = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/?$/;
export const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

// A repository name from the project's name: lower-case words joined with "-".
export function repoNameFrom(name) {
  return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100);
}

export function repoNameProblem(name) {
  if (!name) return 'Enter a repository name.';
  if (!REPO_NAME.test(name) || /^\.+$/.test(name) || name.endsWith('.git')) return 'Use letters, digits, - _ and . (at most 100).';
  return null;
}

// Step 2's cards. teams: the account status (signed_in, signed_out, unconfigured, …) or null without Teams.
export function storageChoices({ teams = null } = {}) {
  const account = teams === 'signed_in' ? null : teams === 'unconfigured' || teams === null ? 'This copy of 0rqestra is not connected to a 0rqestra server.' : 'Sign in to your 0rqestra account first.';
  const canSignIn = teams !== null && teams !== 'unconfigured' && teams !== 'signed_in';
  return [
    { id: 'local', label: 'This computer', detail: 'A folder on this computer. You can pick any folder, also an existing checkout.', icon: 'folder', available: true, reason: null },
    { id: 'cloud', label: '0rqestra Cloud', detail: 'Stored on the 0rqestra server, so invited friends get the files automatically.', icon: 'upload', available: account === null, reason: account, signIn: canSignIn },
    { id: 'server', label: 'Your own server', detail: 'A workspace server you run (https). Invited friends get the files automatically.', icon: 'tree', available: account === null, reason: account, signIn: canSignIn },
  ];
}

// GitHub CLI's state as a reason, or null when it is ready. github: { installed, signedIn } or null while checking.
export function githubProblem(github) {
  if (github === null || github === undefined) return 'Checking GitHub CLI…';
  if (!github.installed) return 'GitHub CLI (gh) is not installed.';
  if (!github.signedIn) return 'GitHub CLI is not signed in.';
  return null;
}

// Step 3's choices. checkout: the chosen folder's git state ({ git, repo }) or null.
export function repoChoices({ github = null, storage = 'local', folder = null } = {}) {
  const gh = githubProblem(github);
  const hasRemote = Boolean(folder?.repo);
  const isRepo = Boolean(folder?.git);
  return [
    { id: 'new-github', label: 'Create a new GitHub repository', detail: 'Created under your account or an organization; the folder becomes its first commit.', icon: 'plus', available: !gh && !hasRemote, reason: gh || (hasRemote ? `This folder is already a checkout of ${folder.repo}. Use “Add an existing repository”.` : null), fix: gh && github ? (github.installed ? 'signIn' : 'install') : null },
    { id: 'existing', label: 'Add an existing repository', detail: hasRemote ? `This folder is a checkout of ${folder.repo}: use it.` : 'Clone one of your GitHub repositories.', icon: 'code', available: hasRemote || (!gh && storage === 'local' && !folder), reason: hasRemote ? null : gh || (storage !== 'local' ? 'Cloning goes to a folder on this computer; choose “This computer” in step 2.' : folder ? 'A folder is already chosen in step 2. Clear it to clone a repository instead.' : null), fix: !hasRemote && gh && github ? (github.installed ? 'signIn' : 'install') : null },
    { id: 'local-git', label: 'Local git only', detail: isRepo ? 'This folder already has version history; it is kept as it is.' : 'Version history in the folder (git init), nothing on GitHub.', icon: 'clock', available: true, reason: null },
    { id: 'none', label: 'No repository', detail: 'Skip it. You can add one later from the project’s ⋯ menu → Add repository.', icon: 'close', available: true, reason: null },
  ];
}

// How the repository and the cloud copy relate, for Cloud or your own server.
export function syncNote(storage) {
  if (storage !== 'cloud' && storage !== 'server') return null;
  return 'The cloud keeps the working files in sync for invited friends; the repository is where commits are pushed. The .git folder is never synced, so each person commits and pushes from their own copy and the two never write the same files.';
}

// Why Next is blocked on this step, or null.
export function stepProblem(step, s, ctx = {}) {
  if (step === 'name') return s.name.trim() ? null : 'Enter a project name.';
  if (step === 'storage') {
    if (!s.storage) return 'Choose where the files live.';
    const c = storageChoices(ctx).find((x) => x.id === s.storage);
    if (!c?.available) return c?.reason || 'That choice is not available.';
    if (s.storage === 'server' && !HTTPS.test(s.endpoint.trim())) return 'Enter your server’s https:// address.';
    return null;
  }
  if (step === 'repo') {
    if (!s.repo) return 'Choose a repository option.';
    const c = repoChoices({ github: ctx.github ?? null, storage: s.storage || 'local', folder: s.folder }).find((x) => x.id === s.repo);
    if (!c?.available) return c?.reason || 'That choice is not available.';
    if (s.repo === 'new-github') {
      if (!s.owner) return 'Choose the account or organization.';
      const bad = repoNameProblem(s.repoName);
      if (bad) return bad;
      if (!s.visibility) return 'Choose Private or Public.';
      if (s.nameFree === false) return `${s.owner}/${s.repoName} already exists. Choose another name.`;
      if (s.nameFree !== true) return 'Checking that the name is free…';
    }
    if (s.repo === 'existing' && !s.existing) return 'Choose the repository.';
    return null;
  }
  return null;
}

export function canGoNext(steps, index, s, ctx) {
  const step = steps[index];
  return Boolean(step) && step.id !== 'create' && !stepProblem(step.id, s, ctx);
}

const STORAGE_TEXT = { local: 'This computer', cloud: '0rqestra Cloud', server: 'Your own server' };

// The summary before Create: exactly what will be made, with every outward-facing step spelled out.
export function summary(s, ctx = {}) {
  const rows = [];
  if (!ctx.repoOnly) {
    rows.push(['Name', s.description.trim() ? `${s.name.trim()} — ${s.description.trim()}` : s.name.trim()]);
    rows.push(['Files', s.storage === 'local' ? `This computer: ${s.folder?.path || ctx.defaultPath || '0rqestra’s projects folder'}` : s.storage === 'server' ? `Your own server: ${s.endpoint.trim()}` : STORAGE_TEXT[s.storage] || '—']);
  }
  if (s.repo === 'new-github') rows.push(['Repository', `Create ${s.visibility === 'public' ? 'PUBLIC' : 'PRIVATE'} repository github.com/${s.owner}/${s.repoName}, connect it as the remote, commit what is in the folder and push it.`]);
  else if (s.repo === 'existing') rows.push(['Repository', s.existing?.kind === 'remote' ? `Use the folder’s existing remote (${s.existing.fullName}).` : `Clone ${s.existing?.fullName} to this computer.`]);
  else if (s.repo === 'local-git') rows.push(['Repository', 'Local git only (git init). Nothing is sent to GitHub.']);
  else rows.push(['Repository', 'None for now.']);
  if (!ctx.repoOnly) {
    rows.push(['Team', s.team === 'starter' ? 'A starting team: Planner, two Builders and a Reviewer.' : 'Just the Manager (add a team any time).']);
    rows.push(['Friends', s.invite ? 'Open the invite dialog when the project is ready.' : 'No invites now.']);
  }
  return rows;
}

// What Create does, in order. Each step is { id, label }.
export function createPlan(s, ctx = {}) {
  const steps = [];
  if (!ctx.repoOnly) {
    if (s.storage === 'local' && !(s.repo === 'existing' && s.existing?.kind === 'clone')) steps.push({ id: 'folder', label: s.folder ? 'Use the folder' : 'Create folder' });
    if (s.storage === 'cloud' || s.storage === 'server') steps.push({ id: 'storage', label: s.storage === 'cloud' ? 'Set up storage in 0rqestra Cloud' : 'Set up storage on your server' });
  }
  if (s.repo === 'new-github') { steps.push({ id: 'repo', label: `Create github.com/${s.owner}/${s.repoName}` }); steps.push({ id: 'push', label: 'First commit and push' }); }
  else if (s.repo === 'existing') steps.push({ id: 'repo', label: s.existing?.kind === 'remote' ? 'Use the existing remote' : `Clone ${s.existing?.fullName}` });
  else if (s.repo === 'local-git') steps.push({ id: 'repo', label: 'Start version history (git init)' });
  if (!ctx.repoOnly && s.team === 'starter') steps.push({ id: 'team', label: 'Add the starting team' });
  if (!ctx.repoOnly && s.invite) steps.push({ id: 'invites', label: 'Invite friends' });
  return steps;
}

// ---- Running the plan: one step at a time; a failure stops and offers Retry or Continue without it ----

export function startRun(plan) {
  return { steps: plan.map((p) => ({ ...p, status: 'pending', message: null })), done: false };
}

const update = (run, id, patch) => ({ ...run, steps: run.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)) });

// The next step to run, or null when the run is stopped at a failure or finished.
export function nextStep(run) {
  if (run.steps.some((s) => s.status === 'failed' || s.status === 'running')) return null;
  return run.steps.find((s) => s.status === 'pending') || null;
}

// A step that depends on another: the push needs the repository.
const NEEDS = { push: 'repo' };

// Continue without the failed step: it is skipped, and so is whatever needs it.
export function skipFailed(run) {
  const failed = run.steps.find((s) => s.status === 'failed');
  if (!failed) return run;
  let next = update(run, failed.id, { status: 'skipped' });
  for (const s of next.steps) if (NEEDS[s.id] === failed.id && s.status === 'pending') next = update(next, s.id, { status: 'skipped', message: `Skipped: it needs “${failed.label}”.` });
  return next;
}

export function retryFailed(run) {
  const failed = run.steps.find((s) => s.status === 'failed');
  return failed ? update(run, failed.id, { status: 'pending', message: null }) : run;
}

// Runs pending steps until one fails or all are done. exec(step) does the work; onUpdate gets each new state.
export async function drive(run, exec, onUpdate = () => {}) {
  let current = run;
  for (let step = nextStep(current); step; step = nextStep(current)) {
    current = update(current, step.id, { status: 'running' });
    onUpdate(current);
    try {
      const note = await exec(step);
      current = update(current, step.id, { status: 'done', message: typeof note === 'string' ? note : null });
    } catch (error) {
      current = update(current, step.id, { status: 'failed', message: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
    onUpdate(current);
  }
  current = { ...current, done: !current.steps.some((s) => s.status === 'failed') };
  onUpdate(current);
  return current;
}

// What to tell the person after the run: nothing when everything worked, else what was skipped.
export function runOutcome(run) {
  const skipped = run.steps.filter((s) => s.status === 'skipped');
  if (!skipped.length) return null;
  return `The project was created without: ${skipped.map((s) => s.label).join(', ')}. ${skipped.some((s) => s.id === 'repo' || s.id === 'push') ? 'Add a repository later from the project’s ⋯ menu.' : ''}`.trim();
}

// Arrow keys move the choice in a group of cards (radio group), skipping unavailable ones.
export function moveChoice(choices, current, key) {
  const usable = choices.filter((c) => c.available);
  if (!usable.length) return current;
  const at = usable.findIndex((c) => c.id === current);
  if (key === 'ArrowDown' || key === 'ArrowRight') return usable[(at + 1 + usable.length) % usable.length].id;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return usable[(at - 1 + usable.length * 2) % usable.length].id;
  return current;
}
