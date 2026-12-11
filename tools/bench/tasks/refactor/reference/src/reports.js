import { ordersOf } from "./orders.js";
export async function totalSpent(db, userId) {
  return (await ordersOf(db, userId)).filter((o) => o.status !== "cancelled").reduce((s, o) => s + o.amount, 0);
}
export async function topCustomers(db, n) {
  const users = await db.all("users");
  const totals = await Promise.all(users.map(async (u) => ({ id: u.id, name: u.name, spent: await totalSpent(db, u.id) })));
  return totals.sort((a, b) => b.spent - a.spent || a.id.localeCompare(b.id)).slice(0, n);
}
