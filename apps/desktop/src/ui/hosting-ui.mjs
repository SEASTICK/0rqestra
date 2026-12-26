// A hosted project in the window (the Run, Stop, Restart, Deploy, Share, Copy Link, Open in Browser and Local / Remote
// controls): which state it is in, which buttons make sense right then, and what to show. Plain functions over the status the
// hosting backend reports (apps/cloud/src/hosting/controller.ts), so the buttons can never offer something the project cannot do.
// Shown by HostingBar.jsx, in the preview panel.

export const HOST_STATES = ['not_deployed', 'queued', 'building', 'starting', 'running', 'updating', 'stopped', 'failed'];

export const HOST_LABEL = {
  not_deployed: 'Not deployed',
  queued: 'Queued',
  building: 'Building',
  starting: 'Starting',
  running: 'Running',
  updating: 'Updating',
  stopped: 'Stopped',
  failed: 'Failed',
};

// States where something is going on and the controls wait.
export const HOST_BUSY = ['queued', 'building', 'starting', 'updating'];

export const HOST_ACCESS_LABEL = { private: 'Only you', shared: 'Project members', public: 'Anyone with the link' };

const state = (status) => (HOST_STATES.includes(status?.state) ? status.state : 'not_deployed');

// Which controls are enabled. A project that is seen inside the app (`view.inApp`) has no address: whoever may see it opens it here, and there is nothing to
// share. Elsewhere Share, Copy Link and Open need an address that works (running, or updating while the old version
// still serves) and a project the person owns: links and access are the owner's. Others it is shared with can open it and, as editors, control it. Deploy is possible whenever nothing is in
// progress; Restart and Stop only for a project that exists.
export function hostControls(view, { where = 'remote', canEdit = true, hasFiles = false } = {}) {
  const s = state(view);
  const busy = HOST_BUSY.includes(s) || ['queued', 'running'].includes(view?.pending?.status);
  const owned = view?.owned !== false;
  // Everyone a project is shared with, except a viewer (`canEdit` false), controls its hosting; links and access stay with the owner.
  const control = (owned || view?.access === 'shared') && canEdit;
  const inApp = view?.inApp === true;
  const live = (s === 'running' || (s === 'updating' && view?.version != null)) && (inApp || Boolean(view?.url));
  const remote = where === 'remote';
  return {
    run: remote && control && !busy && (s === 'stopped' || s === 'failed') && Boolean(view?.versions?.length),
    stop: remote && control && s === 'running' && !busy,
    restart: remote && control && (s === 'running' || s === 'failed') && !busy,
    deploy: remote && control && !busy,
    share: remote && owned && live && !inApp,
    // Testers are the owner's to invite, where the app is seen in a window here.
    testers: remote && owned && live && inApp,
    copyLink: remote && owned && live && !inApp,
    // Opening asks the database whether this person may; it is offered to everyone who sees the project.
    open: remote && live,
    rollback: remote && control && !busy && (view?.versions?.length ?? 0) > 1,
    // The project's files are the shared project's, not the hosting's: they open whatever the hosting is doing, also when nothing is deployed or it
    // failed, and for every member (the file view itself decides what each may do). Only a shared app has them.
    openFiles: hasFiles,
    // Logs and secrets are for the people who run the project: the owner, and the editors of the project it is shared with.
    buildLog: remote && control,
    runtimeLog: remote && control,
    secrets: remote && control,
    // After a first deploy the same button puts the project's current files on the server again.
    deployLabel: (view?.versions?.length ?? 0) > 0 || view?.version != null ? 'Redeploy' : 'Deploy',
  };
}

// How a product of the project is hosted (the props of HostingBar): a shared one under its own name, the same for every member, and `root`, the folder it lies in, so
// that a deploy puts that product on the server and not the rest of the project. null for what cannot be hosted, such as a report.
// An app with nothing to run on this computer: a shared node without files here, or one that is only in the project's cloud copy.
export const runsElsewhere = (product) => Boolean(product?.shared?.remoteOnly || product?.cloudOnly);

export function hostedProduct(product) {
  if (!product?.projectId || !['web', 'app'].includes(product.kind)) return null;
  const { sharedProjectId, key } = product.shared ?? {};
  return { projectId: product.shared ? `${sharedProjectId}-${key}` : product.projectId, shared: product.shared ? { sharedProjectId, key } : null, root: product.folder || null };
}

