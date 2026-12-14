import assert from "node:assert/strict";
import test from "node:test";
import { createLoanSchema, deleteLoanSchema, updateLoanSchema } from "./loans";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

test("create: as the loans page sends it", () => {
  const r = createLoanSchema.safeParse({ familyId: U1, name: " Carro ", total_amount: 5000, bank_account_id: U2 });
  assert.ok(r.success);
  assert.equal(r.data.name, "Carro");
  assert.equal(r.data.accountId, U2);
  assert.equal(r.data.monthly_payment, undefined);
});

test("create: account_id alias and optional fields", () => {
  const r = createLoanSchema.safeParse({
    familyId: U1, name: "A", total_amount: 100, monthly_payment: 0, remaining_amount: 40, account_id: U2,
  });
  assert.ok(r.success);
  assert.equal(r.data.accountId, U2);
});

test("create: invalid input is rejected", () => {
  const base = { familyId: U1, name: "A", total_amount: 100, bank_account_id: U2 };
  for (const bad of [
    { ...base, name: "" },
    { ...base, total_amount: 0 },
    { ...base, total_amount: -1 },
    { ...base, total_amount: Number.NaN },
    { ...base, total_amount: "100" },
    { ...base, monthly_payment: -1 },
    { ...base, remaining_amount: 101 },
    { ...base, bank_account_id: "x" },
    { familyId: U1, name: "A", total_amount: 100 },
  ]) {
    assert.equal(createLoanSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("update: as the loans page sends it (remaining may be zero)", () => {
  const r = updateLoanSchema.safeParse({ loanId: U1, name: "N", total_amount: 100, remaining_amount: 0 });
  assert.ok(r.success);
  assert.equal(r.data.accountId, undefined);
});

test("update: rejects empty patch, remaining above total, bad values", () => {
  for (const bad of [
    { loanId: U1 },
    { loanId: U1, total_amount: 100, remaining_amount: 150 },
    { loanId: U1, remaining_amount: -1 },
    { loanId: U1, total_amount: 0 },
    { loanId: "x", name: "A" },
    { loanId: U1, name: " " },
  ]) {
    assert.equal(updateLoanSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
  assert.ok(updateLoanSchema.safeParse({ loanId: U1, bank_account_id: U2 }).success);
});

test("delete", () => {
  assert.ok(deleteLoanSchema.safeParse({ loanId: U1 }).success);
  assert.equal(deleteLoanSchema.safeParse({ loanId: "" }).success, false);
});
