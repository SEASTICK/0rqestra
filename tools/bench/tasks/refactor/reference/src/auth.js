import { createHash } from "node:crypto";
export const hash = (password) => createHash("sha256").update(String(password)).digest("hex");
export async function login(db, id, password) {
  const user = await db.get("users", id);
  if (!user || user.active === false || user.passwordHash !== hash(password)) throw new Error("Wrong user or password");
  return { userId: user.id, token: hash(`${user.id}:${user.passwordHash}`).slice(0, 16) };
}
