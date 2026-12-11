import { getProfile } from "./users.js";
export async function notifyUser(db, userId, text) {
  const user = await getProfile(db, userId);
  await db.send({ to: user.email, text });
  return { to: user.email };
}
