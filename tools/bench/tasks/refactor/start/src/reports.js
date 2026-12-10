import { ordersOf } from "./orders.js";

export function totalSpent(db, userId, cb) {
  ordersOf(db, userId, (err, orders) => {
    if (err) return cb(err);
    cb(null, orders.filter((o) => o.status !== "cancelled").reduce((s, o) => s + o.amount, 0));
  });
}

export function topCustomers(db, n, cb) {
  db.all("users", (err, users) => {
    if (err) return cb(err);
    const totals = [];
    let left = users.length;
    if (!left) return cb(null, []);
    let failed = false;
    for (const u of users) {
      totalSpent(db, u.id, (err2, spent) => {
        if (failed) return;
        if (err2) { failed = true; return cb(err2); }
        totals.push({ id: u.id, name: u.name, spent });
        if (--left === 0) cb(null, totals.sort((a, b) => b.spent - a.spent || a.id.localeCompare(b.id)).slice(0, n));
      });
    }
  });
}
