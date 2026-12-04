// Universal Workspace in the window: words for each kind of location, where Work directly happens,
// and checking the "Add a server folder" and "Add a network folder" forms before anything is sent.
// The main process checks everything again (main/workspace/registry.ts).

export const KIND_LABELS = {
  app: '0rqestra project folder',
  local: 'Folder on this computer',
  github: 'GitHub repository',
  remote: 'Server (SSH)',
  network: 'Network folder',
  cloud: '0rqestra Cloud',
};

export function kindLabel(kind) {
  return KIND_LABELS[kind] || 'Location';
}

// The second line under a location: its folder here, or why it cannot be used from this computer.
export function locationDetail(loc) {
  if (!loc) return '';
  if (loc.kind === 'app') return 'Inside 0rqestra. Team runs always write here first, and you review changes before they reach a real folder.';
  if (loc.available && loc.path) return loc.path;
  return loc.problem || 'Not available on this computer.';
}

// One sentence: where Work directly and the Manager's direct work happen now, and why if the primary
// location could not be used.
export function directSummary(view) {
  if (!view?.direct) return '';
  const primary = (view.locations || []).find((l) => l.primary);
  const where = view.direct.source === 'app' ? 'the project folder inside 0rqestra' : view.direct.dir;
  const base = `Work directly uses ${where}.`;
  if (view.direct.fallbackReason) return `${base} ${primary ? `${primary.label}: ` : ''}${view.direct.fallbackReason}`;
  return base;
}

const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const USER = /^[A-Za-z0-9._-]{1,64}$/;

// "user@host" or "host" in one field, as people usually write it.
export function splitAddress(raw) {
  const s = String(raw || '').trim();
  const at = s.lastIndexOf('@');
  return at > 0 ? { user: s.slice(0, at), host: s.slice(at + 1) } : { user: '', host: s };
}

