// The person's choice for automatic updates, kept in the app's own data folder (update-settings.json). On by
// default: a missing, unreadable or damaged file means on, so nobody is left on an old version by accident.
// Off stops the app's own checks (at start, every 30 minutes, and when the window gets focus); "Check for updates"
// still works.

export interface UpdateSettings {
  automatic: boolean;
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { automatic: true };

export function parseUpdateSettings(raw: string | null): UpdateSettings {
  if (!raw) return { ...DEFAULT_UPDATE_SETTINGS };
  try {
    const value = JSON.parse(raw) as { automatic?: unknown } | null;
    return { automatic: typeof value?.automatic === "boolean" ? value.automatic : DEFAULT_UPDATE_SETTINGS.automatic };
  } catch {
    return { ...DEFAULT_UPDATE_SETTINGS };
  }
}

export function serializeUpdateSettings(settings: UpdateSettings): string {
  return `${JSON.stringify({ automatic: settings.automatic === true })}\n`;
}
