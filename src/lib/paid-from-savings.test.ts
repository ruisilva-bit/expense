import assert from "node:assert/strict";
import test from "node:test";
import { canBePaidFromSavings, planSavingsFlag, PAID_FROM_SAVINGS_ONLY_EXPENSES } from "./paid-from-savings";

const expense = { type: "expense", description: null, paid_from_savings: false };

test("only a normal expense can be paid from savings", () => {
  assert.equal(canBePaidFromSavings(expense), true);
  assert.equal(canBePaidFromSavings({ ...expense, type: "income" }), false);
  assert.equal(canBePaidFromSavings({ ...expense, type: "transfer" }), false);
  assert.equal(canBePaidFromSavings({ ...expense, transfer_id: "11111111-1111-4111-8111-111111111111" }), false);
  assert.equal(canBePaidFromSavings({ ...expense, goal_id: "g", goal_move_type: "spend" }), false);
  assert.equal(canBePaidFromSavings({ ...expense, goal_id: "g", goal_move_type: "allocate" }), false);
});

test("planSavingsFlag: mark, unmark, keep, refuse", () => {
  assert.deepEqual(planSavingsFlag(expense, { paid_from_savings: true }), { ok: true, next: true, write: true });
  assert.deepEqual(planSavingsFlag({ ...expense, paid_from_savings: true }, { paid_from_savings: false }), { ok: true, next: false, write: true });
  assert.deepEqual(planSavingsFlag({ ...expense, paid_from_savings: true }, {}), { ok: true, next: true, write: false });
  assert.deepEqual(planSavingsFlag(expense, {}), { ok: true, next: false, write: false });
  // type change to income drops the mark
  assert.deepEqual(planSavingsFlag({ ...expense, paid_from_savings: true }, { type: "income" }), { ok: true, next: false, write: true });
  assert.deepEqual(planSavingsFlag(expense, { type: "income", paid_from_savings: true }), {
    ok: false,
    status: 400,
    error: PAID_FROM_SAVINGS_ONLY_EXPENSES,
  });
  assert.equal(planSavingsFlag({ ...expense, goal_id: "g", goal_move_type: "spend" }, { paid_from_savings: true }).ok, false);
  // false on a row that cannot be marked: accepted, nothing to write
  assert.deepEqual(planSavingsFlag({ ...expense, type: "transfer" }, { paid_from_savings: false }), { ok: true, next: false, write: false });
  // an income can become a marked expense in the same patch
  assert.deepEqual(planSavingsFlag({ ...expense, type: "income" }, { type: "expense", paid_from_savings: true }), { ok: true, next: true, write: true });
});
