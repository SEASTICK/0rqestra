// Orqestra's own acceptance tests for the end-to-end test (scripts/e2e-orqestra-ai.mjs). The agents never see this
// file: it is copied in only after their run, into a separate copy of their work, and run there. It checks the
// interface the request asked for, nothing more:
//
//   src/todos.js (an ES module) exports addTodo(list, text), toggleTodo(list, id), removeTodo(list, id) and
//   remaining(list). A to-do is { id, text, done }. The functions return a new list and never change the one given.
import assert from "node:assert/strict";
import { test } from "node:test";

const m = await import(new URL("../src/todos.js", import.meta.url));

test("exports the four functions", () => {
  for (const name of ["addTodo", "toggleTodo", "removeTodo", "remaining"]) assert.equal(typeof m[name], "function", name);
});

test("adds a to-do with an id, the trimmed text and done false, at the end", () => {
  const one = m.addTodo([], "  Buy milk  ");
  assert.equal(one.length, 1);
  assert.equal(one[0].text, "Buy milk");
  assert.equal(one[0].done, false);
  assert.notEqual(one[0].id, undefined);
  const two = m.addTodo(one, "Call Bo");
  assert.deepEqual(two.map((t) => t.text), ["Buy milk", "Call Bo"]);
  assert.notEqual(two[0].id, two[1].id);
});

test("ignores empty and blank text", () => {
  const list = m.addTodo([], "A");
  assert.deepEqual(m.addTodo(list, ""), list);
  assert.deepEqual(m.addTodo(list, "   "), list);
});

test("toggles one to-do, back and forth, and leaves the others", () => {
  const list = m.addTodo(m.addTodo([], "A"), "B");
  const once = m.toggleTodo(list, list[0].id);
  assert.deepEqual(once.map((t) => t.done), [true, false]);
  assert.deepEqual(m.toggleTodo(once, list[0].id).map((t) => t.done), [false, false]);
});

test("removes one to-do by id; an unknown id changes nothing", () => {
  const list = m.addTodo(m.addTodo(m.addTodo([], "A"), "B"), "C");
  assert.deepEqual(m.removeTodo(list, list[1].id).map((t) => t.text), ["A", "C"]);
  assert.deepEqual(m.removeTodo(list, "no-such-id").map((t) => t.text), ["A", "B", "C"]);
});

test("counts the to-dos not done", () => {
  const list = m.addTodo(m.addTodo(m.addTodo([], "A"), "B"), "C");
  assert.equal(m.remaining(list), 3);
  assert.equal(m.remaining(m.toggleTodo(list, list[2].id)), 2);
  assert.equal(m.remaining([]), 0);
});

test("never changes the list it is given", () => {
  const list = Object.freeze(m.addTodo([], "A").map((t) => Object.freeze({ ...t })));
  const copy = JSON.stringify(list);
  m.addTodo(list, "B");
  m.toggleTodo(list, list[0].id);
  m.removeTodo(list, list[0].id);
  assert.equal(JSON.stringify(list), copy);
});
