import assert from "node:assert/strict";
import test from "node:test";
import { createFamilySchema, deleteFamilySchema, updateFamilySchema } from "./families";

const F = "11111111-1111-4111-8111-111111111111";

test("families: create trims the name", () => {
  const r = createFamilySchema.safeParse({ name: "  Silva  " });
  assert.ok(r.success);
  assert.equal(r.data.name, "Silva");
});

test("families: invalid input is rejected", () => {
  for (const bad of [{}, { name: "" }, { name: "   " }, { name: 3 }, { name: "x".repeat(81) }]) {
    assert.equal(createFamilySchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
  assert.ok(createFamilySchema.safeParse({ name: "x".repeat(80) }).success);
});

test("families: update and delete need a UUID", () => {
  assert.ok(updateFamilySchema.safeParse({ familyId: F, name: "Novo" }).success);
  assert.equal(updateFamilySchema.safeParse({ familyId: "x", name: "Novo" }).success, false);
  assert.equal(updateFamilySchema.safeParse({ familyId: F, name: "" }).success, false);
  assert.ok(deleteFamilySchema.safeParse({ familyId: F }).success);
  assert.equal(deleteFamilySchema.safeParse({}).success, false);
});