// Null when the form can be sent, else what to fix.
export function remoteFormProblem(form) {
  const { user, host } = splitAddress(form?.address);
  if (!host) return 'Enter the server, such as dev.example.com or ana@dev.example.com.';
  if (!HOST.test(host)) return 'The server name is not valid.';
  if (user && !USER.test(user)) return 'The user name may only have letters, digits, dot, dash and underscore.';
  const port = String(form?.port ?? '').trim();
  if (port && !(/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) return 'The port is a number from 1 to 65535.';
  const path = String(form?.path || '').trim();
  if (!/^(\/|~)/.test(path)) return 'Enter the folder on the server, starting with / or ~ (for example /srv/app).';
  return null;
}

export function networkFormProblem(form) {
  const uri = String(form?.uri || '').trim();
  if (!uri) return 'Enter the share, such as smb://nas/team or \\\\nas\\team.';
  if (!/^(smb|nfs|https?):\/\//i.test(uri) && !uri.startsWith('\\\\')) return 'Start with smb://, nfs://, https:// or \\\\server\\share.';
  return null;
}

// The protocol a network address implies (\\server\share is SMB on Windows).
export function networkProtocol(uri) {
  const s = String(uri || '').trim().toLowerCase();
  if (s.startsWith('nfs://')) return 'nfs';
  if (s.startsWith('http://') || s.startsWith('https://')) return 'webdav';
  return 'smb';
}

// ---- Shared workspaces (phase 3): how full, and what to say about it ----

export function bytesText(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(1)} GB`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(v < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${Math.ceil(v / 1024)} kB`;
}

// "1.2 GB of 5.0 GB used (24 %). Old versions: 300 MB, removed after 30 days."
export function usageLine(usage) {
  if (!usage) return '';
  const base = `${bytesText(usage.usedBytes)} of ${bytesText(usage.quotaBytes)} used (${Math.round(usage.percent)} %).`;
  if (usage.retentionDays == null) return base;
  return usage.historyBytes > 0 ? `${base} Old versions: ${bytesText(usage.historyBytes)}, removed automatically after ${usage.retentionDays} days or sooner when space runs low.` : `${base} Old versions are removed automatically after ${usage.retentionDays} days.`;
}

// A warning to show, or null: the project near or at its quota, or 0rqestra Cloud as a whole.
export function usageWarning(usage) {
  if (!usage) return null;
  if (usage.warning === 'full') return { level: 'full', text: usage.retentionDays == null ? 'The workspace is full. New and changed files cannot be uploaded until files are removed or the owner gives it more space.' : 'The workspace is full even after removing old versions. New and changed files cannot be uploaded until files are removed or the owner gives it more space.' };
  if (usage.cloudWarning === 'full') return { level: 'full', text: '0rqestra Cloud has no room left right now. Uploads wait; nothing is lost.' };
  if (usage.warning === 'almost_full') return { level: 'almost_full', text: 'The workspace is almost full.' + (usage.retentionDays == null ? '' : ' Old versions are being removed to make room.') };
  if (usage.warning === 'high') return { level: 'high', text: usage.retentionDays == null ? 'The workspace is getting full.' : 'The workspace is getting full; the oldest old versions are removed first to keep room.' };
  if (usage.cloudWarning === 'almost_full') return { level: 'high', text: '0rqestra Cloud is almost full.' };
  return null;
}

export const RETENTION_CHOICES = [7, 30, 90];

// ---- Automatic sync (phase 4): its state in one line, conflicts, and the team's work log ----

// { level: 'ok' | 'busy' | 'warn' | 'off', text } for a shared workspace's sync status.
export function syncLine(status, ws) {
  if (!status) return { level: 'busy', text: 'Getting the workspace ready…' };
  const version = status.version != null ? ` · version ${status.version}` : '';
  const waiting = status.pending ? ` · ${status.pending} change${status.pending === 1 ? '' : 's'} waiting to be sent` : '';
  switch (status.phase) {
    case 'syncing': return { level: 'busy', text: `Syncing…${version}` };
    case 'host_unavailable': return { level: 'warn', text: `${ws?.kind === 'remote' ? "The owner's workspace server is unavailable." : 'The workspace is unavailable.'} Your changes stay on this computer and are sent when it is back${waiting}.` };
    case 'offline': return { level: 'warn', text: `Offline. Your changes stay on this computer and are sent when the connection is back${waiting}.` };
    case 'denied': return { level: 'off', text: status.message || 'Your access to this workspace has ended. Your copy on this computer is kept.' };
    case 'error': return { level: 'warn', text: `Sync stopped: ${status.message || 'unknown problem'}. It is tried again automatically.` };
    default: {
      const conflicts = status.conflicts?.length ? ` · ${status.conflicts.length} file${status.conflicts.length === 1 ? '' : 's'} need${status.conflicts.length === 1 ? 's' : ''} your choice` : '';
      return { level: status.conflicts?.length ? 'warn' : 'ok', text: `${status.readOnly ? 'Receiving changes (read only)' : 'In sync'}${version}${conflicts}${waiting}` };
    }
  }
}

export function conflictText(c, nameOf = (id) => id || 'a teammate') {
  const who = nameOf(c.by);
  if (c.kind === 'deleted_there') return `${who} removed it, and it changed here. Your version is kept.`;
  if (c.kind === 'deleted_here') return `You removed it, and ${who} changed it. Their version is kept aside.`;
  if (c.kind === 'stale_edit') return `Saved here over a newer version from a teammate (an editor still had the old file open), so it was not sent. Both versions are kept.`;
  return `Changed here and by ${who}. Both versions are kept.`;
}

const ACTION_TEXT = { run_started: 'started', task_started: 'started', task_done: 'finished', task_failed: 'failed', task_blocked: 'is blocked on', task_stopped: 'stopped', run_done: 'finished', run_failed: 'failed', run_stopped: 'stopped' };
const REVIEW_TEXT = { requested: 'review requested for', in_review: 'reviewing', approved: 'approved', changes_requested: 'asked for changes to', unverified: 'could not verify' };

// One line of the team's work log, or null for entries not shown as lines (versions).
export function workLine(entry, nameOf = (id) => id || 'A teammate') {
  const i = entry?.info || {};
  const who = nameOf(entry?.actor);
  if (entry?.kind === 'agent.activity') return `${who}${i.agentName ? ` (${i.agentName})` : ''} ${ACTION_TEXT[i.action] || i.action} ${i.title}`;
  if (entry?.kind === 'task.progress') return `${who}: ${i.title}, ${String(i.status).replace('_', ' ')} (${i.done} of ${i.total} done)`;
  if (entry?.kind === 'review.status') return `${i.reviewer || who} ${REVIEW_TEXT[i.status] || i.status} ${i.title}`;
  return null;
}

// Phase 6: the places a new project's files can live, for the workspace selector in New project.
// A provider that cannot be used now is shown disabled with the reason. Deterministic for the same input.
//   teams:  the Teams view status (signed_in, signed_out, unconfigured, …) or null when Teams is absent
//   github: GitHub CLI status ({ installed, signedIn }) or null while it is being checked
export function workspaceProviders({ teams = null, github = null } = {}) {
  const account = teams === 'signed_in' ? null : teams === 'unconfigured' || teams === null ? 'This copy of 0rqestra is not connected to a 0rqestra server.' : 'Sign in to your 0rqestra account first.';
  const gh = github === null ? null : !github.installed ? 'Install the GitHub CLI (gh) first.' : !github.signedIn ? 'Sign in to GitHub first.' : null;
  return [
    { id: 'new', label: 'Start from scratch', detail: 'Files stay in 0rqestra on this computer.', icon: 'spark', available: true, reason: null },
    { id: 'folder', label: 'Local folder', detail: 'A folder on this computer.', icon: 'folder', available: true, reason: null },
    { id: 'github', label: 'GitHub repository', detail: 'Clone one of your repositories.', icon: 'code', available: gh === null, reason: gh },
    { id: 'remote', label: 'Remote server', detail: 'A workspace server you run (https). Invited friends get the files automatically.', icon: 'tree', available: account === null, reason: account },
    { id: 'cloud', label: '0rqestra Cloud', detail: 'Stored for your team in 0rqestra Cloud. Invited friends get the files automatically.', icon: 'upload', available: account === null, reason: account },
    { id: 'network', label: 'Network storage', detail: 'A mounted network share (SMB, NFS or WebDAV).', icon: 'folder', available: true, reason: null },
  ];
}
