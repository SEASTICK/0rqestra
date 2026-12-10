export const SHIPPING = 4900;
export const FREE_FROM = 50000;

export function shippingFor(amountBeforeTax) {
  return amountBeforeTax >= FREE_FROM ? 0 : SHIPPING;
}
