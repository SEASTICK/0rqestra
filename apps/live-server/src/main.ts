import { jsonLogger } from "./log.js";
import { startLiveServer } from "./server.js";
import { supabaseVerifier } from "./supabase-auth.js";

// Entry point. Configuration comes from the environment only:
//   PORT                       (default 8080; DigitalOcean App Platform sets it)
//   SUPABASE_URL               the 0rqestra Supabase project URL
//   SUPABASE_PUBLISHABLE_KEY   its publishable key (public; no secret key is needed or accepted)
//   LIVE_ACCESS_TTL_MS         optional: reuse membership answers this long (default 0 = every event)

const log = jsonLogger();

function fail(message: string): never {
  log("error", message);
  process.exit(1);
}

const url = (process.env.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
const key = (process.env.SUPABASE_PUBLISHABLE_KEY ?? "").trim();
if (!URL.canParse(url) || !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url)) fail("SUPABASE_URL must be the project's https URL.");
if (!key) fail("SUPABASE_PUBLISHABLE_KEY is required.");
if (key.startsWith("sb_secret_")) fail("SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key; the server needs no secret.");
const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail("PORT must be a port number.");
const ttl = Number(process.env.LIVE_ACCESS_TTL_MS ?? 0);

const server = await startLiveServer({
  verifier: supabaseVerifier({ url, publishableKey: key }),
  port,
  logger: log,
  accessTtlMs: Number.isFinite(ttl) && ttl >= 0 ? Math.min(ttl, 60_000) : 0,
});

const shutdown = (signal: string) => {
  log("info", "shutting down", { signal });
  void server.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
