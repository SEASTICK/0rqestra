// Globals that Node code expects, installed before any desktop module runs. Imported first by bridge.ts.
import { Buffer } from "./shims/buffer";
import { process } from "./shims/process";
import { ensureDir, writeFile } from "./shims/vfs";

const g = globalThis as Record<string, unknown>;
g.Buffer = Buffer;
g.process = process;
g.global = globalThis;
g.setImmediate ??= (fn: (...args: unknown[]) => void, ...args: unknown[]) => setTimeout(fn, 0, ...args);
g.clearImmediate ??= (id: number) => clearTimeout(id);

export interface WebConfig {
  supabaseUrl: string;
  publishableKey: string;
  version?: string;
}

export const config: WebConfig | null = (() => {
  const raw = (globalThis as { __ORQESTRA_WEB__?: WebConfig }).__ORQESTRA_WEB__;
  return raw && typeof raw.supabaseUrl === "string" && typeof raw.publishableKey === "string" ? raw : null;
})();

// The customer flavor, and the backend the site serves. The desktop reads both from files next to the app.
ensureDir("/web/app");
const encoder = new TextEncoder();
writeFile("/web/app/app-flavor.json", encoder.encode(JSON.stringify({ flavor: "commercial", name: "Orqestra", appUserModelId: "app.orqestra.web" })));
writeFile("/web/app/teams-config.json", encoder.encode(JSON.stringify(config ? { supabaseUrl: config.supabaseUrl, publishableKey: config.publishableKey } : {})));

// Supabase Edge Functions do not answer the browser's cross-origin checks, so requests to the backend go
// through this site's own /supabase/ path; the site forwards them to the one backend it serves.
if (config) {
  const origin = new URL(config.supabaseUrl).origin;
  const nativeFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(origin + "/")) {
      const local = `${location.origin}/supabase${url.slice(origin.length)}`;
      return nativeFetch(input instanceof Request ? new Request(local, input) : local, init);
    }
    return nativeFetch(input, init);
  }) as typeof fetch;
}
