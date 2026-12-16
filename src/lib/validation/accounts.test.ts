import assert from "node:assert/strict";
import test from "node:test";
import {
  BALANCE_NOT_MANAGED_MESSAGE,
  createAccountSchema,
  deleteAccountSchema,
  hasBalanceField,
  updateAccountSchema,
} from "./accounts";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

test("create: as the accounts page sends it", () => {
  const r = createAccountSchema.safeParse({ familyId: U1, name: "  Conta  " });
  assert.ok(r.success);
  assert.equal(r.data.name, "Conta");
});

test("create: balance is refused (not managed by the app), whatever its value", () => {
  for (const balance of [0, -250.75, 100, null, "abc"]) {
    const r = createAccountSchema.safeParse({ familyId: U1, name: "A", balance });
    assert.equal(r.success, false, String(balance));
    assert.deepEqual(
      r.error?.issues.map((i) => [i.path.join("."), i.message]),
      [["balance", BALANCE_NOT_MANAGED_MESSAGE]]
    );
  }
  const r = createAccountSchema.safeParse({ familyId: U1, name: "A" });
  assert.ok(r.success);
  assert.equal("balance" in r.data, false);
});

test("create: rejects bad name, balance and family", () => {
  assert.equal(createAccountSchema.safeParse({ familyId: U1, name: "   " }).success, false);
  assert.equal(createAccountSchema.safeParse({ familyId: U1, name: "x".repeat(121) }).success, false);
  assert.equal(createAccountSchema.safeParse({ familyId: U1 }).success, false);
  assert.equal(createAccountSchema.safeParse({ familyId: "x", name: "A" }).success, false);
});

test("update: each client variant is accepted", () => {
  assert.ok(updateAccountSchema.safeParse({ accountId: U1, name: "N" }).success);
  const r = updateAccountSchema.safeParse({ accountId: U1, visible_user_ids: [U1, U2, U1], owner_user_ids: [U2] });
  assert.ok(r.success);
  assert.deepEqual(r.data.visible_user_ids, [U1, U2]);
});

test("update: rejects empty patch, bad ids and bad values", () => {
  assert.equal(updateAccountSchema.safeParse({ accountId: U1 }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: "" , name: "N" }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, name: "" }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, name: "N", balance: -3 }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, balance: 0 }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, visible_user_ids: ["nope"] }).success, false);
  assert.equal(updateAccountSchema.safeParse({ accountId: U1, owner_user_ids: "x" }).success, false);
});

test("delete: requires a uuid", () => {
  assert.ok(deleteAccountSchema.safeParse({ accountId: U1 }).success);
  assert.equal(deleteAccountSchema.safeParse({ accountId: "x" }).success, false);
  assert.equal(deleteAccountSchema.safeParse({}).success, false);
});

test("hasBalanceField: only a present balance key counts", () => {
  assert.equal(hasBalanceField({ balance: undefined }), true);
  assert.equal(hasBalanceField({ balance: 0 }), true);
  assert.equal(hasBalanceField({ name: "A" }), false);
  assert.equal(hasBalanceField(null), false);
  assert.equal(hasBalanceField([1]), false);
  assert.equal(hasBalanceField("balance"), false);
});
