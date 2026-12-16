import assert from "node:assert/strict";
import test from "node:test";
import {
  closeBodySchema,
  closeQuerySchema,
  eurosToCents,
  eventCreateSchema,
  rulesPutSchema,
} from "./monthly-close";

const F = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const G = "44444444-4444-4444-8444-444444444444";

const income = (amount: unknown) => ({ memberId: M, categoryId: C, amount });
const body = (over: Record<string, unknown> = {}) => ({
  familyId: F,
  month: "2026-12-01",
  incomes: [income(1500)],
  overrides: {},
  ...over,
});

test("month must be the first day of a month", () => {
  assert.ok(closeQuerySchema.safeParse({ familyId: F, month: "2026-12-01" }).success);
  for (const month of ["2026-12-15", "2026-13-01", "2026-12", "", "abc"]) {
    assert.equal(closeQuerySchema.safeParse({ familyId: F, month }).success, false, month);
    assert.equal(closeBodySchema.safeParse(body({ month })).success, false, month);
  }
});

test("income amounts: negative, NaN, Infinity, >2 decimals and too large are refused", () => {
  for (const amount of [-1, Number.NaN, Infinity, 1.234, 1_000_000.01, "10", null]) {
    assert.equal(closeBodySchema.safeParse(body({ incomes: [income(amount)] })).success, false, String(amount));
  }
  assert.ok(closeBodySchema.safeParse(body({ incomes: [income(0)] })).success);
  assert.ok(closeBodySchema.safeParse(body({ incomes: [income(1_000_000)] })).success);
});

test("12345 euros becomes 1234500 cents", () => {
  const parsed = closeBodySchema.parse(body({ incomes: [income(12345)], overrides: { "goal:x": 10.1 } }));
  assert.equal(parsed.incomes[0].amountCents, 1234500);
  assert.equal(parsed.overrides["goal:x"], 1010);
  assert.equal(eurosToCents(0.29), 29);
});

test("at most 10 incomes", () => {
  const ten = Array.from({ length: 10 }, () => income(1));
  assert.ok(closeBodySchema.safeParse(body({ incomes: ten })).success);
  assert.equal(closeBodySchema.safeParse(body({ incomes: [...ten, income(1)] })).success, false);
});

test("overrides follow the same amount rule", () => {
  assert.equal(closeBodySchema.safeParse(body({ overrides: { events: -5 } })).success, false);
  assert.equal(closeBodySchema.safeParse(body({ overrides: { events: Number.NaN } })).success, false);
  assert.ok(closeBodySchema.safeParse(body({ overrides: { events: 0 } })).success);
});

test("rules: fixed amounts in euros, ids required", () => {
  const ok = { familyId: F, accounts: [{ accountId: M, fixedAmount: 650 }], goals: [{ goalId: G, fixedAmount: 120 }], remainderGoalId: G, eventsGoalId: null };
  assert.ok(rulesPutSchema.safeParse(ok).success);
  assert.equal(rulesPutSchema.safeParse({ ...ok, accounts: [{ accountId: M, fixedAmount: -1 }] }).success, false);
  assert.equal(rulesPutSchema.safeParse({ ...ok, remainderGoalId: "x" }).success, false);
});

test("rules: duplicate accountId or goalId is refused", () => {
  const base = { familyId: F, accounts: [{ accountId: M, fixedAmount: 1 }], goals: [{ goalId: G, fixedAmount: 1 }], remainderGoalId: G, eventsGoalId: null };
  assert.equal(
    rulesPutSchema.safeParse({ ...base, accounts: [...base.accounts, { accountId: M, fixedAmount: 2 }] }).success,
    false,
  );
  assert.equal(
    rulesPutSchema.safeParse({ ...base, goals: [...base.goals, { goalId: G, fixedAmount: 2 }] }).success,
    false,
  );
});

test("events: month 1-12, amount > 0", () => {
  const ok = { familyId: F, name: "Aniversário", month: 12, day: 3, amount: 40 };
  assert.ok(eventCreateSchema.safeParse(ok).success);
  assert.equal(eventCreateSchema.safeParse({ ...ok, month: 13 }).success, false);
  assert.equal(eventCreateSchema.safeParse({ ...ok, amount: 0 }).success, false);
});
