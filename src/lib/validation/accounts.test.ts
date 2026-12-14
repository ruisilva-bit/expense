import assert from "node:assert/strict";
import test from "node:test";
import { createAccountSchema, deleteAccountSchema, updateAccountSchema } from "./accounts";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

test("create: as the accounts page sends it", () => {
  const r = createAccountSchema.safeParse({ familyId: U1, name: "  Conta  ", balance: 100.5 });
  assert.ok(r.success);
  assert.equal(r.data.name, "Conta");
});

test("create: balance may be zero or negative; missing defaults to 0", () => {
  for (const balance of [0, -250.75]) {
    assert.ok(createAccountSchema.safeParse({ familyId: U1, name: "A", balance }).success, String(balance));
  }
  const r = createAccountSchema.safeParse({ familyId: U1, name: "A" });
  assert.ok(r.success);
  assert.equal(r.data.balance, 0);
});

test("create: rejects bad name, balance and family", () => {
  assert.equal(createAccountSchema.safeParse({ familyId: U1, name: "   " }).success, false);
  assert.equal(createAccountSchema.safeParse({ familyId: U1, name: "x".repeat(121) }).success, false);
  assert.equal(createAccountSchema.safeParse({ familyId: U1 }).success, false);
  assert.equal(createAccountSchema.safeParse({ familyId: "x", name: "A" }).success, false);
  for (const balance of [Number.NaN, "abc", null, 1e12, 1.234]) {
    assert.equal(createAccountSchema.safeParse({ familyId: U1, name: "A", balance }).success, false, String(balance));
  }
});

test("update: each client variant is accepted", () => {
  assert.ok(updateAccountSchema.safeParse({ accountId: U1, name: "N" }).success);
  assert.ok(updateAccountSchema.safeParse({ accountId: U1, name: "N", balance: -3 }).success);
  assert.ok(updateAccountSchema.safeParse({ accountId: U1, balance: 0 }).success);
  const r = updateAccountSchema.safeParse({ accountId: U1, visible_user_ids: [U1, U2, U1], owner_user_ids: [U2] });
  assert.ok(r.success);
  assert.deepEqual(r.data.visible_user_ids, [U1, U2]);
});

test("update: rejects empty patch, bad ids and bad values", () => {
  assert.equal(updateAccountSchema.safeParse({ accountId: U1 }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: "" , name: "N" }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, name: "" }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, balance: Number.NaN }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, visible_user_ids: ["nope"] }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, owner_user_ids: "x" }).success, false);
});

test("delete: requires a uuid", () => {
  assert.ok(deleteAccountSchema.safeParse({ accountId: U1 }).success);
  assert.equal(deleteAccountSchema.safeParse({ accountId: "x" }).success, false);
  assert.equal(deleteAccountSchema.safeParse({}).success, false);
});
