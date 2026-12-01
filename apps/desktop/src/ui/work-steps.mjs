// Work directly: the tool's steps ("› Ran `npm test`", "› Edited `a.ts`") arrive inside the reply's text.
// The chat shows them like Claude Code does: the prose as text, and each run of steps folded into one
// line ("Ran 3 commands, edited 2 files ›") that opens to the list. Pure, so it is unit-tested.

const VERBS = ['Ran', 'Read', 'Edited', 'Wrote', 'Looked for', 'Searched for', 'Opened', 'Browsed'];
const STEP = new RegExp(`^› (${VERBS.join('|')})(?: (.*))?$`);
// Older replies put several steps on one line: "› Ran a › Read b".
const INLINE = new RegExp(`\\s*› (?=(?:${VERBS.join('|')})\\b)`, 'g');

export function splitSteps(text) {
  const src = String(text || '').replace(INLINE, (m, offset) => (offset === 0 ? '› ' : '\n› '));
  const segments = [];
  let prose = [];
  let steps = [];
  const flushProse = () => { const t = prose.join('\n').trim(); if (t) segments.push({ kind: 'text', text: t }); prose = []; };
  const flushSteps = () => { if (steps.length) segments.push({ kind: 'steps', steps }); steps = []; };
  for (const line of src.split('\n')) {
    const m = STEP.exec(line.trim());
    if (m) {
      flushProse();
      steps.push({ verb: m[1], detail: (m[2] || '').replace(/^`|`$/g, '').replace(/`, `/g, ', ') });
    } else if (!line.trim() && steps.length) {
      // a blank line between steps keeps them in one group
    } else {
      flushSteps();
      prose.push(line);
    }
  }
  flushSteps();
  flushProse();
  return segments;
}

const KIND = { Ran: 'command', Read: 'read', 'Looked for': 'search', 'Searched for': 'search', Edited: 'edit', Wrote: 'edit', Opened: 'browse', Browsed: 'browse' };

// "Ran 3 commands, read 2 files, edited 1 file"
export function stepsLabel(steps) {
  const n = { command: 0, read: 0, search: 0, edit: 0, browse: 0 };
  for (const s of steps) n[KIND[s.verb] || 'command'] += 1;
  const parts = [];
  if (n.command) parts.push(`ran ${n.command} ${n.command === 1 ? 'command' : 'commands'}`);
  if (n.read) parts.push(`read ${n.read} ${n.read === 1 ? 'file' : 'files'}`);
  if (n.search) parts.push(`searched ${n.search} ${n.search === 1 ? 'time' : 'times'}`);
  if (n.edit) parts.push(`edited ${n.edit} ${n.edit === 1 ? 'file' : 'files'}`);
  if (n.browse) parts.push(`used Chrome ${n.browse} ${n.browse === 1 ? 'time' : 'times'}`);
  const text = parts.join(', ');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

// What it is doing right now, from its latest step: "Running a command", "Editing a file".
export function liveLabel(step) {
  const k = KIND[step?.verb];
  return k === 'read' ? 'Reading files' : k === 'search' ? 'Searching' : k === 'edit' ? 'Editing files' : k === 'browse' ? 'Browsing in Chrome' : 'Running a command';
}
