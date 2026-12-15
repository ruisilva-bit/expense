import assert from "node:assert/strict";
import { test } from "node:test";
import { nextIndex, typeaheadIndex } from "./listbox";

test("arrow keys clamp at the ends", () => {
  assert.equal(nextIndex(0, 3, "ArrowDown"), 1);
  assert.equal(nextIndex(2, 3, "ArrowDown"), 2);
  assert.equal(nextIndex(1, 3, "ArrowUp"), 0);
  assert.equal(nextIndex(0, 3, "ArrowUp"), 0);
});

test("no active option: down goes first, up goes last", () => {
  assert.equal(nextIndex(-1, 3, "ArrowDown"), 0);
  assert.equal(nextIndex(-1, 3, "ArrowUp"), 2);
});

test("Home and End", () => {
  assert.equal(nextIndex(1, 5, "Home"), 0);
  assert.equal(nextIndex(1, 5, "End"), 4);
});

test("empty list", () => {
  assert.equal(nextIndex(0, 0, "ArrowDown"), -1);
  assert.equal(nextIndex(-1, 0, "End"), -1);
});

test("typeahead single letter cycles and wraps", () => {
  const opts = ["Alpha", "Beta", "Banana", "Gamma"];
  assert.equal(typeaheadIndex(opts, "b", 0), 1);
  assert.equal(typeaheadIndex(opts, "b", 1), 2);
  assert.equal(typeaheadIndex(opts, "b", 2), 1);
  assert.equal(typeaheadIndex(opts, "A", 3), 0);
});

test("typeahead multi-letter buffer refines from current", () => {
  const opts = ["Alpha", "Beta", "Banana", "Gamma"];
  assert.equal(typeaheadIndex(opts, "ba", 1), 2);
  assert.equal(typeaheadIndex(opts, "be", 2), 1);
});

test("typeahead no match / empty", () => {
  assert.equal(typeaheadIndex(["A"], "z", 0), -1);
  assert.equal(typeaheadIndex([], "a", 0), -1);
  assert.equal(typeaheadIndex(["A"], "", 0), -1);
});
