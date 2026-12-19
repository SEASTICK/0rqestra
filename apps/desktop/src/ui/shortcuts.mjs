// Keyboard shortcuts like Claude's: Ctrl+K searches, Ctrl+Shift+O starts a new chat, Ctrl+B shows or hides the
// sidebar (Cmd on a Mac). They work everywhere, also while typing, since none of them types a character.
const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

export function appShortcut(e) {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return null;
  const key = String(e.key || '').toLowerCase();
  if (key === 'k' && !e.shiftKey) return 'search';
  if (key === 'o' && e.shiftKey) return 'newChat';
  if (key === 'b' && !e.shiftKey) return 'sidebar';
  return null;
}

// Ctrl+Shift+M (Cmd on a Mac) starts or stops voice input. Only the microphone button listens for it, so the
// keys stay free while the app has no transcriber and the button is hidden (VoiceInput.jsx).
export function isDictateShortcut(e) {
  return Boolean((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'm');
}

const KEYS = { search: ['K'], newChat: ['Shift', 'O'], sidebar: ['B'], dictate: ['Shift', 'M'] };
export function shortcutLabel(name, mac = isMac()) {
  return [mac ? '⌘' : 'Ctrl', ...(KEYS[name] || [])].join(mac ? '' : '+');
}
