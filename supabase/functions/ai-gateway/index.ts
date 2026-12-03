// Orqestra AI gateway, a Supabase Edge Function (Deno). Not deployed until Philip says so; then:
//   supabase secrets set GATEWAY_ENABLED=true GATEWAY_RATES='{"<model>":{"provider":"anthropic","input":<USD per 1M input tokens>,"output":<USD per 1M output tokens>}}'
//   supabase secrets set ANTHROPIC_API_KEY=… OPENAI_API_KEY=…      (typed in the terminal, never in git or chat)
//   supabase functions deploy ai-gateway
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. The caller sends their
// Orqestra sign-in (Authorization: Bearer <access token>); Supabase checks it (verify_jwt) and so does this function.
// See docs/orqestra-ai.md.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { configFrom, handle, type Database, type Fetch, type Provider } from "./core.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };

const env = (name: string) => Deno.env.get(name);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const url = env("SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY");
  const service = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return json(503, { error: "not_enabled" });
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return json(401, { error: "not_signed_in" });
  const { data, error } = await createClient(url, anon).auth.getUser(token);
  if (error || !data.user) return json(401, { error: "not_signed_in" });
  const admin = createClient(url, service, { auth: { persistSession: false } });
  const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const r = await admin.rpc(fn, args);
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const db: Database = {
    reserve: (user, micros) => rpc("gateway_reserve", { p_user: user, p_micros: micros }),
    settle: (hold, micros, outcome, provider: Provider, model, input, output, project) =>
      rpc("gateway_settle", { p_hold: hold, p_micros: micros, p_outcome: outcome, p_provider: provider, p_model: model, p_input: input, p_output: output, p_project: project }),
  };
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "invalid_json" });
  }
  try {
    const reply = await handle(data.user.id, body, { config: configFrom(env), db, fetch: fetch as unknown as Fetch, signal: req.signal });
    return json(reply.status, reply.body);
  } catch {
    // No details: they could hold a key or a prompt.
    return json(500, { error: "gateway_error" });
  }
});
