import { total } from "./pricing.js";

// Reserves stock, charges the payment, and returns the order. pay(amount) returns true when the payment went through.
export function checkout(lines, inventory, pay, options = {}) {
  for (const line of lines) inventory.reserve(line.sku, line.qty);
  const amount = total(lines, options);
  if (!pay(amount)) throw new Error("Payment declined");
  return { lines, amount };
}
