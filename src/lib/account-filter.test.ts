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
