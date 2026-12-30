import assert from "node:assert/strict";
import test from "node:test";
import { cardRepaymentSchema } from "./goal-card";
import { rulesPutSchema } from "./monthly-close";
const familyId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const remainderGoalId = "44444444-4444-4444-8444-444444444444";

test("repayments require positive exact money, valid ids/date and strip reserved tags", () => {
  const body = { familyId, goalId, amount: 100.29, date: "2027-01-02", description: `Pago [goal:${goalId}]` };
  assert.equal(cardRepaymentSchema.parse(body).description, "Pago");
  for (const amount of [0, -1, 0.001, Infinity, NaN, 1_000_000.01, "100"]) {
    assert.equal(cardRepaymentSchema.safeParse({ ...body, amount }).success, false);
  }
  assert.equal(cardRepaymentSchema.safeParse({ ...body, date: "2027-02-29" }).success, false);
  assert.equal(cardRepaymentSchema.safeParse({ ...body, reversesId: goalId }).success, true);
});

test("allowance destinations: preserve omission, enforce member uniqueness and distinct automatic goals", () => {
  const body = { familyId, goals: [], remainderGoalId, eventsGoalId: null };
  assert.equal(rulesPutSchema.parse(body).mealAllowanceRules, undefined);
  const rule = { memberId, destination: "goal", goalId };
  assert.ok(rulesPutSchema.safeParse({ ...body, mealAllowanceRules: [rule] }).success);
  assert.ok(rulesPutSchema.safeParse({ ...body, mealAllowanceRules: [{ memberId, destination: "shared" }] }).success);
  for (const mealAllowanceRules of [[rule, rule], [{ ...rule, goalId: remainderGoalId }], [{ memberId, destination: "goal" }]]) {
    assert.equal(rulesPutSchema.safeParse({ ...body, mealAllowanceRules }).success, false);
  }
  assert.equal(rulesPutSchema.safeParse({ ...body, goals: [{ goalId, fixedAmount: 10 }], mealAllowanceRules: [rule] }).success, false);
});
