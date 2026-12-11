export const TAX_RATE = 0.25;

export function withTax(amount) {
  return amount + Math.round(amount * TAX_RATE);
}
