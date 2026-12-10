import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "../src/db.js";
import { getProfile, rename } from "../src/users.js";
const db = () => createDb({ users: [{ id: "u1", name: "Ada", email: "ada@example.com" }] });
test("getProfile answers with the profile", async () => {
  assert.deepEqual(await getProfile(db(), "u1"), { id: "u1", name: "Ada", email: "ada@example.com", active: true });
});
test("rename refuses a blank name", async () => {
  await assert.rejects(rename(db(), "u1", "  "), /name/);
});
