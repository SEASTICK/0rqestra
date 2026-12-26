import { describe, expect, it } from 'vitest';
import { visibleBounds } from './hosted-stage.mjs';

const rect = { left: 100.4, top: 50, width: 600, height: 500 };

describe('where the hosted page may lie over the preview panel', () => {
  it('is the whole place when nothing else is drawn there', () => {
    expect(visibleBounds(rect, () => true)).toEqual({ x: 100, y: 50, width: 600, height: 500 });
  });
  it('is nowhere while a menu or a dialog covers a part of it', () => {
    const menuInACorner = (x, y) => !(x > 520 && x < 700 && y >= 50 && y < 250);
    expect(visibleBounds(rect, menuInACorner)).toBe(null);
  });
  it('is nowhere for a place too small to see', () => {
    expect(visibleBounds({ left: 0, top: 0, width: 0, height: 0 }, () => true)).toBe(null);
    expect(visibleBounds(undefined, () => true)).toBe(null);
  });
});
