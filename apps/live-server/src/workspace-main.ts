import { LocalStorage } from "./workspace/provision.js";
import { createWorkspaceServer } from "./workspace/server.js";
import { WorkspaceStore } from "./workspace/store.js";
import { supabaseTickets } from "./workspace/tickets.js";

// The 0rqestra workspace server (Universal Workspace phase 3) that a project's owner can run on a server
// of their own: persistent, project-isolated storage for shared projects without GitHub. (0rqestra Cloud,
// the managed workspaces, lives in Supabase Storage and needs no server.)
//
// Environment:
//   PORT (8090), WORKSPACE_PUBLIC_URL (https://ws.<domain>: what members' tickets are bound to),
//   SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (public values; no secret key),
//   WORKSPACE_ROOT (/data/workspaces), WORKSPACE_DEFAULT_QUOTA_MB (1024), WORKSPACE_MAX_QUOTA_MB (5120),
//   WORKSPACE_ACCESS_TTL_MS (5000: how long an access answer is reused),

function fail(message: string): never {
  console.error(`workspace-server: ${message}`);
  process.exit(1);
}

const env = process.env;
const supabaseUrl = env.SUPABASE_URL ?? fail("SUPABASE_URL is missing.");
const publishableKey = env.SUPABASE_PUBLISHABLE_KEY ?? fail("SUPABASE_PUBLISHABLE_KEY is missing.");
const publicUrl = (env.WORKSPACE_PUBLIC_URL ?? fail("WORKSPACE_PUBLIC_URL is missing.")).replace(/\/+$/, "");
if (!/^https:\/\//.test(publicUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicUrl)) fail("WORKSPACE_PUBLIC_URL must be https://…");
const root = env.WORKSPACE_ROOT ?? "/data/workspaces";
const mb = (v: string | undefined, d: number) => Math.max(1, Number(v ?? d) || d) * 1024 * 1024;
const storage = new LocalStorage(root);

const server = createWorkspaceServer({
  store: new WorkspaceStore(root),
  tickets: supabaseTickets({ url: supabaseUrl, publishableKey, audience: publicUrl, ttlMs: Number(env.WORKSPACE_ACCESS_TTL_MS ?? 5000) }),
  storage,
  defaultQuotaBytes: mb(env.WORKSPACE_DEFAULT_QUOTA_MB, 1024),
  maxQuotaBytes: mb(env.WORKSPACE_MAX_QUOTA_MB, 5120),
  allowInsecure: /^http:\/\/(localhost|127\.0\.0\.1)/.test(publicUrl),
  log: (line) => console.log(line),
});
const port = Number(env.PORT ?? 8090);
server.listen(port, env.HOST ?? "0.0.0.0", () => console.log(`workspace-server listening on ${port} for ${publicUrl}`));
void storage.ensureStorage().then((s) => console.log(`storage: ${s.kind} ${s.ready ? "ready" : "not ready"}: ${s.detail}`), (e: unknown) => console.error(`storage: ${e instanceof Error ? e.message : String(e)}`));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.close(() => process.exit(0)));
