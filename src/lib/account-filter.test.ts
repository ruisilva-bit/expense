import assert from "node:assert/strict";
import { test } from "node:test";
import { activeAccounts } from "./account-filter";

test("activeAccounts removes archived rows and keeps null or missing archived_at", () => {
  const rows = [
    { id: "a", archived_at: null },
    { id: "b", archived_at: "2026-12-15T00:00:00Z" },
    { id: "c" },
    { id: "d", archived_at: undefined },
  ];
  assert.deepEqual(activeAccounts(rows).map((r) => r.id), ["a", "c", "d"]);
});

test("activeAccounts on an empty list returns an empty list", () => {
  assert.deepEqual(activeAccounts([]), []);
});

import { changedAccountIds } from "./account-filter";

test("changedAccountIds returns only new, non-empty, distinct ids", () => {
  assert.deepEqual(changedAccountIds([["a", "a"], ["b", "c"], [null, "c"], ["d", null], ["e", undefined]]), ["c"]);
  assert.deepEqual(changedAccountIds([]), []);
});
