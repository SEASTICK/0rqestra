export async function findByName(db, query) {
  const q = String(query ?? "").toLowerCase();
  return (await db.all("users")).filter((u) => u.name.toLowerCase().includes(q)).map((u) => u.id).sort();
}
