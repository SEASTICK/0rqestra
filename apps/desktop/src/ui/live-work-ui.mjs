// Text for Live Sync phase 2 in the Team Bridge: teammates' agent status and the activity feed.
// Every status is shown in words, never by colour alone.

export const AGENT_STATUS_TEXT = {
  waiting: 'Waiting',
  working: 'Working',
  waiting_context: 'Needs files',
  reviewing: 'In review',
  done: 'Done',
  unverified: 'Done, not verified',
  failed: 'Failed',
  blocked: 'Blocked',
  stopped: 'Stopped',
};

const ACTION_TEXT = {
  run_started: 'started a team run',
  task_started: 'started',
  task_done: 'finished',
  task_failed: 'failed',
  task_blocked: 'is blocked on',
  task_stopped: 'stopped',
  run_done: 'finished the team run',
  run_failed: 'team run failed',
  run_stopped: 'stopped the team run',
};

export function agentStatusText(status) {
  return AGENT_STATUS_TEXT[status] || String(status || '');
}

// "@sam's Builder finished "Add login"" / "You started a team run "Add login"".
export function activityText(item, who) {
  const verb = ACTION_TEXT[item.action] || item.action;
  const actor = item.agentName ? `${who}'s ${item.agentName}` : who;
  return `${actor} ${verb} “${item.title}”`;
}

// What the panel says about how current the information is.
export function freshnessText(work, connection, now = Date.now()) {
  if (connection !== 'live') return 'Not connected to the Live Event Server: what you see may be out of date.';
  if (work?.stale) return 'Not connected to this project right now: what you see may be out of date.';
  if (!work?.updatedAt) return 'Live.';
  const s = Math.max(0, Math.round((now - Date.parse(work.updatedAt)) / 1000));
  return s < 60 ? 'Live. Updated just now.' : `Live. Last update ${Math.round(s / 60)} min ago.`;
}

// The agent of a teammate's tree node (match by agent id), or null.
export function agentFor(work, userId, agentId) {
  return (work?.agents || []).find((a) => a.userId === userId && a.agentId === agentId) || null;
}

export function timeText(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}
