import { describe, expect, it } from 'vitest';
import { liveLabel, liveTeam, splitSteps, stepsLabel } from './work-steps.mjs';

describe('work steps in a reply', () => {
  it('folds each run of steps between the prose', () => {
    const s = splitSteps('Jag kollar menyn.\n\n› Ran `git status`\n\n› Read `src/App.jsx`\n\n› Edited `look.css`\n\nKlart: menyn är rättad.');
    expect(s.map((x) => x.kind)).toEqual(['text', 'steps', 'text']);
    expect(s[1].steps).toEqual([{ verb: 'Ran', detail: 'git status' }, { verb: 'Read', detail: 'src/App.jsx' }, { verb: 'Edited', detail: 'look.css' }]);
    expect(stepsLabel(s[1].steps)).toBe('Ran 1 command, read 1 file, edited 1 file');
  });
  it('also reads older replies with the steps on one line', () => {
    const s = splitSteps('› Ran git status -sb | head -3 › Searched for "nav" in apps › Ran cd x && sed -n 1p a');
    expect(s).toHaveLength(1);
    expect(s[0].steps.map((x) => x.verb)).toEqual(['Ran', 'Searched for', 'Ran']);
    expect(stepsLabel(s[0].steps)).toBe('Ran 2 commands, searched 1 time');
  });
  it('leaves an ordinary reply alone, and says what is happening now', () => {
    expect(splitSteps('Hej › där')).toEqual([{ kind: 'text', text: 'Hej › där' }]);
    expect(liveLabel({ verb: 'Edited' })).toBe('Editing files');
    expect(liveLabel({ verb: 'Ran' })).toBe('Running a command');
    expect(liveLabel({ verb: 'Opened' })).toBe('Browsing in Chrome');
    expect(stepsLabel(splitSteps('› Opened `https://x`\n\n› Browsed `read page`\n\n› Ran `mv a b`')[0].steps)).toBe('Ran 1 command, used Chrome 2 times');
  });
});

import { changesLabel, stepImages } from './work-steps.mjs';

describe('pictures and changed files in the work flow', () => {
  it('finds screenshots in the steps, only inside the folder', () => {
    const steps = [{ verb: 'Ran', detail: 'npx playwright screenshot http://localhost:5173 screenshots/home.png' }, { verb: 'Read', detail: 'screenshots/home.png' }, { verb: 'Read', detail: '/etc/x.png' }, { verb: 'Read', detail: '../up.png' }, { verb: 'Edited', detail: 'src/App.jsx' }];
    expect(stepImages(steps)).toEqual(['screenshots/home.png']);
  });

  it('folds the list of changed files into one line', () => {
    const segs = splitSteps('Klart.\n\nChanged in app (not committed):\n- src/a.js (changed)\n- shot.png (new)\n- and 3 more');
    expect(segs[0]).toEqual({ kind: 'text', text: 'Klart.' });
    expect(segs[1]).toMatchObject({ kind: 'changes', folder: 'app', files: [{ path: 'src/a.js', change: 'changed' }, { path: 'shot.png', change: 'new' }], more: 3 });
    expect(changesLabel(segs[1])).toBe('Changed 5 files');
  });
});

describe('agents and live work in a reply', () => {
  it('shows an agent starting or ending as its own quiet line', () => {
    const s = splitSteps('Jag börjar.\n\n**Tester 1** starts on claude-sonnet-5-5.\n\n› Ran `pytest` · Tester 1\n\n**Tester 1** is done.\n\n**Writer 2** stopped (failed).');
    expect(s.map((x) => x.kind)).toEqual(['text', 'agent', 'steps', 'agent', 'agent']);
    expect(s[1]).toEqual({ kind: 'agent', name: 'Tester 1', model: 'claude-sonnet-5-5', state: 'started' });
    expect(s[3].state).toBe('done');
    expect(s[4].state).toBe('failed');
  });
  it('keeps a command that ran over several lines inside its step', () => {
    const s = splitSteps("› Ran `p='a.py'\ns=open(p).read()\nb=s.index(\"x\")` · Tester 1\n› Edited `a.py` · Tester 1\n\nKlart.");
    expect(s.map((x) => x.kind)).toEqual(['steps', 'text']);
    expect(s[0].steps).toHaveLength(2);
    expect(s[0].steps[0].detail).toBe("p='a.py' s=open(p).read() b=s.index(\"x\") · Tester 1");
    expect(s[1].text).toBe('Klart.');
  });
  it('lists who works now, with each one’s latest step, only when several work', () => {
    const segs = splitSteps('› Read `a.py`\n› Ran `npm test` · Tester 1\n› Edited `b.py` · Writer 2');
    const agents = [
      { id: 'a1', name: 'Lead', lead: true, status: 'working', model: 'gpt-6.2-sol' },
      { id: 'a2', name: 'Tester 1', status: 'working', model: 'claude-sonnet-5-5' },
      { id: 'a3', name: 'Writer 2', status: 'done', model: 'kimi-k3' },
    ];
    expect(liveTeam(agents, segs)).toEqual([
      { id: 'a1', name: 'Lead', model: 'gpt-6.2-sol', lead: true, task: null, now: { verb: 'Read', detail: 'a.py' } },
      { id: 'a2', name: 'Tester 1', model: 'claude-sonnet-5-5', lead: false, task: null, now: { verb: 'Ran', detail: 'npm test' } },
    ]);
    expect(liveTeam([agents[0]], segs)).toEqual([]);
  });
  it('shows what each part of a shared answer does while it has no step yet', () => {
    const parts = [{ id: 'e', name: 'Explainer', status: 'working', model: 'claude-sonnet-5-5', task: 'Deriving' }, { id: 'v', name: 'Visualizer', status: 'working', model: 'gpt-6.2-sol', task: 'Visualizing' }];
    expect(liveTeam(parts, []).map((a) => [a.name, a.task])).toEqual([['Explainer', 'Deriving'], ['Visualizer', 'Visualizing']]);
  });
});
