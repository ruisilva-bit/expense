import assert from "node:assert/strict";
import test from "node:test";
import {
  createTransactionSchema,
  deleteTransactionSchema,
  updateTransactionSchema,
} from "./transactions";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";

const base = { familyId: U1, bank_account_id: U2, amount: 12.5, type: "expense", date: "2026-03-01" };

test("create: normal expense as the wizard sends it", () => {
  const r = createTransactionSchema.safeParse({
    ...base,
    to_bank_account_id: undefined,
    assigned_to: U3,
    member_ids: [U3, U3],
    category_id: "",
    loan_id: null,
    description: undefined,
  });
  assert.ok(r.success);
  assert.deepEqual(r.data.member_ids, [U3]);
  assert.equal(r.data.category_id, null);
  assert.equal(r.data.description, undefined);
});

test("create: type defaults to expense, date optional", () => {
  const r = createTransactionSchema.safeParse({ familyId: U1, bank_account_id: U2, amount: 1 });
  assert.ok(r.success);
  assert.equal(r.data.type, "expense");
  assert.equal(r.data.date, undefined);
});

test("create: rejects bad amounts", () => {
  for (const amount of [0, -5, Number.NaN, null, "abc", "12", 1e12, 1.234]) {
    assert.equal(createTransactionSchema.safeParse({ ...base, amount }).success, false, String(amount));
  }
});

test("create: rejects bad dates and uuids", () => {
  assert.equal(createTransactionSchema.safeParse({ ...base, date: "2026-02-30" }).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...base, date: "" }).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...base, familyId: "x" }).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...base, bank_account_id: "" }).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...base, member_ids: ["nope"] }).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...base, type: "bogus" }).success, false);
});

test("create: timestamp date is truncated to the day", () => {
  const r = createTransactionSchema.safeParse({ ...base, date: "2026-03-01T10:00:00Z" });
  assert.ok(r.success);
  assert.equal(r.data.date, "2026-03-01");
});

test("create: description strips reserved tags before length check", () => {
  const r = createTransactionSchema.safeParse({ ...base, description: "lunch [goal:abc] [members:x]" });
  assert.ok(r.success);
  assert.equal(r.data.description, "lunch");
  const onlyTag = createTransactionSchema.safeParse({ ...base, description: "[goal-move:a]" });
  assert.ok(onlyTag.success);
  assert.equal(onlyTag.data.description, null);
  const longButTags = createTransactionSchema.safeParse({ ...base, description: `${"a".repeat(500)}[goal:${"x".repeat(100)}]` });
  assert.ok(longButTags.success);
  assert.equal(createTransactionSchema.safeParse({ ...base, description: "a".repeat(501) }).success, false);
});

test("create: transfer needs distinct destination", () => {
  const t = { ...base, type: "transfer", category_id: null, assigned_to: null, member_ids: [] };
  assert.equal(createTransactionSchema.safeParse(t).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...t, to_bank_account_id: U2 }).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...t, to_bank_account_id: U3 }).success, true);
  assert.equal(createTransactionSchema.safeParse({ ...t, to_bank_account_id: "" }).success, false);
});

test("create: legacy transfer_in normalises to transfer", () => {
  const r = createTransactionSchema.safeParse({ ...base, type: "transfer_in", to_bank_account_id: U3 });
  assert.ok(r.success);
  assert.equal(r.data.type, "transfer");
});

test("update: edit payload as the transactions page sends it", () => {
  const r = updateTransactionSchema.safeParse({
    transactionId: U1,
    amount: 20,
    description: null,
    date: "2026-03-02",
    bank_account_id: U2,
    assigned_to: null,
    member_ids: [],
  });
  assert.ok(r.success);
  assert.equal(r.data.description, null);
  assert.equal(r.data.assigned_to, null);
  assert.equal(r.data.type, undefined);
});

test("update: undefined fields stay undefined; at least one field required", () => {
  assert.equal(updateTransactionSchema.safeParse({ transactionId: U1 }).success, false);
  const r = updateTransactionSchema.safeParse({ transactionId: U1, description: "x" });
  assert.ok(r.success);
  assert.equal(r.data.amount, undefined);
  assert.equal(r.data.category_id, undefined);
});

test("update: rejects invalid values", () => {
  assert.equal(updateTransactionSchema.safeParse({ transactionId: "bad", amount: 1 }).success, false);
  assert.equal(updateTransactionSchema.safeParse({ transactionId: U1, amount: 0 }).success, false);
  assert.equal(updateTransactionSchema.safeParse({ transactionId: U1, amount: -1 }).success, false);
  assert.equal(updateTransactionSchema.safeParse({ transactionId: U1, date: "2026-13-01" }).success, false);
  assert.equal(updateTransactionSchema.safeParse({ transactionId: U1, bank_account_id: "" }).success, false);
  assert.equal(
    updateTransactionSchema.safeParse({ transactionId: U1, bank_account_id: U2, to_bank_account_id: U2 }).success,
    false
  );
});

test("delete: transactionId must be a uuid", () => {
  assert.equal(deleteTransactionSchema.safeParse({ transactionId: U1 }).success, true);
  assert.equal(deleteTransactionSchema.safeParse({ transactionId: "x" }).success, false);
  assert.equal(deleteTransactionSchema.safeParse({}).success, false);
});

test("paid_from_savings (SQL 31): optional boolean, only true on expenses", () => {
  const ok = createTransactionSchema.safeParse({ ...base, paid_from_savings: true });
  assert.ok(ok.success);
  assert.equal(ok.data.paid_from_savings, true);
  assert.equal(createTransactionSchema.safeParse({ ...base }).data?.paid_from_savings, undefined);
  assert.equal(createTransactionSchema.safeParse({ ...base, paid_from_savings: "sim" }).success, false);
  assert.equal(createTransactionSchema.safeParse({ ...base, type: "income", paid_from_savings: true }).success, false);
  assert.ok(createTransactionSchema.safeParse({ ...base, type: "income", paid_from_savings: false }).success);
  // update: the flag alone is a valid patch; true with a non-expense type is refused
  assert.ok(updateTransactionSchema.safeParse({ transactionId: U1, paid_from_savings: false }).success);
  assert.equal(updateTransactionSchema.safeParse({ transactionId: U1, type: "transfer", paid_from_savings: true }).success, false);
  assert.ok(updateTransactionSchema.safeParse({ transactionId: U1, type: "expense", paid_from_savings: true }).success);
});
