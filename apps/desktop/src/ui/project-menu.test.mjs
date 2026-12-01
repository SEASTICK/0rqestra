import { describe, expect, it } from 'vitest';
import { placeMenu } from './menu-placement.mjs';

const rect = (left, top, w = 24, h = 24) => ({ left, top, right: left + w, bottom: top + h });

describe('the project menu stays inside the window', () => {
  it('opens below its button, ending at the button\'s right edge', () => {
    expect(placeMenu(rect(200, 100), { width: 248, height: 300 }, { width: 1280, height: 800 })).toEqual({ left: 8, top: 128, width: 248, maxHeight: 664 });
    expect(placeMenu(rect(500, 100), { width: 248, height: 300 }, { width: 1280, height: 800 }).left).toBe(276);
  });
  it('flips above near the bottom, and scrolls when it is taller than the room', () => {
    const p = placeMenu(rect(200, 700), { width: 248, height: 300 }, { width: 1280, height: 800 });
    expect(p.top + 300).toBeLessThanOrEqual(696);
    const tall = placeMenu(rect(200, 300), { width: 248, height: 2000 }, { width: 1280, height: 640 });
    expect(tall.maxHeight).toBeLessThan(640);
    expect(tall.top).toBeGreaterThanOrEqual(8);
  });
  it('fits a narrow window', () => {
    const p = placeMenu(rect(300, 100), { width: 248, height: 300 }, { width: 360, height: 640 });
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.left + p.width).toBeLessThanOrEqual(352);
  });
});
