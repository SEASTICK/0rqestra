import { readConfig } from "./config.js";
import { jsonLogger } from "./log.js";
import { startLiveServer } from "./server.js";
import { supabaseVerifier } from "./supabase-auth.js";

// Entry point. Configuration comes from the environment only:
//   PORT                       (default 8080; DigitalOcean App Platform sets it)
//   SUPABASE_URL               the 0rqestra Supabase project URL
//   SUPABASE_PUBLISHABLE_KEY   its publishable key (public; no secret key is needed or accepted)
//   LIVE_ENVIRONMENT           dev (default: Orqestra Dev) or commercial (the customer app); see config.ts
//   LIVE_ACCESS_TTL_MS         optional: reuse membership answers this long (default 0 = every event)

const log = jsonLogger();

function fail(message: string): never {
  log("error", message);
  process.exit(1);
}

const read = readConfig(process.env);
if ("error" in read) fail(read.error);
const { config } = read;
log("info", "starting", { environment: config.environment, supabase: new URL(config.supabaseUrl).host });

const server = await startLiveServer({
  verifier: supabaseVerifier({ url: config.supabaseUrl, publishableKey: config.publishableKey }),
  port: config.port,
  logger: log,
  accessTtlMs: config.accessTtlMs,
  environment: config.environment,
});

const shutdown = (signal: string) => {
  log("info", "shutting down", { signal });
  void server.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
