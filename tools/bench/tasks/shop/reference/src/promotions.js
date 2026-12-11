import { priceOf } from "./catalog.js";

const PROMOS = {
  WELCOME10: (lines, amount) => Math.min(1000, amount),
  BUY2GET1: (lines) => {
    const qty = {};
    for (const l of lines) qty[l.sku] = (qty[l.sku] ?? 0) + l.qty;
    return Object.entries(qty).reduce((sum, [sku, n]) => sum + Math.floor(n / 3) * priceOf(sku), 0);
  },
};

export function promoDiscount(code, lines, amount) {
  const promo = code ? PROMOS[code] : null;
  return promo ? promo(lines, amount) : 0;
}
