// Unit prices in öre.
export const CATALOG = {
  apple: { name: "Apple", price: 650 },
  bread: { name: "Bread", price: 3200 },
  cheese: { name: "Cheese", price: 8900 },
  coffee: { name: "Coffee", price: 5900 },
  milk: { name: "Milk", price: 1850 },
};

export function priceOf(sku) {
  const item = CATALOG[sku];
  if (!item) throw new Error(`Unknown SKU: ${sku}`);
  return item.price;
}
