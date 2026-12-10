import { total } from "./pricing.js";

export function checkout(lines, inventory, pay, options = {}) {
  const reserved = [];
  try {
    for (const line of lines) {
      inventory.reserve(line.sku, line.qty);
      reserved.push(line);
    }
    const amount = total(lines, options);
    if (!pay(amount)) throw new Error("Payment declined");
    return { lines, amount };
  } catch (error) {
    for (const line of reserved) inventory.release(line.sku, line.qty);
    throw error;
  }
}
