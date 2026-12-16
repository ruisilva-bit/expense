import assert from "node:assert/strict";
import test from "node:test";
import { exportTransactionsQuerySchema } from "./export";

const F = "11111111-1111-4111-8111-111111111111";

test("export query: valid range, account optional ('' ignored)", () => {
  const r = exportTransactionsQuerySchema.safeParse({ familyId: F, from: "2026-01-01", to: "2026-01-31", account_id: "" });
  assert.ok(r.success);
  assert.equal(r.data.account_id, undefined);
});

test("export query: from after to is rejected", () => {
  assert.equal(exportTransactionsQuerySchema.safeParse({ familyId: F, from: "2026-02-01", to: "2026-01-31" }).success, false);
});

test("export query: at most 366 days", () => {
  assert.ok(exportTransactionsQuerySchema.safeParse({ familyId: F, from: "2024-01-01", to: "2024-12-31" }).success); // 366 days (leap year)
  assert.equal(exportTransactionsQuerySchema.safeParse({ familyId: F, from: "2025-01-01", to: "2026-01-02" }).success, false); // 367 days
});

test("export query: invalid dates and ids", () => {
  assert.equal(exportTransactionsQuerySchema.safeParse({ familyId: F, from: "2026-02-30", to: "2026-03-01" }).success, false);
  assert.equal(exportTransactionsQuerySchema.safeParse({ familyId: "x", from: "2026-01-01", to: "2026-01-02" }).success, false);
  assert.equal(exportTransactionsQuerySchema.safeParse({ familyId: F, from: "2026-01-01", to: "2026-01-02", account_id: "x" }).success, false);
});
