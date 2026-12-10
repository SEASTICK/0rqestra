import { getProfile } from "./users.js";
import { ordersOf } from "./orders.js";
export async function exportUser(db, userId) {
  const profile = await getProfile(db, userId);
  const orders = await ordersOf(db, userId);
  return JSON.stringify({ profile, orders: orders.map((o) => ({ id: o.id, amount: o.amount, status: o.status })) });
}
