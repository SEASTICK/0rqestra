// Keep the decorative band above and behind the welcome area. It reaches into the top of
// the composer, not the shortcuts underneath it. Coordinates are relative to the chat panel.
export function heroBand(panel, hello, composer) {
  if (!panel || !hello || !composer || !panel.height) return null;
  const top = Math.max(0, hello.top - panel.top - 140);
  const overlap = Math.min(32, Math.max(0, (composer.bottom - composer.top) * .25));
  const bottom = Math.min(panel.height, composer.top - panel.top + overlap);
  if (bottom - top < 120) return null;
  return { top: Math.round(top), height: Math.round(bottom - top) };
}
