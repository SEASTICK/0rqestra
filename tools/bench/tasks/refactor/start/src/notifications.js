import { getProfile } from "./users.js";

export function notifyUser(db, userId, text, cb) {
  getProfile(db, userId, (err, user) => {
    if (err) return cb(err);
    db.send({ to: user.email, text }, (err2) => (err2 ? cb(err2) : cb(null, { to: user.email })));
  });
}
