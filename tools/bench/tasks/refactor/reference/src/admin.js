import { ordersOf, cancelOrder } from "./orders.js";
import { notifyUser } from "./notifications.js";
export async function deactivateUser(db, userId) {
  const user = await db.get("users", userId);
  if (!user) throw new Error(`No user ${userId}`);
  await db.put("users", { ...user, active: false });
  const open = (await ordersOf(db, userId)).filter((o) => o.status === "placed");
  const cancelled = [];
  for (const o of open) { await cancelOrder(db, o.id); cancelled.push(o.id); }
  await notifyUser(db, userId, `Your account is closed. ${cancelled.length} order(s) cancelled.`);
  return cancelled;
}