// What the preview panel shows while "Remote" is chosen, for an app this window can show itself: the running app on Orqestra's servers,
// or why there is none. A paused app is not shown: looking at a project must not start it. Null keeps the copy on this computer:
// "Local" chosen, nothing deployed yet, or an app opened in a browser.
export function remoteStage(view, where = 'remote') {
  const s = state(view);
  if (where !== 'remote' || view?.inApp !== true || s === 'not_deployed') return null;
  const live = (s === 'running' && !view.asleep) || (s === 'updating' && view.version != null);
  return { live, version: live ? view.version ?? null : null, line: hostLine(view) };
}

// The one line under the project's name: the state, and the reason when something went wrong.
export function hostLine(status) {
  const s = state(status);
  if (s === 'failed' || (s === 'running' && status?.lastError)) {
    const why = String(status?.lastError || '').trim().slice(0, 240);
    return why ? `${HOST_LABEL[s]}: ${why}` : HOST_LABEL[s];
  }
  if (s === 'running' && status?.asleep) return 'Paused to save resources · starts when someone opens it';
  if (s === 'running' && status?.version) return `${HOST_LABEL[s]} · version ${status.version}`;
  return HOST_LABEL[s];
}

// Why the latest command did not happen, when the state line does not already say so: a deploy that is turned away before anything is
// built (no files yet, no room for another project) leaves the project's state as it was, and would otherwise end without a word.
const COMMAND = { deploy: 'Deploy', start: 'Run', stop: 'Stop', restart: 'Restart', rollback: 'Previous version' };
export function requestProblem(view) {
  const p = view?.pending;
  const cut = (t) => String(t || '').trim().slice(0, 240);
  const why = p?.status === 'failed' ? cut(p.message) : '';
  if (!why || why === cut(view.lastError)) return null;
  return `${COMMAND[p.action] ?? 'The last command'} failed: ${why}`;
}

// Whether the running version is built from the files the members see now, and what a deploy would leave out. `status.workspaceVersion` is the workspace version
// the running version was built from (the worker says it); `live` is this computer's live view of the project (head: the workspace version it has read; sync:
// changes made here that are not in the workspace yet, and files changed on both sides). A deploy reads the workspace, never this computer's folder.
// Returns lines {level: 'ok' | 'info' | 'warn', text}; none when there is nothing to say.
export function sourceNote(status, live) {
  if (!live) return [];
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const notes = [];
  const conflicts = Number.isSafeInteger(live.sync?.conflicts) ? live.sync.conflicts : 0;
  const pending = Number.isSafeInteger(live.sync?.pending) ? live.sync.pending : 0;
  if (conflicts > 0) notes.push({ level: 'warn', text: `${count(conflicts, 'file was', 'files were')} changed on both sides and ${conflicts === 1 ? 'is' : 'are'} waiting for a choice. A deploy uses the workspace's version.` });
  if (pending > 0) notes.push({ level: 'warn', text: `${count(pending, 'change', 'changes')} on this computer ${pending === 1 ? 'is' : 'are'} not in the workspace yet. A deploy will not include ${pending === 1 ? 'it' : 'them'}.` });
  const built = Number.isSafeInteger(status?.workspaceVersion) && status.workspaceVersion >= 0 ? status.workspaceVersion : null;
  const head = Number.isSafeInteger(live.head) && live.head >= 0 ? live.head : null;
  if (built !== null && ['running', 'updating', 'stopped'].includes(status?.state)) {
    if (head === null) notes.push({ level: 'info', text: `Built from workspace version ${built}.` });
    else if (head > built) notes.push({ level: 'warn', text: `Built from workspace version ${built}; the files are at ${head} now. Redeploy to update.` });
    else if (head === built) notes.push({ level: 'ok', text: `Built from the current files (workspace version ${built}).` });
    else notes.push({ level: 'info', text: `Built from workspace version ${built}; this computer has read up to ${head}.` });
  }
  return notes;
}

// Whether an app that was never deployed is started without anyone pressing Deploy: in a project made for 0rqestra Cloud (`wanted`: the
// project's owner), once its files are in the workspace and nothing here waits to be sent. A request that was made or refused is not repeated.
export function startsByItself(view, live, { wanted = false, canEdit = true, shared = null } = {}) {
  if (!wanted || !canEdit || !shared || view?.state !== 'not_deployed' || view.pending || view.lastError) return false;
  // The sync state, not `head`: the Live view reads its change list only while it is on, and it is off in a new project.
  const sync = live?.sync;
  return Boolean(sync) && sync.files > 0 && !sync.pending && !sync.conflicts;
}

