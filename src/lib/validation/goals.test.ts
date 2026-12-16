import assert from "node:assert/strict";
import test from "node:test";
import { createGoalSchema, deleteGoalSchema, updateGoalSchema } from "./goals";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

test("create: as the goals page sends it", () => {
  const r = createGoalSchema.safeParse({
    familyId: U1,
    name: " Férias ",
    target_amount: 1500,
    current_amount: 0,
    deadline: null,
    bank_account_id: U2,
  });
  assert.ok(r.success);
  assert.equal(r.data.name, "Férias");
  assert.equal(r.data.bankAccountId, U2);
  assert.equal(r.data.deadline, null);
});

test("create: accountId alias, missing current_amount, deadline with timestamp", () => {
  const r = createGoalSchema.safeParse({
    familyId: U1, name: "A", target_amount: 10, accountId: U2, deadline: "2027-05-01T10:00:00Z",
  });
  assert.ok(r.success);
  assert.equal(r.data.current_amount, 0);
  assert.equal(r.data.deadline, "2027-05-01");
  assert.equal(r.data.bankAccountId, U2);
});

test("create: invalid input is rejected", () => {
  const base = { familyId: U1, name: "A", target_amount: 10, bank_account_id: U2 };
  assert.ok(createGoalSchema.safeParse(base).success);
  for (const bad of [
    { ...base, name: "  " },
    { ...base, name: "x".repeat(121) },
    { ...base, target_amount: 0 },
    { ...base, target_amount: -5 },
    { ...base, target_amount: "10" },
    { ...base, current_amount: -1 },
    { ...base, deadline: "2027-02-30" },
    { ...base, familyId: "nope" },
    { ...base, bank_account_id: "nope" },
    { familyId: U1, name: "A", target_amount: 10 },
  ]) {
    assert.equal(createGoalSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("update: detail edit as the goals page sends it", () => {
  const r = updateGoalSchema.safeParse({
    goalId: U1, name: "N", target_amount: 100, current_amount: 20, deadline: null, bank_account_id: U2,
  });
  assert.ok(r.success);
  assert.equal(r.data.deadline, null);
});

test("update: movement exactly as the client sends it (Idempotency-Key travels in the header)", () => {
  const r = updateGoalSchema.safeParse({
    goalId: U1,
    movement_type: "allocate",
    movement_amount: 12.5,
    movement_description: "Reforço",
    movement_date: "2026-12-14",
  });
  assert.ok(r.success);
  assert.equal(r.data.movement_type, "allocate");
  assert.equal(r.data.movement_amount, 12.5);
  assert.equal(r.data.movement_date, "2026-12-14");
  assert.equal(r.data.operation_id, undefined);
});

test("update: legacy contribution_* and operation_id in the body", () => {
  const r = updateGoalSchema.safeParse({
    id: U1, contribution_amount: 5, contribution_date: "2026-12-14T00:00:00Z",
    operation_id: "3b241101-e2bb-4255-8caf-4136c566a962",
  });
  assert.ok(r.success);
  assert.equal(r.data.contribution_date, "2026-12-14");
});

test("update: reserved tags are stripped from movement descriptions", () => {
  const r = updateGoalSchema.safeParse({
    goalId: U1, movement_type: "spend", movement_amount: 1, movement_description: "x [goal:" + U2 + "]",
  });
  assert.ok(r.success);
  assert.ok(!String(r.data.movement_description).includes("[goal:"));
});

test("update: bad movement type / amount / ids are rejected", () => {
  for (const bad of [
    { goalId: U1, movement_type: "burn", movement_amount: 1 },
    { goalId: U1, movement_type: "allocate", movement_amount: 0 },
    { goalId: U1, movement_type: "allocate", movement_amount: -3 },
    { goalId: U1, movement_type: "allocate", movement_amount: 1.234 },
    { goalId: U1, movement_type: "allocate", movement_amount: 1, movement_date: "2026-13-01" },
    { goalId: U1, movement_type: "allocate", movement_amount: 1, movement_category_id: "x" },
    { movement_type: "allocate", movement_amount: 1 },
    { goalId: "x", name: "A" },
  ]) {
    assert.equal(updateGoalSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("delete", () => {
  assert.ok(deleteGoalSchema.safeParse({ goalId: U1 }).success);
  assert.ok(deleteGoalSchema.safeParse({ id: U1 }).success);
  assert.equal(deleteGoalSchema.safeParse({}).success, false);
  assert.equal(deleteGoalSchema.safeParse({ goalId: "x" }).success, false);
});
