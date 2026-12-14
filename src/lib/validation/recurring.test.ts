import assert from "node:assert/strict";
import test from "node:test";
import { deleteRecurringSchema, isKnownFrequency, postRecurringSchema, updateRecurringSchema } from "./recurring";

const F = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const M = "33333333-3333-4333-8333-333333333333";

test("post: recalculate shape (what the client sends)", () => {
  const r = postRecurringSchema.safeParse({ familyId: F, action: "recalculate" });
  assert.ok(r.success);
  assert.equal(r.data.action, "recalculate");
  assert.ok(postRecurringSchema.safeParse({ familyId: F, action: " Recalculate " }).success);
  assert.equal(postRecurringSchema.safeParse({ action: "recalculate" }).success, false);
  assert.equal(postRecurringSchema.safeParse({ familyId: "x", action: "recalculate" }).success, false);
});

test("post: create payload sent by the recurring page", () => {
  const r = postRecurringSchema.safeParse({
    familyId: F, bank_account_id: A, assigned_to: M, member_ids: [M], amount: 12.5,
    category_id: null, frequency: "every:2:week", next_execution_date: "2026-12-14", description: null,
  });
  assert.ok(r.success);
  assert.equal(r.data.action, "create");
  if (r.data.action !== "create") return;
  assert.equal(r.data.category_id, null);
  assert.equal(r.data.frequency, "every:2:week");
  assert.equal(r.data.description, null);
});

test("post: create minimal; empty strings mean none; timestamps are cut to the date", () => {
  const r = postRecurringSchema.safeParse({
    familyId: F, bank_account_id: A, amount: 5, assigned_to: "", category_id: "", member_ids: [M, ""],
    next_execution_date: "2026-12-14T10:00:00Z", frequency: "",
  });
  assert.ok(r.success);
  if (r.data.action !== "create") return;
  assert.equal(r.data.assigned_to, null);
  assert.equal(r.data.next_execution_date, "2026-12-14");
  assert.deepEqual(r.data.member_ids, [M]);
  assert.equal(r.data.frequency, undefined);
});

test("post: legacy frequencies and text form are accepted", () => {
  for (const f of ["daily", "weekly", "monthly", "quarterly", "yearly", "Monthly", "every:3:months", "every 2 weeks", "every:1:day"]) {
    assert.ok(isKnownFrequency(f), f);
    assert.ok(postRecurringSchema.safeParse({ familyId: F, bank_account_id: A, amount: 1, frequency: f }).success, f);
  }
});

test("post: invalid create input is rejected", () => {
  const base = { familyId: F, bank_account_id: A, amount: 10 };
  for (const bad of [
    { ...base, frequency: "fortnightly" },
    { ...base, frequency: "every:x:day" },
    { ...base, frequency: "every:2:hours" },
    { ...base, frequency: 5 },
    { ...base, amount: 0 },
    { ...base, amount: -1 },
    { ...base, amount: "10" },
    { ...base, amount: 1.234 },
    { ...base, bank_account_id: undefined },
    { ...base, bank_account_id: "x" },
    { ...base, familyId: undefined },
    { ...base, next_execution_date: "2026-02-30" },
    { ...base, next_execution_date: "2026-12-14", end_date: "2026-12-13" },
    { ...base, member_ids: ["x"] },
    { ...base, category_id: "x" },
    { ...base, description: "x".repeat(501) },
  ]) {
    assert.equal(postRecurringSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
  assert.equal(postRecurringSchema.safeParse(null).success, false);
  assert.equal(postRecurringSchema.safeParse([]).success, false);
});

test("post: end_date equal to or after the start is fine", () => {
  const base = { familyId: F, bank_account_id: A, amount: 10, next_execution_date: "2026-12-14" };
  assert.ok(postRecurringSchema.safeParse({ ...base, end_date: "2026-12-14" }).success);
  assert.ok(postRecurringSchema.safeParse({ ...base, end_date: "2027-01-01" }).success);
});

test("patch: client payload and partial updates", () => {
  const r = updateRecurringSchema.safeParse({
    recurringId: A, amount: 20, frequency: "every:1:month", next_execution_date: "2026-12-14", description: null,
  });
  assert.ok(r.success);
  assert.equal(r.data.description, null);
  const partial = updateRecurringSchema.safeParse({ recurringId: A, category_id: null });
  assert.ok(partial.success);
  assert.equal(partial.data.amount, undefined);
  assert.equal(partial.data.description, undefined);
});

test("patch/delete: invalid input is rejected", () => {
  for (const bad of [
    { amount: 5 },
    { recurringId: "x" },
    { recurringId: A, amount: 0 },
    { recurringId: A, frequency: "nope" },
    { recurringId: A, next_execution_date: "14/12/2026" },
    { recurringId: A, next_execution_date: "2026-12-14", end_date: "2026-01-01" },
  ]) {
    assert.equal(updateRecurringSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
  assert.ok(deleteRecurringSchema.safeParse({ recurringId: A }).success);
  assert.equal(deleteRecurringSchema.safeParse({}).success, false);
});
