import { subtotal } from "./cart.js";
import { promoDiscount } from "./promotions.js";
import { withTax } from "./tax.js";
import { shippingFor } from "./shipping.js";

// The total for a cart, in öre. See README.md for the order of the steps.
export function total(lines, { promo = null, discountPercent = 0 } = {}) {
  const sub = subtotal(lines);
  const afterPromo = sub - promoDiscount(promo, lines, sub);
  const taxed = withTax(afterPromo);
  const discounted = Math.round(taxed * (1 - discountPercent / 100));
  return discounted + shippingFor(afterPromo);
}
