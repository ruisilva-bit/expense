import assert from "node:assert/strict";
import { test } from "node:test";
import { menuPlacement, nextIndex, typeaheadIndex } from "./listbox";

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

test("menu opens below when there is room", () => {
  const p = menuPlacement({ top: 100, bottom: 140, left: 20, width: 200 }, 800, 256);
  assert.equal(p.placement, "below");
  assert.equal(p.top, 144);
  assert.equal(p.maxHeight, 256);
  assert.equal(p.left, 20);
  assert.equal(p.width, 200);
});

test("menu opens above when there is not enough room below", () => {
  const p = menuPlacement({ top: 600, bottom: 640, left: 0, width: 100 }, 700, 256);
  assert.equal(p.placement, "above");
  assert.equal(p.bottom, 700 - 600 + 4);
  assert.equal(p.maxHeight, 256);
});

test("menu shrinks to the larger side when neither fits", () => {
  const below = menuPlacement({ top: 120, bottom: 160, left: 0, width: 100 }, 320, 256);
  assert.equal(below.placement, "below");
  assert.equal(below.maxHeight, 320 - 160 - 4 - 8);
  const above = menuPlacement({ top: 200, bottom: 240, left: 0, width: 100 }, 320, 256);
  assert.equal(above.placement, "above");
  assert.equal(above.maxHeight, 200 - 4 - 8);
});
