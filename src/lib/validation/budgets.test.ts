import assert from "node:assert/strict";
import test from "node:test";
import { budgetsQuerySchema, deleteBudgetSchema, upsertBudgetSchema } from "./budgets";

const F = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";

test("budgets query: month optional, '' ignored, must be YYYY-MM", () => {
  assert.ok(budgetsQuerySchema.safeParse({ familyId: F }).success);
  assert.ok(budgetsQuerySchema.safeParse({ familyId: F, month: "" }).success);
  assert.ok(budgetsQuerySchema.safeParse({ familyId: F, month: "2026-12" }).success);
  for (const month of ["2026-13", "2026-00", "2026-1", "12-2026", "abc"]) {
    assert.equal(budgetsQuerySchema.safeParse({ familyId: F, month }).success, false, month);
  }
  assert.equal(budgetsQuerySchema.safeParse({ month: "2026-01" }).success, false);
});

test("upsert: amount > 0 with at most 2 decimals", () => {
  assert.ok(upsertBudgetSchema.safeParse({ familyId: F, category_id: C, monthly_amount: 250.5 }).success);
  for (const monthly_amount of [0, -1, 1.234, "10", null, Number.NaN, 1e12]) {
    assert.equal(upsertBudgetSchema.safeParse({ familyId: F, category_id: C, monthly_amount }).success, false, String(monthly_amount));
  }
});

test("upsert / delete: ids are required UUIDs", () => {
  assert.equal(upsertBudgetSchema.safeParse({ familyId: F, category_id: "x", monthly_amount: 1 }).success, false);
  assert.equal(upsertBudgetSchema.safeParse({ familyId: F, monthly_amount: 1 }).success, false);
  assert.ok(deleteBudgetSchema.safeParse({ familyId: F, category_id: C }).success);
  assert.equal(deleteBudgetSchema.safeParse({ familyId: F }).success, false);
});
