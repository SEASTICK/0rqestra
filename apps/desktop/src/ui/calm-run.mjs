// A calm chat (unified-conversation-plan §5.1): a team run shows in the chat as one quiet status line while it works,
// and as an end message written by code from the run's real state when it ends. The tasks, agents, retries and
// re-plans are in the tree; the old cards stay behind "Show work details in the chat".
//
// The end message never trusts a model's claim: a requirement is finished only when its task is done; a task that
// finished without review or test is said to be unverified; what is open is named, with the reason the app saw.

const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Antigravity', copilot: 'Copilot', kimi: 'Kimi', 'orqestra-ai': 'Orqestra AI' };
const BUSY = new Set(['working', 'reviewing', 'waiting_context', 'queued']);
const listOf = (items, max = 4) => {
  const names = items.slice(0, max).map((t) => `“${String(t).slice(0, 80)}”`);
  const more = items.length - names.length;
  return more > 0 ? `${names.join(', ')} and ${more} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '';
};

// The live line: who works now (logo and name of the tool, or "the team" when several do), what, and how far.
export function runStatusLine(run, toolOf = () => null, nameOf = (id) => id) {
  if (!run || run.status !== 'running') return null;
  const tasks = run.tasks || [];
  const busy = tasks.filter((t) => BUSY.has(t.status) && t.agentId);
  const finished = tasks.filter((t) => t.status === 'done' || t.status === 'unverified').length;
  const tools = [...new Set(busy.map((t) => t.tool || toolOf(t.agentId)).filter(Boolean))];
  const one = busy.length === 1 ? busy[0] : null;
  const activity = run.paused ? 'Paused'
    : run.coordination ? 'Waiting for your team'
      : one ? `${one.status === 'reviewing' ? 'Reviewing' : 'Working on'} ${String(one.title).slice(0, 70)}`
        : busy.length ? `${busy.length} agents working`
          : run.tests?.running ? "Running the project's tests"
          : finished ? 'Checking the work' : 'Starting';
  return {
    vendor: tools.length === 1 ? tools[0] : null,
    orqestra: tools.length > 1,
    name: run.direct ? run.direct.name : one ? `${nameOf(one.agentId)}${tools.length === 1 && TOOL_NAMES[tools[0]] ? ` (${TOOL_NAMES[tools[0]]})` : ''}` : 'The team',
    activity,
    progress: tasks.length ? `${finished} of ${tasks.length}` : null,
  };
}

const REASON_HELP = {
  signed_out: 'Sign the tool in again (AI accounts), then ask me to continue.',
  usage_limit: 'The tool reached its usage limit. Wait until it resets or choose another model, then ask me to continue.',
  model_unavailable: 'The model is not available. Choose another model for the agent, then ask me to continue.',
  limit: 'The request budget for this work is used up. Ask me to continue to give it a new budget.',
  user_input: 'An agent needs an answer from you (above). Answer it and the work continues.',
};

// The message the chat shows when the run has ended. recovery: what automatic recovery decided (autoRecovery in
// live-chat.mjs, or the mark it left on the run: 'sent' / 'decision' when it planned another round, { stopped } when
// it would not).
const testCount = (t) => {
  const passed = t.suites.reduce((n, x) => n + x.passed, 0);
  const failed = t.suites.reduce((n, x) => n + x.failed, 0);
  return [failed ? `${failed} failed` : '', passed ? `${passed} passed` : ''].filter(Boolean).join(', ') || t.note.replace(/\.$/, '');
};
export function runEndMessage(run) {
  if (!run || run.status === 'running') return null;
  const tasks = run.tasks || [];
  const done = tasks.filter((t) => t.status === 'done');
  const unverified = tasks.filter((t) => t.status === 'unverified');
  const open = tasks.filter((t) => t.status !== 'done' && t.status !== 'unverified');
  const titles = (list) => listOf(list.map((t) => t.title));
  const total = tasks.length;
  const mark = run.autoReplan;
  if (run.status === 'stopped') {
    return { tone: 'stopped', text: [`Stopped. ${done.length + unverified.length} of ${total} parts were finished before the stop.`, done.length + unverified.length ? 'Files already written stay in the project folder.' : ''].filter(Boolean).join(' ') };
  }
  // The project's tests, as the app ran them: said plainly, and a failing test is never "done".
  const tests = run.tests && !run.tests.running ? run.tests : null;
  const testLine = !tests || !tests.suites?.length ? '' : tests.state === 'passed' ? `The project's tests pass when the app runs them (${testCount(tests)}).` : tests.state === 'failed' ? `The project's tests fail when the app runs them (${testCount(tests)}).` : `The project's tests were not run: ${tests.note.replace(/^.*?: /, '').replace(/\.$/, '')}.`;
  if (!open.length && !unverified.length && tests?.state !== 'failed') {
    return { tone: 'done', text: [total > 1 ? `Done. All ${total} parts are finished and checked.` : 'Done. The work is finished and checked.', testLine].filter(Boolean).join(' ') };
  }
  // Orqestra is handling it: another round is planned. Not a failure (yet), so it reads as progress.
  if (mark === 'sent' || mark === 'decision') {
    const rest = [...open, ...unverified];
    return { tone: 'working', text: `${done.length} of ${total} parts are finished. I am planning another round for ${titles(rest)}${unverified.length ? ', including checks of the work that was not verified' : ''}.` };
  }
  const lines = [];
  if (!open.length) {
    lines.push(`The work is written, but ${unverified.length === total ? 'none of it' : `${titles(unverified)}`} could not be verified (no review or test approved it). Treat ${unverified.length === 1 ? 'it' : 'those parts'} as unchecked.`);
  } else {
    lines.push(`Not finished: ${done.length + unverified.length} of ${total} parts are done.`);
    if (done.length) lines.push(`Finished: ${titles(done)}.`);
    if (unverified.length) lines.push(`Written but not verified: ${titles(unverified)}.`);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const waitedOn = (t) => (t.dependsOn || []).map((d) => byId.get(d)).find((d) => d && d.status !== 'done' && d.status !== 'unverified');
    const why = (t) => {
      if (t.reason?.title) return t.reason.title;
      if (['waiting', 'queued'].includes(t.status)) { const d = waitedOn(t); return d ? `waited for “${String(d.title).slice(0, 60)}”` : 'not started'; }
      if (t.status === 'stopped') return 'stopped';
      return t.note || (t.status === 'blocked' ? 'blocked' : 'it failed');
    };
    lines.push(`Not done: ${open.slice(0, 4).map((t) => `“${String(t.title).slice(0, 80)}” (${String(why(t)).replace(/\s+/g, ' ').slice(0, 160).replace(/\.$/, '')})`).join('; ')}${open.length > 4 ? `; and ${open.length - 4} more` : ''}.`);
  }
  if (testLine) lines.push(testLine);
  const stopped = mark && typeof mark === 'object' ? mark.stopped : null;
  const kind = open.find((t) => t.reason?.kind && REASON_HELP[t.reason.kind])?.reason.kind;
  if (stopped === 'replans') lines.push('I planned two more rounds without finishing it, so I stopped here. Tell me what to change, or ask me to try again.');
  else if (stopped === 'budget') lines.push(REASON_HELP.limit);
  else if (kind) lines.push(REASON_HELP[kind]);
  else if (open.length) lines.push('Ask me to continue, or tell me what to change.');
  return { tone: open.length ? 'failed' : 'unverified', text: lines.join(' ') };
}

// What happened on GitHub after the run (main/github/publish.ts), in one plain sentence. ask: the person's yes is needed.
export function githubLine(run) {
  const g = run?.github;
  if (!g) return null;
  switch (g.state) {
    case 'committed': return { text: `Committed on ${g.branch} in ${g.repo}.` };
    case 'ask': return { text: `The work is committed on ${g.branch}. Push it to ${g.repo} and open a pull request?`, ask: true };
    case 'pr': return { text: `Opened a pull request in ${g.repo} from ${g.branch}. Review and merge it yourself.`, url: g.url || null };
    case 'refused': return { text: `Not sent to GitHub: ${g.detail.replace(/\.$/, '')}.` };
    default: return null;
  }
}

// The files a run wrote, for the chips under its end message (newest path once).
export function runFiles(run) {
  const seen = new Set();
  const out = [];
  for (const f of [...(run?.files || []), ...(run?.tasks || []).flatMap((t) => t.files || [])]) {
    if (!f?.path || seen.has(f.path)) continue;
    seen.add(f.path);
    out.push(f.path);
  }
  return out;
}
