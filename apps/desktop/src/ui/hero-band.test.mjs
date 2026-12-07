import { describe, expect, it } from 'vitest';
import { heroBand } from './hero-band.mjs';

const rect = (top, bottom) => ({ top, bottom, height: bottom - top });

describe('heroBand', () => {
  it('spans from above the greeting to below the input box, in the panel', () => {
    expect(heroBand(rect(100, 900), rect(380, 450), rect(470, 590))).toEqual({ top: 224, height: 306 });
  });
  it('stays inside the panel', () => {
    expect(heroBand(rect(0, 500), rect(20, 90), rect(100, 480))).toEqual({ top: 0, height: 500 });
  });
  it('is null when something is missing or the band would be too small', () => {
    expect(heroBand(null, rect(1, 2), rect(3, 4))).toBeNull();
    expect(heroBand(rect(0, 800), null, rect(3, 4))).toBeNull();
    expect(heroBand(rect(0, 800), rect(300, 310), rect(200, 210))).toBeNull();
  });
});
