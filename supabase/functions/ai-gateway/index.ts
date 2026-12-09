// Orqestra AI gateway, a Supabase Edge Function (Deno). It speaks the OpenAI format, so the desktop app reaches it as
// an OpenAI-compatible server at <project>/functions/v1/ai-gateway:
//   GET  …/ai-gateway/models            the models offered
//   POST …/ai-gateway/chat/completions  one request, streamed ("stream": true) or not
//   POST …/ai-gateway/search            a web search for any model (search.ts; GATEWAY_SEARCH_ENABLED=true)
// Not deployed until Philip says so; then (typed in a terminal, never in git or chat):
//   supabase secrets set GATEWAY_RATES='{"<model>":{"provider":"anthropic","input":<USD per 1M>,"output":<USD per 1M>}}'
//   supabase secrets set ANTHROPIC_API_KEY=… OPENAI_API_KEY=…
//   supabase functions deploy ai-gateway
//   supabase secrets set GATEWAY_ENABLED=true
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. The caller sends their
// Orqestra sign-in (Authorization: Bearer <access token>); Supabase checks it (verify_jwt) and so does this function.
// See docs/orqestra-ai.md.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { configFrom, handle, modelList, type Database, type Fetch } from "./core.ts";
import { handleSearch, searchConfig } from "./search.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };

const env = (name: string) => Deno.env.get(name);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, code: string, message: string) => json(status, { error: { message, type: "orqestra_error", code } });

Deno.serve(async (req) => {
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  const models = req.method === "GET" && path.endsWith("/models");
  const chat = req.method === "POST" && path.endsWith("/chat/completions");
  const search = req.method === "POST" && path.endsWith("/search");
  if (!models && !chat && !search) return refuse(404, "not_found", "Unknown path.");
  const url = env("SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY");
  const service = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return refuse(503, "not_enabled", "Orqestra AI is not switched on yet.");
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return refuse(401, "not_signed_in", "Sign in to Orqestra first.");
  const { data, error } = await createClient(url, anon).auth.getUser(token);
  if (error || !data.user) return refuse(401, "not_signed_in", "Sign in to Orqestra first.");
  const config = configFrom(env);
  if (models) return json(200, modelList(config, data.user.id));

  const admin = createClient(url, service, { auth: { persistSession: false } });
  const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const r = await admin.rpc(fn, args);
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const db: Database = {
    reserve: (user, provider, model, project, micros, providerMicros, agent, task, run) =>
      rpc("gateway_reserve", { p_user: user, p_provider: provider, p_model: model, p_project: project, p_micros: micros, p_provider_micros: providerMicros, p_agent: agent, p_task: task, p_run: run?.id ?? null, p_run_cap: run?.capMicros ?? null }),
    settle: (hold, outcome, usage, providerCost, charged, info) =>
      rpc("gateway_settle", { p_hold: hold, p_outcome: outcome, p_input: usage.input, p_output: usage.output, p_cache_read: usage.cacheRead, p_cache_write: usage.cacheWrite, p_provider_cost: providerCost, p_charged: charged, p_estimated: info.estimated, p_status: info.status }),
  };
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return refuse(400, "invalid_json", "The request could not be read.");
  }
  try {
    if (search) {
      const found = await handleSearch(data.user.id, body, { config, db, fetch: fetch as unknown as Fetch, signal: req.signal, search: searchConfig(env, config) });
      return json(found.status, "body" in found ? found.body : {});
    }
    const reply = await handle(data.user.id, body, { config, db, fetch: fetch as unknown as Fetch, signal: req.signal });
    if ("stream" in reply) return new Response(reply.stream, { status: reply.status, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    return json(reply.status, reply.body);
  } catch {
    // No details: they could hold a key or a prompt.
    return refuse(500, "gateway_error", "Orqestra AI ran into an error. Nothing was charged.");
  }
});
