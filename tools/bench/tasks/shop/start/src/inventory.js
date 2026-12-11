// Stock per SKU, and reservations made during checkout.
export function createInventory(stock) {
  const available = { ...stock };
  return {
    available: (sku) => available[sku] ?? 0,
    reserve(sku, qty) {
      if ((available[sku] ?? 0) < qty) throw new Error(`Not enough ${sku}`);
      available[sku] -= qty;
    },
    release(sku, qty) {
      available[sku] = (available[sku] ?? 0) + qty;
    },
  };
}
