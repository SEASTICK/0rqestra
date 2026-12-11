// Customer-facing plan ids (billing_plans in supabase/migrations/20261212100000_billing_stripe.sql). Prices, credits
// and limits come from the server; this file only knows which ids are plans.
export const CUSTOMER_PLAN_IDS = ["free", "pro", "max", "business"] as const;
export type CustomerPlanId = typeof CUSTOMER_PLAN_IDS[number];

export function customerPlanId(value: unknown): CustomerPlanId | null {
  return typeof value === "string" && CUSTOMER_PLAN_IDS.includes(value as CustomerPlanId)
    ? value as CustomerPlanId
    : null;
}
