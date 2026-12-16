import assert from "node:assert/strict";
import test from "node:test";
import { createCategorySchema, deleteCategorySchema, updateCategorySchema } from "./categories";

const U1 = "11111111-1111-4111-8111-111111111111";

test("create: as the categories page sends it", () => {
  const r = createCategorySchema.safeParse({
    familyId: U1,
    name: " Food ",
    type: "expense",
    affects_loan: false,
    color: "#0EA5E9",
  });
  assert.ok(r.success);
  assert.equal(r.data.name, "Food");
  assert.equal(r.data.color, "#0ea5e9");
});

test("create: defaults and null/empty colour", () => {
  const r = createCategorySchema.safeParse({ familyId: U1, name: "A" });
  assert.ok(r.success);
  assert.equal(r.data.type, "expense");
  assert.equal(r.data.affects_loan, false);
  assert.equal(r.data.color, undefined);
  for (const color of [null, ""]) {
    const c = createCategorySchema.safeParse({ familyId: U1, name: "A", color });
    assert.ok(c.success);
    assert.equal(c.data.color, null);
  }
});

test("create: rejects bad name, colour, type, uuid", () => {
  assert.equal(createCategorySchema.safeParse({ familyId: U1, name: "" }).success, false);
  assert.equal(createCategorySchema.safeParse({ familyId: U1, name: "x".repeat(61) }).success, false);
  for (const color of ["red", "#fff", "#12345g", "0ea5e9", 5]) {
    assert.equal(createCategorySchema.safeParse({ familyId: U1, name: "A", color }).success, false, String(color));
  }
  assert.equal(createCategorySchema.safeParse({ familyId: U1, name: "A", type: "bogus" }).success, false);
  assert.equal(createCategorySchema.safeParse({ familyId: "x", name: "A" }).success, false);
});

test("update: colour-only, full and empty patches", () => {
  assert.ok(updateCategorySchema.safeParse({ categoryId: U1, color: "#000000" }).success);
  assert.ok(
    updateCategorySchema.safeParse({ categoryId: U1, name: "N", type: "income", affects_loan: true, color: "#aabbcc" })
      .success
  );
  assert.equal(updateCategorySchema.safeParse({ categoryId: U1 }).success, false);
  assert.equal(updateCategorySchema.safeParse({ categoryId: U1, name: "  " }).success, false);
  assert.equal(updateCategorySchema.safeParse({ categoryId: "x", name: "N" }).success, false);
  assert.equal(updateCategorySchema.safeParse({ categoryId: U1, affects_loan: "yes" }).success, false);
});

test("delete: requires a uuid", () => {
  assert.ok(deleteCategorySchema.safeParse({ categoryId: U1 }).success);
  assert.equal(deleteCategorySchema.safeParse({ categoryId: "" }).success, false);
});
