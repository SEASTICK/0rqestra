// Orqestra billing, a Supabase Edge Function (Deno): Stripe Checkout, the Customer Portal and Stripe's webhook, in
// test mode. The logic is in core.ts; this file connects it to Supabase and Stripe. See docs/betalning.md.
//
// Not deployed until Philip says so; then (typed in a terminal, never in git or chat):
//   supabase secrets set STRIPE_SECRET_KEY=<rk_test_…> BILLING_RETURN_URL=<the app's address> --project-ref pcvfhmoedimxzpvsybkh
//   supabase functions deploy billing --no-verify-jwt --project-ref pcvfhmoedimxzpvsybkh
//   supabase secrets set STRIPE_WEBHOOK_SECRET=<whsec_…> --project-ref pcvfhmoedimxzpvsybkh   (after the endpoint exists)
// --no-verify-jwt because Stripe calls the webhook without a Supabase sign-in; checkout and portal check the sign-in
// themselves below.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { BillingError, Stripe, checkout, configFrom, portal, webhook, type BillingDb, type Plan } from "./core.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };

const env = (name: string) => Deno.env.get(name);
const json = (status: number, body: unknown, origin: string | null = null) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors(origin) } });

// The app calls checkout and portal from the web app and the desktop app; Stripe calls the webhook server to server.
function cors(origin: string | null): Record<string, string> {
  const allowed = (env("BILLING_ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization, apikey, content-type", "access-control-allow-methods": "POST, OPTIONS", vary: "origin" };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  const action = req.method === "POST" ? (["checkout", "portal", "webhook"].find((a) => path.endsWith(`/${a}`)) ?? null) : null;
  if (!action) return json(404, { error: "not_found" }, origin);
  const url = env("SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY");
  const service = env("SUPABASE_SERVICE_ROLE_KEY");
  const config = configFrom(env);
  if (!url || !anon || !service || !config) return json(503, { error: "not_enabled", message: "Payments are not switched on yet." }, origin);

  const admin = createClient(url, service, { auth: { persistSession: false } });
  const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const r = await admin.rpc(fn, args);
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const db: BillingDb = {
    plans: async () => {
      const r = await admin.from("billing_plans").select("id, monthly_micros, stripe_price_month, stripe_price_year, available");
      if (r.error) throw new Error(r.error.message);
      return r.data as Plan[];
    },
    customer: (user, customer) => rpc("billing_customer", { p_user: user, p_customer: customer, p_mode: "test" }),
    userForCustomer: (customer) => rpc("billing_user_for_customer", { p_customer: customer }),
    hasActiveSubscription: async (user) => {
      const r = await admin.from("billing_subscriptions").select("subscription_id").eq("user_id", user).in("status", ["active", "trialing", "past_due", "incomplete"]).limit(1);
      if (r.error) throw new Error(r.error.message);
      return (r.data ?? []).length > 0;
    },
    currentPlan: async (user) => {
      const r = await admin.from("billing_accounts").select("plan").eq("user_id", user).maybeSingle();
      if (r.error) throw new Error(r.error.message);
      return (r.data?.plan as string | undefined) ?? "free";
    },
    eventBegin: (id, type) => rpc("billing_event_begin", { p_id: id, p_type: type }),
    eventEnd: (id, error) => rpc("billing_event_end", { p_id: id, p_error: error }),
    syncSubscription: (user, sub) => rpc("billing_sync_subscription", { p_user: user, p_sub: sub }),
    invoicePaid: (user, invoice, plan, start) => rpc("billing_invoice_paid", { p_user: user, p_invoice: invoice, p_plan: plan, p_period_start: start }),
    refund: (user, source, plan, share) => rpc("billing_refund", { p_user: user, p_refund: source, p_plan: plan, p_share: share }),
    isTester: (user) => rpc("billing_is_tester", { p_user: user }),
    recordPayment: (user, payment) => rpc("billing_record_payment", { p_user: user, p_payment: payment }),
  };
  const stripe = new Stripe(config, fetch);

  try {
    if (action === "webhook") {
      const result = await webhook(config, stripe, db, await req.text(), req.headers.get("stripe-signature"));
      return json(200, { received: true, result });
    }
    const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!token) return json(401, { error: "not_signed_in" }, origin);
    const { data, error } = await createClient(url, anon).auth.getUser(token);
    if (error || !data.user) return json(401, { error: "not_signed_in" }, origin);
    // A person who has not confirmed their email address cannot pay (or get credits) yet.
    if (!data.user.email_confirmed_at) return json(403, { error: "email_not_confirmed", message: "Confirm your email address first." }, origin);
    const person = { id: data.user.id, email: data.user.email ?? null };
    if (action === "portal") return json(200, await portal(config, stripe, db, person), origin);
    let body: unknown = {};
    try {
      body = await req.json();
    } catch {
      return json(400, { error: "invalid_json" }, origin);
    }
    return json(200, await checkout(config, stripe, db, person, body), origin);
  } catch (error) {
    if (error instanceof BillingError) return json(error.status, { error: error.code, message: error.message }, origin);
    console.error("billing", action, error instanceof Error ? error.message : String(error));
    return json(500, { error: "billing_failed", message: "Something went wrong. Try again." }, origin);
  }
});
