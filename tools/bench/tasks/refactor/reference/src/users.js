export async function getProfile(db, id) {
  const user = await db.get("users", id);
  if (!user) throw new Error(`No user ${id}`);
  return { id: user.id, name: user.name, email: user.email, active: user.active !== false };
}
export async function rename(db, id, name) {
  const clean = String(name ?? "").trim();
  if (!clean) throw new Error("A name is needed");
  const user = await db.get("users", id);
  if (!user) throw new Error(`No user ${id}`);
  return db.put("users", { ...user, name: clean });
}
