// Where a page laid over `rect` may be: its rectangle, or null while something else is drawn on any part of it (a menu, a dialog),
// since such a page lies above everything the window draws. `ours(x, y)` says whether what is drawn at a point belongs to the place.
export function visibleBounds(rect, ours, steps = 8) {
  const { left, top, width, height } = rect ?? {};
  if (!(width >= 40 && height >= 40)) return null;
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      if (!ours(left + 2 + ((width - 4) * i) / steps, top + 2 + ((height - 4) * j) / steps)) return null;
    }
  }
  return { x: Math.round(left), y: Math.round(top), width: Math.round(width), height: Math.round(height) };
}
