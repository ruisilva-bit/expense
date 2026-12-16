import assert from "node:assert/strict";
import test from "node:test";
import {
  canDeleteAccount,
  canEditAccountBalance,
  canRenameAccount,
  type AccountPolicyInput,
} from "./authz-policy";

const base: AccountPolicyInput = {
  familyRole: "member",
  accountOwnerIds: ["owner-1"],
  accountVisibleIds: ["owner-1", "viewer-1"],
  userId: "owner-1",
  kind: "human",
};

const cases: Array<{ name: string; input: AccountPolicyInput; del: boolean; balance: boolean; rename: boolean }> = [
  { name: "account owner", input: base, del: true, balance: true, rename: true },
  {
    name: "account owner with family role member",
    input: { ...base, familyRole: "member" },
    del: true,
    balance: true,
    rename: true,
  },
  {
    name: "member with visibility",
    input: { ...base, userId: "viewer-1" },
    del: false,
    balance: false,
    rename: true,
  },
  {
    name: "member without visibility",
    input: { ...base, userId: "stranger" },
    del: false,
    balance: false,
    rename: false,
  },
  {
    name: "family owner, not account owner, no visibility",
    input: { ...base, familyRole: "owner", userId: "stranger" },
    del: false,
    balance: false,
    rename: false,
  },
  {
    name: "system user listed as owner",
    input: { ...base, kind: "system" },
    del: false,
    balance: false,
    rename: true,
  },
  {
    name: "system user not owner",
    input: { ...base, kind: "system", userId: "viewer-1" },
    del: false,
    balance: false,
    rename: true,
  },
  {
    name: "no visibility rows, user is fallback owner",
    input: { ...base, accountVisibleIds: [], accountOwnerIds: ["fam-owner"], userId: "fam-owner", familyRole: "owner" },
    del: true,
    balance: true,
    rename: true,
  },
  {
    name: "no visibility rows, plain member",
    input: { ...base, accountVisibleIds: [], accountOwnerIds: ["fam-owner"], userId: "viewer-1" },
    del: false,
    balance: false,
    rename: true,
  },
  {
    name: "null kind behaves as human",
    input: { ...base, kind: null },
    del: true,
    balance: true,
    rename: true,
  },
  {
    name: "empty userId",
    input: { ...base, userId: "", accountOwnerIds: [""], accountVisibleIds: [] },
    del: false,
    balance: false,
    rename: false,
  },
];

for (const c of cases) {
  test(`authz-policy: ${c.name}`, () => {
    assert.equal(canDeleteAccount(c.input), c.del, "canDeleteAccount");
    assert.equal(canEditAccountBalance(c.input), c.balance, "canEditAccountBalance");
    assert.equal(canRenameAccount(c.input), c.rename, "canRenameAccount");
  });
}
