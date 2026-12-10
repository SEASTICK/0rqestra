import { getProfile } from "./users.js";
export async function placeOrder(db, userId, items) {
  if (!Array.isArray(items) || !items.length) throw new Error("An order needs items");
  const user = await getProfile(db, userId);
  if (!user.active) throw new Error("The user is not active");
  const amount = items.reduce((s, i) => s + i.price * i.qty, 0);
  return db.put("orders", { userId, items, amount, status: "placed" });
}
export async function ordersOf(db, userId) {
  return (await db.all("orders")).filter((o) => o.userId === userId);
}
export async function cancelOrder(db, orderId) {
  const order = await db.get("orders", orderId);
  if (!order) throw new Error(`No order ${orderId}`);
  if (order.status === "cancelled") return order;
  return db.put("orders", { ...order, status: "cancelled" });
}