// What the running app takes of the server, against its limits. A figure the worker could not read is left out.
export function usageLine(status) {
  const u = status?.state === 'running' && !status.asleep ? status.usage : null;
  if (!u) return null;
  const of = (used, limit, unit) => (Number.isFinite(used) && Number.isFinite(limit) ? `${used} of ${limit} ${unit}` : null);
  const parts = [Number.isFinite(u.cpuPercent) ? `CPU ${u.cpuPercent}%` : null, of(u.memoryMb, u.memoryLimitMb, 'MB') && `Memory ${of(u.memoryMb, u.memoryLimitMb, 'MB')}`, of(u.diskMb, u.diskLimitMb, 'MB') && `Disk ${of(u.diskMb, u.diskLimitMb, 'MB')}`];
  return parts.filter(Boolean).join(' · ') || null;
}

// The address to show and copy, only while it works and only when it is a https address we recognise.
export function hostAddress(status, url) {
  const live = HOST_STATES.includes(status?.state) && (status.state === 'running' || (status.state === 'updating' && status.version != null));
  if (!live || status.inApp === true || typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

// What Share offers, in order, with who can open at each level.
export function shareChoices(access) {
  return ['private', 'shared', 'public'].map((id) => ({ id, label: HOST_ACCESS_LABEL[id], current: id === access, confirm: id === 'public' }));
}

// A short text for the project's last lines (build or runtime), safe to show: control characters out, long lines cut.
export function hostLogLines(lines, max = 200) {
  // eslint-disable-next-line no-control-regex
  return (Array.isArray(lines) ? lines : []).slice(-max).map((l) => String(l).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 400));
}

// What the build log panel and the runtime log panel show. `result` is what the window got from hosting:logs ({ entries }); `picked` is the build
// attempt chosen (default the newest). Build and runtime are two panels with two sources and are never mixed.
export function buildLogPanel(result, picked = null, view = null) {
  const entries = Array.isArray(result?.entries) ? result.entries : [];
  if (entries.length === 0) {
    const why = state(view) === 'not_deployed' ? 'Nothing has been built yet. Deploy the project to build it.' : 'No build log has arrived yet. It appears when the build has finished a step.';
    return { title: 'Build log', picks: [], lines: [], empty: why, status: null };
  }
  const newest = Math.max(...entries.map((e) => e.attempt));
  const chosen = entries.find((e) => e.attempt === picked) ?? entries.find((e) => e.attempt === newest);
  const outcome = (e) => (e.ok === true ? 'succeeded' : e.ok === false ? 'failed' : 'running');
  return {
    title: 'Build log',
    picks: entries.map((e) => ({ attempt: e.attempt, selected: e.attempt === chosen.attempt, label: `Build ${e.attempt} · ${outcome(e)}${e.attempt === newest ? ' · latest' : ''}` })),
    lines: hostLogLines(chosen.lines),
    empty: chosen.lines.length === 0 ? 'This build printed nothing.' : null,
    status: `Build ${chosen.attempt} ${outcome(chosen)}`,
  };
}

export function runtimeLogPanel(result, view = null) {
  const lines = hostLogLines(result?.entries?.[0]?.lines);
  const s = state(view);
  if (lines.length) return { title: 'Runtime log', lines, empty: null, status: s === 'running' ? 'Live' : s === 'stopped' ? 'Stopped: the last lines it printed' : s === 'failed' ? 'Failed: the last lines it printed' : HOST_LABEL[s] };
  const empty = {
    not_deployed: 'Nothing runs yet. Deploy the project first.',
    queued: 'Nothing runs yet: the deploy is waiting for the hosting worker.',
    building: 'Nothing runs yet: it is still being built.',
    starting: 'It is starting. What it prints appears here.',
    updating: 'The new version is starting. What it prints appears here.',
    running: 'It has not printed anything yet.',
    stopped: 'It is stopped, and it printed nothing.',
    failed: 'It failed before it printed anything. The build log may say why.',
  }[s];
  return { title: 'Runtime log', lines: [], empty, status: HOST_LABEL[s] };
}
