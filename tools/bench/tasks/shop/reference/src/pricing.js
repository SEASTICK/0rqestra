import { subtotal } from "./cart.js";
import { promoDiscount } from "./promotions.js";
import { withTax } from "./tax.js";
import { shippingFor } from "./shipping.js";

export function total(lines, { promo = null, discountPercent = 0 } = {}) {
  const sub = subtotal(lines);
  const afterPromo = sub - promoDiscount(promo, lines, sub);
  const discounted = Math.round(afterPromo * (1 - discountPercent / 100));
  return withTax(discounted) + shippingFor(discounted);
}
