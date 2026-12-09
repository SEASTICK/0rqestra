// The server's configuration, from the environment only (see main.ts). Kept apart so it can be tested.
//
// One server serves one environment: Orqestra Dev ("dev") or the customer app ("commercial"). Each has its own
// Supabase project, its own container and its own address on the droplet (deploy/README-environments.md). A server
// never starts with the other environment's Supabase project, so a Dev session can never be accepted by the
// commercial server or the other way round (Supabase Auth refuses tokens of another project as well).

export const ENVIRONMENTS = ["dev", "commercial"] as const;
export type LiveEnvironment = (typeof ENVIRONMENTS)[number];

// The known Supabase projects (public project refs, no secrets): Orqestra Dev's and the customer app's.
export const PROJECT_REFS: Record<LiveEnvironment, string> = { dev: "wlwspolislzdkdqukdfd", commercial: "pcvfhmoedimxzpvsybkh" };

export interface LiveConfig {
  environment: LiveEnvironment;
  supabaseUrl: string;
  publishableKey: string;
  port: number;
  accessTtlMs: number;
}

export function readConfig(env: Record<string, string | undefined>): { config: LiveConfig } | { error: string } {
  // Without LIVE_ENVIRONMENT the server is Orqestra Dev's, as it always was (the existing droplet's env file).
  const environment = (env.LIVE_ENVIRONMENT ?? "dev").trim() as LiveEnvironment;
  if (!ENVIRONMENTS.includes(environment)) return { error: `LIVE_ENVIRONMENT must be one of ${ENVIRONMENTS.join(", ")}.` };
  const url = (env.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const key = (env.SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (!URL.canParse(url) || !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url)) return { error: "SUPABASE_URL must be the project's https URL." };
  if (!key) return { error: "SUPABASE_PUBLISHABLE_KEY is required." };
  if (key.startsWith("sb_secret_")) return { error: "SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key; the server needs no secret." };
  const host = new URL(url).hostname;
  for (const other of ENVIRONMENTS) {
    if (other !== environment && host === `${PROJECT_REFS[other]}.supabase.co`) return { error: `SUPABASE_URL is the ${other} project, but LIVE_ENVIRONMENT is ${environment}.` };
  }
  // A known environment must use its own project (a local stand-in on localhost is allowed for tests).
  if (/\.supabase\.co$/.test(host) && host !== `${PROJECT_REFS[environment]}.supabase.co`) return { error: `SUPABASE_URL is not the ${environment} project.` };
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return { error: "PORT must be a port number." };
  const ttl = Number(env.LIVE_ACCESS_TTL_MS ?? 0);
  return { config: { environment, supabaseUrl: url, publishableKey: key, port, accessTtlMs: Number.isFinite(ttl) && ttl >= 0 ? Math.min(ttl, 60_000) : 0 } };
}
