// The band the ribbons fill, in the chat panel's coordinates: from a little above the greeting to a little below the
// input box. Null until measured (the stylesheet's fallback applies).
export function heroBand(panel, hello, composer) {
  if (!panel || !hello || !composer || !panel.height) return null;
  const top = Math.max(0, hello.top - panel.top - 56);
  const bottom = Math.min(panel.height, composer.bottom - panel.top + 40);
  if (bottom - top < 120) return null;
  return { top: Math.round(top), height: Math.round(bottom - top) };
}
