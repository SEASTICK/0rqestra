import { createHash } from "node:crypto";

export const hash = (password) => createHash("sha256").update(String(password)).digest("hex");

export function login(db, id, password, cb) {
  db.get("users", id, (err, user) => {
    if (err) return cb(err);
    if (!user || user.active === false || user.passwordHash !== hash(password)) return cb(new Error("Wrong user or password"));
    cb(null, { userId: user.id, token: hash(`${user.id}:${user.passwordHash}`).slice(0, 16) });
  });
}
