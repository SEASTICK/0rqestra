// Sidebar helpers: the "Usage left" button with its low-usage dot and popup, and the collapsible
// Projects heading. The rows come from usageRows (live-chat.mjs), the same rows Settings → Alerts & Billing
// (UsagePanel in Activity.jsx) shows, so both places agree.
import { usageRows } from './live-chat.mjs';

// Orange under 30 % left, red under 10 % left.
export const WARN_BELOW = 30;
export const LOW_BELOW = 10;

// 'low' (red), 'warn' (orange) or null for one window's % left.
export function usageLevel(left) {
  const n = Number(left);
  if (!Number.isFinite(n)) return null;
  if (n < LOW_BELOW) return 'low';
  if (n < WARN_BELOW) return 'warn';
  return null;
}

// The line shown for an AI whose usage is not known yet.
export function usageUnknownText(provider) {
  if (provider === 'claude') return 'Not known yet. Claude reports it when it answers.';
  if (provider === 'gemini') return 'Not reported yet. Gemini shows it after you sign in with your Google account.';
  return 'Not reported yet';
}

// One row per connected AI, each window with its level, or the "not known yet" line.
export function usageView(statuses, now = Date.now()) {
  return usageRows(statuses, now).map((row) => ({
    ...row,
    windows: row.windows.map((w) => ({ ...w, level: usageLevel(w.left) })),
    unknown: row.windows.length === 0 ? usageUnknownText(row.provider) : null,
  }));
}

// The dot on the button: the lowest window of any connected AI decides. { level, names } or null.
export function usageDot(rows) {
  let lowest = null;
  const names = [];
  for (const row of rows || []) {
    const min = row.windows.reduce((m, w) => Math.min(m, w.left), Infinity);
    const level = usageLevel(min);
    if (!level) continue;
    names.push(row.name);
    if (lowest === null || min < lowest) lowest = min;
  }
  return lowest === null ? null : { level: usageLevel(lowest), names };
}

// The button's aria-label, with the dot's meaning in words.
export function usageButtonLabel(dot) {
  if (!dot) return 'Usage left';
  const who = dot.names.length === 1 ? `${dot.names[0]} is` : `${dot.names.slice(0, -1).join(', ')} and ${dot.names[dot.names.length - 1]} are`;
  return `Usage left — ${who} ${dot.level === 'low' ? 'very low' : 'low'}`;
}

// The Projects heading is open or closed, remembered across restarts.
export const PROJECTS_OPEN_KEY = 'orqestra-nav-projects-open';
export function readProjectsOpen(storage) {
  try { return storage?.getItem(PROJECTS_OPEN_KEY) !== '0'; } catch { return true; }
}
export function saveProjectsOpen(storage, open) {
  try { storage?.setItem(PROJECTS_OPEN_KEY, open ? '1' : '0'); return true; } catch { return false; }
}

// The projects listed under the Projects heading: all of them when open; when closed, only the one you are in,
// so it stays reachable. Pinned projects are listed under Pinned and never here.
export function shownProjects(projects, open, currentId) {
  if (open) return projects;
  return (projects || []).filter((p) => p.id === currentId);
}
