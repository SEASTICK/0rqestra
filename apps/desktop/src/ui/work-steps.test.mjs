import { describe, expect, it } from 'vitest';
import { liveLabel, splitSteps, stepsLabel } from './work-steps.mjs';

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
