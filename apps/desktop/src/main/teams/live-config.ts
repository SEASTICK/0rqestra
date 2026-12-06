// Where the Live Event Server is (Live Sync phase 1). Optional: without it, Live Sync is off and the
// rest of the app, solo projects and Teams included, works as before.
//
// Sources, first match wins:
//   1. ORQESTRA_LIVE_URL
//   2. installed app (packaged): only "liveUrl" in the teams-config.json shipped with the app, which the release
//      writes for its environment (Orqestra Dev's server for Dev, the customer server for the customer app). A
//      "liveUrl" in the user-data folder's teams-config.json is ignored and removed (resolveLiveUrl, dropStaleLiveUrl),
//      so an update never keeps an old address.
//   3. development (not packaged): "liveUrl" in the user-data folder's teams-config.json, then the shipped one.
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

type ReadOpts = { env: NodeJS.ProcessEnv; readFile: (file: string) => string | null; userFile: string; bundledFile: string; packaged?: boolean };

function fileLiveUrl(readFile: (file: string) => string | null, file: string): { present: boolean; value: unknown } {
  const text = readFile(file);
  if (text === null) return { present: false, value: undefined };
  try {
    const raw = JSON.parse(text) as { liveUrl?: unknown };
    if (raw && typeof raw === "object" && raw.liveUrl !== undefined) return { present: true, value: raw.liveUrl };
  } catch {
    /* not JSON: teams-config.ts reports that */
  }
  return { present: false, value: undefined };
}

// staleUserUrl: the user-data folder's file has a "liveUrl" that an installed app does not use (and should remove).
export function resolveLiveUrl(opts: ReadOpts): { url: string | null; source: "env" | "bundled" | "user" | null; staleUserUrl: boolean } {
  const user = fileLiveUrl(opts.readFile, opts.userFile);
  const staleUserUrl = Boolean(opts.packaged) && user.present;
  if (opts.env.ORQESTRA_LIVE_URL !== undefined) return { url: checkLiveUrl(opts.env.ORQESTRA_LIVE_URL), source: "env", staleUserUrl };
  if (!opts.packaged && user.present) return { url: checkLiveUrl(user.value), source: "user", staleUserUrl };
  const bundled = fileLiveUrl(opts.readFile, opts.bundledFile);
  if (bundled.present) return { url: checkLiveUrl(bundled.value), source: "bundled", staleUserUrl };
  return { url: null, source: null, staleUserUrl };
}

export function loadLiveUrl(opts: ReadOpts): string | null {
  return resolveLiveUrl(opts).url;
}

// The user-data folder's teams-config.json without its "liveUrl" (everything else kept), or null when there is
// nothing to change or the file is not a JSON object.
export function dropStaleLiveUrl(text: string | null): string | null {
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("liveUrl" in raw)) return null;
    const { liveUrl: _drop, ...rest } = raw as Record<string, unknown>;
    void _drop;
    return `${JSON.stringify(rest, null, 2)}\n`;
  } catch {
    return null;
  }
}

