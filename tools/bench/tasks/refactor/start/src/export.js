import { getProfile } from "./users.js";
import { ordersOf } from "./orders.js";

export function exportUser(db, userId, cb) {
  getProfile(db, userId, (err, profile) => {
    if (err) return cb(err);
    ordersOf(db, userId, (err2, orders) => {
      if (err2) return cb(err2);
      cb(null, JSON.stringify({ profile, orders: orders.map((o) => ({ id: o.id, amount: o.amount, status: o.status })) }));
    });
  });
}
