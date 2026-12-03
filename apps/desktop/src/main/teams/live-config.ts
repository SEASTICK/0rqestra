// Where the Live Event Server is (Live Sync phase 1). Optional: without it, Live Sync is off and the
// rest of the app, solo projects and Teams included, works as before.
//
// Sources, first match wins (the same places as the Supabase settings, see teams-config.ts):
//   1. ORQESTRA_LIVE_URL
//   2. "liveUrl" in teams-config.json in the app's user-data folder
//   3. "liveUrl" in the teams-config.json shipped with the app
//
// The value is the server's address, wss://… (ws:// only for a server on this computer); the
// protocol path /v1/live is added when it is missing.

export const LIVE_PATH = "/v1/live";

export function checkLiveUrl(raw: unknown): string | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text || !URL.canParse(text)) return null;
  const url = new URL(text);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && local)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname === "/" || url.pathname === "") url.pathname = LIVE_PATH;
  if (url.pathname !== LIVE_PATH) return null;
  return url.toString();
}

export function loadLiveUrl(opts: { env: NodeJS.ProcessEnv; readFile: (file: string) => string | null; userFile: string; bundledFile: string }): string | null {
  if (opts.env.ORQESTRA_LIVE_URL !== undefined) return checkLiveUrl(opts.env.ORQESTRA_LIVE_URL);
  for (const file of [opts.userFile, opts.bundledFile]) {
    const text = opts.readFile(file);
    if (text === null) continue;
    try {
      const raw = JSON.parse(text) as { liveUrl?: unknown };
      if (raw && typeof raw === "object" && raw.liveUrl !== undefined) return checkLiveUrl(raw.liveUrl);
    } catch {
      /* not JSON: teams-config.ts reports that */
    }
  }
  return null;
}

