import assert from "node:assert/strict";
import test from "node:test";
import { createLoanPaymentSchema, deleteLoanPaymentSchema } from "./loan-payments";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

test("create: minimal and full payloads", () => {
  const min = createLoanPaymentSchema.safeParse({ loanId: U1, amount: 50 });
  assert.ok(min.success);
  assert.equal(min.data.paidAt, undefined);
  assert.equal(min.data.bank_account_id, undefined);

  const full = createLoanPaymentSchema.safeParse({
    loanId: U1, amount: 50.25, paidAt: "2026-12-14T09:00:00Z", bank_account_id: U2, category_id: "", description: "Prestação",
  });
  assert.ok(full.success);
  assert.equal(full.data.paidAt, "2026-12-14");
  assert.equal(full.data.category_id, null);
});

test("create: amount larger than remaining is NOT checked here (T305)", () => {
  assert.ok(createLoanPaymentSchema.safeParse({ loanId: U1, amount: 999999 }).success);
});

test("create: invalid input is rejected", () => {
  for (const bad of [
    { loanId: U1, amount: 0 },
    { loanId: U1, amount: -5 },
    { loanId: U1, amount: "5" },
    { loanId: U1, amount: 1.234 },
    { loanId: U1, amount: 5, paidAt: "2026-02-30" },
    { loanId: U1, amount: 5, bank_account_id: "x" },
    { loanId: U1, amount: 5, category_id: "x" },
    { loanId: U1, amount: 5, description: "x".repeat(501) },
    { amount: 5 },
    { loanId: "x", amount: 5 },
  ]) {
    assert.equal(createLoanPaymentSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("delete", () => {
  assert.ok(deleteLoanPaymentSchema.safeParse({ paymentId: U1 }).success);
  assert.equal(deleteLoanPaymentSchema.safeParse({ paymentId: "x" }).success, false);
  assert.equal(deleteLoanPaymentSchema.safeParse({}).success, false);
});
