export function getProfile(db, id, cb) {
  db.get("users", id, (err, user) => {
    if (err) return cb(err);
    if (!user) return cb(new Error(`No user ${id}`));
    cb(null, { id: user.id, name: user.name, email: user.email, active: user.active !== false });
  });
}

export function rename(db, id, name, cb) {
  const clean = String(name ?? "").trim();
  if (!clean) return cb(new Error("A name is needed"));
  db.get("users", id, (err, user) => {
    if (err) return cb(err);
    if (!user) return cb(new Error(`No user ${id}`));
    db.put("users", { ...user, name: clean }, cb);
  });
}
