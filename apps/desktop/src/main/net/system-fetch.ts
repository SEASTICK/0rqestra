// Network calls to AI services (Orqestra AI's gateway, a person's own API connections) go through Electron's
// net.fetch. It uses Chromium's network stack, so it follows the computer's proxy settings (system proxy, PAC script,
// --proxy-server) and trusts the system's certificates, the same way the sign-in and Teams calls do. Node's built-in
// fetch ignores all of that, so on a network that requires a proxy Orqestra AI could not be reached while sign-in
// worked. Outside Electron (unit tests, scripts) and before the app is ready, Node's fetch is used.
import type { FetchLike } from "../connections/openai-compatible";

export type NetFetch = (url: string, init?: RequestInit) => Promise<Response>;

function electronNetFetch(): NetFetch | null {
  if (!process.versions.electron || process.type !== "browser") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as typeof import("electron");
    if (!electron.app?.isReady() || typeof electron.net?.fetch !== "function") return null;
    return electron.net.fetch.bind(electron.net) as NetFetch;
  } catch {
    return null;
  }
}

// A fetch that uses net (when there is one) and Node's fetch otherwise. net is looked up on every call, so a client
// made before the app was ready still uses net.fetch once it is.
export function fetchVia(net: () => NetFetch | null): FetchLike {
  return (url, init) => (net() ?? (fetch as unknown as NetFetch))(url, init as RequestInit) as unknown as ReturnType<FetchLike>;
}

// The fetch for AI calls: Electron's net.fetch in the app, Node's fetch elsewhere.
export const systemFetch: FetchLike = fetchVia(electronNetFetch);
