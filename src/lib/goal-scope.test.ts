import assert from "node:assert/strict";
import test from "node:test";
import { goalAccountId, goalBelongsToFamily } from "./goal-scope";

const goal = { bank_account_id: "acc-1" };

test("same family", () => {
  assert.equal(goalBelongsToFamily(goal, "fam-1", "fam-1"), true);
});

test("other family", () => {
  assert.equal(goalBelongsToFamily(goal, "fam-2", "fam-1"), false);
});

test("missing goal", () => {
  assert.equal(goalBelongsToFamily(null, "fam-1", "fam-1"), false);
  assert.equal(goalBelongsToFamily(undefined, "fam-1", "fam-1"), false);
});

test("account without family", () => {
  assert.equal(goalBelongsToFamily(goal, null, "fam-1"), false);
  assert.equal(goalBelongsToFamily(goal, undefined, "fam-1"), false);
  assert.equal(goalBelongsToFamily(goal, "", "fam-1"), false);
});

test("goalAccountId prefers bank_account_id and falls back to account_id", () => {
  assert.equal(goalAccountId({ bank_account_id: "b", account_id: "a" }), "b");
  assert.equal(goalAccountId({ bank_account_id: null, account_id: "a" }), "a");
  assert.equal(goalAccountId({ account_id: "a" }), "a");
  assert.equal(goalAccountId({ bank_account_id: null, account_id: null }), null);
  assert.equal(goalAccountId(null), null);
});
