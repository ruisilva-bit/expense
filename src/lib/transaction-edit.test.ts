import assert from "node:assert/strict";
import test from "node:test";
import { canEditCategory, categoriesForTransaction, categoryNeedsLoan } from "./transaction-edit";

const categories = [
  { id: "c1", name: "Supermercado", type: "expense" },
  { id: "c2", name: "Salário", type: "income" },
  { id: "c3", name: "Casa", type: "expense", affects_loan: true },
  { id: "c4", name: "Transferência", type: "transfer" },
  { id: "c5", name: "Bónus", type: "income" },
];

test("expense gets only expense categories, sorted by name", () => {
  const list = categoriesForTransaction(categories, { type: "expense", category_id: "c1" });
  assert.deepEqual(list.map((c) => c.id), ["c3", "c1"]);
});

test("income gets only income categories", () => {
  const list = categoriesForTransaction(categories, { type: "income", category_id: null });
  assert.deepEqual(list.map((c) => c.id), ["c5", "c2"]);
});

test("current category is kept even with another type", () => {
  const list = categoriesForTransaction(categories, { type: "income", category_id: "c1" });
  assert.deepEqual(list.map((c) => c.id), ["c5", "c2", "c1"]);
});

test("transfers and reservations have no editable category; goal spending does", () => {
  assert.deepEqual(categoriesForTransaction(categories, { type: "transfer" }), []);
  assert.deepEqual(categoriesForTransaction(categories, { type: "expense", goal_move_type: "spend" }).map((c) => c.id), ["c3", "c1"]);
  assert.equal(canEditCategory({ type: "transfer", goal_move_type: "allocate" }), false);
  assert.equal(canEditCategory({ type: "expense", goal_move_type: null }), true);
});

test("loan is needed only for expenses in an affects_loan category", () => {
  assert.equal(categoryNeedsLoan(categories[2], "expense"), true);
  assert.equal(categoryNeedsLoan(categories[2], "income"), false);
  assert.equal(categoryNeedsLoan(categories[0], "expense"), false);
  assert.equal(categoryNeedsLoan(null, "expense"), false);
});
