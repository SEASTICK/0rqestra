import { priceOf } from "./catalog.js";

export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + priceOf(line.sku) * line.qty, 0);
}
