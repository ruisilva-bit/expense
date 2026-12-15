import assert from "node:assert/strict";
import { test } from "node:test";
import { nextFocusIndex } from "./focus-trap";

test("forward wraps around", () => {
  assert.equal(nextFocusIndex(0, 3, false), 1);
  assert.equal(nextFocusIndex(2, 3, false), 0);
});

test("shift wraps backwards", () => {
  assert.equal(nextFocusIndex(2, 3, true), 1);
  assert.equal(nextFocusIndex(0, 3, true), 2);
});

test("count 0 returns -1", () => {
  assert.equal(nextFocusIndex(0, 0, false), -1);
  assert.equal(nextFocusIndex(-1, 0, true), -1);
});

test("count 1 stays on the only element", () => {
  assert.equal(nextFocusIndex(0, 1, false), 0);
  assert.equal(nextFocusIndex(0, 1, true), 0);
});

test("focus outside the list enters at the edges", () => {
  assert.equal(nextFocusIndex(-1, 3, false), 0);
  assert.equal(nextFocusIndex(-1, 3, true), 2);
  assert.equal(nextFocusIndex(9, 3, false), 0);
});
