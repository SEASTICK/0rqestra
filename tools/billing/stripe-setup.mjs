// Creates Orqestra's products and prices in Stripe (TEST MODE ONLY) from tools/billing/plans.json, and prints the SQL
// that stores the price ids, prices and credits in billing_plans (to paste into the Supabase SQL editor).
//
// This is an admin tool. It uses its own key, never the billing function's:
//   STRIPE_ADMIN_KEY   a restricted test key (rk_test_…) with Write on Products and Prices (and Customer portal for
//                      --portal). The billing function's key cannot change products or prices.
//   node tools/billing/stripe-setup.mjs            create what is missing, print the SQL
//   node tools/billing/stripe-setup.mjs --portal   also set up the Customer Portal (change plan, cancel at period end)
//
// Prices in Stripe cannot be changed, only replaced: a new amount gets a new price (its lookup key names the amount),
// and the SQL points the plan at it. Subscribers keep the price they have until they change plan.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export function readPlans(file = path.join(here, "plans.json")) {
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!/^[a-z]{3}$/.test(config.currency)) throw new Error("plans.json: currency must be three lowercase letters.");
  for (const p of config.plans) {
    if (!/^(free|pro|max|business)$/.test(p.id)) throw new Error(`plans.json: unknown plan ${p.id}.`);
    for (const k of ["credits_usd", "requests_per_minute", "max_open_requests", "price_month_cents", "price_year_cents"])
      if (!Number.isFinite(p[k]) || p[k] < 0) throw new Error(`plans.json: ${p.id}.${k} must be a number of at least 0.`);
  }
  return config;
}

export const lookupKey = (plan, interval, cents, currency) => `orqestra_${plan}_${interval}_${cents}_${currency}`;

export function client(key, api = "https://api.stripe.com", fetchImpl = fetch) {
  if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key ?? "")) throw new Error("STRIPE_ADMIN_KEY must be a test key (rk_test_… or sk_test_…).");
  const call = async (method, p, params) => {
    const body = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString() : undefined;
    const res = await fetchImpl(`${api}${p}`, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) }, ...(body ? { body } : {}) });
    const data = await res.json();
    if (!res.ok) throw new Error(`Stripe ${method} ${p}: ${data?.error?.message ?? res.status}`);
    return data;
  };
  return { get: (p, q = {}) => call("GET", `${p}?${new URLSearchParams(q)}`), post: (p, params) => call("POST", p, params) };
}

// Creates or finds the product and the prices of each paid plan. Returns {plan: {month, year}} price ids.
export async function setup(stripe, config) {
  const out = {};
  for (const plan of config.plans) {
    if (plan.id === "free") continue;
    const found = await stripe.get("/v1/products/search", { query: `metadata['orqestra_plan']:'${plan.id}'` }).catch(() => ({ data: [] }));
    const product = found.data?.[0] ?? (await stripe.post("/v1/products", { name: `Orqestra ${plan.name}`, "metadata[orqestra_plan]": plan.id }));
    out[plan.id] = {};
    for (const [interval, cents] of [["month", plan.price_month_cents], ["year", plan.price_year_cents]]) {
      if (!cents) continue;
      const key = lookupKey(plan.id, interval, cents, config.currency);
      const existing = await stripe.get("/v1/prices", { "lookup_keys[]": key, active: "true" });
      const price =
        existing.data?.[0] ??
        (await stripe.post("/v1/prices", { product: product.id, currency: config.currency, unit_amount: cents, "recurring[interval]": interval, lookup_key: key, "metadata[orqestra_plan]": plan.id }));
      out[plan.id][interval] = price.id;
    }
  }
  return out;
}

export async function setupPortal(stripe, config, prices) {
  const params = {
    "business_profile[headline]": "Orqestra subscription",
    "features[customer_update][enabled]": true,
    "features[customer_update][allowed_updates][0]": "email",
    "features[invoice_history][enabled]": true,
    "features[payment_method_update][enabled]": true,
    "features[subscription_cancel][enabled]": true,
    "features[subscription_cancel][mode]": "at_period_end",
    "features[subscription_update][enabled]": true,
    "features[subscription_update][default_allowed_updates][0]": "price",
    "features[subscription_update][proration_behavior]": "create_prorations",
  };
  let i = 0;
  for (const plan of config.plans) {
    const ids = prices[plan.id];
    if (!ids || !Object.keys(ids).length) continue;
    const product = (await stripe.get(`/v1/prices/${ids.month ?? ids.year}`)).product;
    params[`features[subscription_update][products][${i}][product]`] = typeof product === "string" ? product : product.id;
    Object.values(ids).forEach((id, j) => (params[`features[subscription_update][products][${i}][prices][${j}]`] = id));
    i += 1;
  }
  return stripe.post("/v1/billing_portal/configurations", params);
}

export function sql(config, prices) {
  const lines = ["-- Orqestra plans (from tools/billing/plans.json and Stripe test mode). Paste into the Supabase SQL editor.", "begin;"];
  for (const p of config.plans) {
    const row = {
      name: p.name,
      monthly_micros: Math.round(p.credits_usd * 1_000_000),
      requests_per_minute: p.requests_per_minute,
      max_open_requests: p.max_open_requests,
      price_month_cents: p.price_month_cents,
      price_year_cents: p.price_year_cents,
      currency: config.currency,
      stripe_price_month: prices[p.id]?.month ?? null,
      stripe_price_year: prices[p.id]?.year ?? null,
      available: true,
    };
    lines.push(`select public.billing_set_plan_config('${p.id}', '${JSON.stringify(row).replace(/'/g, "''")}'::jsonb);`);
  }
  lines.push("commit;", "");
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = readPlans();
  const stripe = client(process.env.STRIPE_ADMIN_KEY, process.env.STRIPE_API_BASE || undefined);
  const prices = await setup(stripe, config);
  if (process.argv.includes("--portal")) console.error(`Customer Portal: ${(await setupPortal(stripe, config, prices)).id}`);
  process.stdout.write(sql(config, prices));
}
