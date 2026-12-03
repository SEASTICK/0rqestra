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
