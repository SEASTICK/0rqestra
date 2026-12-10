// Promo codes lower the subtotal. Unknown codes are ignored.
const PROMOS = {
  WELCOME10: (lines, amount) => Math.min(1000, amount),
};

export function promoDiscount(code, lines, amount) {
  const promo = code ? PROMOS[code] : null;
  return promo ? promo(lines, amount) : 0;
}
