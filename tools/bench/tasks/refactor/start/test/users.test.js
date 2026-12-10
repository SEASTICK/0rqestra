import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "../src/db.js";
import { getProfile, rename } from "../src/users.js";

const db = () => createDb({ users: [{ id: "u1", name: "Ada", email: "ada@example.com" }] });

test("getProfile answers with the profile", (t, done) => {
  getProfile(db(), "u1", (err, p) => {
    assert.ifError(err);
    assert.deepEqual(p, { id: "u1", name: "Ada", email: "ada@example.com", active: true });
    done();
  });
});

test("rename refuses a blank name", (t, done) => {
  rename(db(), "u1", "  ", (err) => {
    assert.match(err.message, /name/);
    done();
  });
});
