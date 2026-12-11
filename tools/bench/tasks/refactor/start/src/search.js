export function findByName(db, query, cb) {
  const q = String(query ?? "").toLowerCase();
  db.all("users", (err, users) => {
    if (err) return cb(err);
    cb(null, users.filter((u) => u.name.toLowerCase().includes(q)).map((u) => u.id).sort());
  });
}
