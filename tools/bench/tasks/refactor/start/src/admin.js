import { ordersOf, cancelOrder } from "./orders.js";
import { notifyUser } from "./notifications.js";

// Deactivates a user, cancels their open orders one at a time, and tells them. Answers with the cancelled order ids.
export function deactivateUser(db, userId, cb) {
  db.get("users", userId, (err, user) => {
    if (err) return cb(err);
    if (!user) return cb(new Error(`No user ${userId}`));
    db.put("users", { ...user, active: false }, (err2) => {
      if (err2) return cb(err2);
      ordersOf(db, userId, (err3, orders) => {
        if (err3) return cb(err3);
        const open = orders.filter((o) => o.status === "placed");
        const cancelled = [];
        const step = (i) => {
          if (i === open.length) {
            return notifyUser(db, userId, `Your account is closed. ${cancelled.length} order(s) cancelled.`, (err4) => (err4 ? cb(err4) : cb(null, cancelled)));
          }
          cancelOrder(db, open[i].id, (err5) => {
            if (err5) return cb(err5);
            cancelled.push(open[i].id);
            step(i + 1);
          });
        };
        step(0);
      });
    });
  });
}
