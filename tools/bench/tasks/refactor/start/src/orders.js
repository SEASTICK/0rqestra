import { getProfile } from "./users.js";

export function placeOrder(db, userId, items, cb) {
  if (!Array.isArray(items) || !items.length) return cb(new Error("An order needs items"));
  getProfile(db, userId, (err, user) => {
    if (err) return cb(err);
    if (!user.active) return cb(new Error("The user is not active"));
    const amount = items.reduce((s, i) => s + i.price * i.qty, 0);
    db.put("orders", { userId, items, amount, status: "placed" }, cb);
  });
}

export function ordersOf(db, userId, cb) {
  db.all("orders", (err, orders) => {
    if (err) return cb(err);
    cb(null, orders.filter((o) => o.userId === userId));
  });
}

export function cancelOrder(db, orderId, cb) {
  db.get("orders", orderId, (err, order) => {
    if (err) return cb(err);
    if (!order) return cb(new Error(`No order ${orderId}`));
    if (order.status === "cancelled") return cb(null, order);
    db.put("orders", { ...order, status: "cancelled" }, cb);
  });
}
