import test from "node:test";
import assert from "node:assert/strict";
import { addTodo, remaining } from "../src/todos.js";
test("adds and counts", () => { assert.equal(remaining(addTodo([], "a")), 1); });
