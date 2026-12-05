// Customer-facing plan ids. This is only a contract for the upcoming plan selector: it contains
// no prices or allowances and cannot upgrade an account or start a payment.
export const CUSTOMER_PLAN_IDS = ["free", "plus", "pro"] as const;
export type CustomerPlanId = typeof CUSTOMER_PLAN_IDS[number];

export function customerPlanId(value: unknown): CustomerPlanId | null {
  return typeof value === "string" && CUSTOMER_PLAN_IDS.includes(value as CustomerPlanId)
    ? value as CustomerPlanId
    : null;
}
