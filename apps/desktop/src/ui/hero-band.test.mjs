import { describe, expect, it } from 'vitest';
import { heroBand } from './hero-band.mjs';

const rect = (top, bottom) => ({ top, bottom, height: bottom - top });

describe('heroBand', () => {
  it('spans above the greeting and into only the top of the composer', () => {
    expect(heroBand(rect(100, 900), rect(380, 450), rect(470, 590))).toEqual({ top: 140, height: 260 });
  });
  it('stays inside the panel', () => {
    expect(heroBand(rect(0, 500), rect(20, 90), rect(100, 480))).toEqual({ top: 0, height: 132 });
  });
  it('never puts the band under the input box', () => {
    const panel = rect(50, 1050), hello = rect(280, 350), composer = rect(380, 520);
    const band = heroBand(panel, hello, composer);
    expect(band.top).toBeLessThan(hello.top - panel.top);
    expect(band.top + band.height).toBeLessThan(composer.bottom - panel.top);
  });
  it('is null when something is missing or the band would be too small', () => {
    expect(heroBand(null, rect(1, 2), rect(3, 4))).toBeNull();
    expect(heroBand(rect(0, 800), null, rect(3, 4))).toBeNull();
    expect(heroBand(rect(0, 800), rect(300, 310), rect(200, 210))).toBeNull();
  });
});
