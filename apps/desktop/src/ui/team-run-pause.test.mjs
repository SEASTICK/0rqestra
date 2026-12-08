import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// React is vendored for the bundle only, so this reads the source: a merge once dropped onPause from the card's
// signature while App still passed it, and the Pause button silently disappeared.
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), 'utf8');

describe('Pause on a running team', () => {
  it('the run card takes onPause and shows Pause or Resume while running', () => {
    const src = read('TeamRun.jsx');
    const sig = src.match(/export function TeamRunCard\(\{([^}]*)\}/);
    expect(sig?.[1]).toMatch(/\bonPause\b/);
    expect(src).toMatch(/running && onPause && <button[^>]*onClick=\{\(\) => onPause\(!run\.paused\)\}>\{run\.paused \? 'Resume' : 'Pause'\}/);
  });
  it('the app passes a pause handler to every team run card', () => {
    const app = read('App.jsx');
    const card = app.match(/<TeamRunCard key=\{m\.id\}[^]*?\/>/)?.[0] || '';
    expect(card).toMatch(/onPause=\{window\.orqestra\?\.team\?\.pause\?paused=>window\.orqestra\.team\.pause\(m\.run\.id,paused\):null\}/);
  });
});
