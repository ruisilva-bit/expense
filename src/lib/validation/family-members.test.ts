import assert from "node:assert/strict";
import test from "node:test";
import { createMemberSchema, deleteMemberSchema, updateMemberSchema } from "./family-members";

const F = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";

test("create: human member as sent by the families page", () => {
  const r = createMemberSchema.safeParse({ familyId: F, name: " Ana ", email: "", role: "member", kind: "human" });
  assert.ok(r.success);
  assert.equal(r.data.name, "Ana");
  assert.equal(r.data.email, "");
  assert.equal(r.data.password, "");
});

test("create: email is trimmed and lowercased; defaults apply", () => {
  const r = createMemberSchema.safeParse({ familyId: F, name: "Ana", email: "  Ana@Example.COM " });
  assert.ok(r.success);
  assert.equal(r.data.email, "ana@example.com");
  assert.equal(r.data.role, "member");
  assert.equal(r.data.kind, "human");
});

test("create: system user needs a password of 8..72 chars; humans may send anything short", () => {
  const sys = { familyId: F, name: "API", email: "api@example.com", kind: "system" };
  assert.ok(createMemberSchema.safeParse({ ...sys, password: "12345678" }).success);
  assert.equal(createMemberSchema.safeParse({ ...sys, password: "1234567" }).success, false);
  assert.equal(createMemberSchema.safeParse({ ...sys, password: "x".repeat(73) }).success, false);
  assert.ok(createMemberSchema.safeParse({ familyId: F, name: "Ana", password: "abc" }).success);
});

test("create: password never appears in error output", () => {
  const r = createMemberSchema.safeParse({ familyId: F, name: "API", kind: "system", password: "secret1" });
  assert.equal(r.success, false);
  assert.equal(JSON.stringify(r.error?.issues).includes("secret1"), false);
});

test("create: invalid input is rejected", () => {
  for (const bad of [
    { name: "Ana" },
    { familyId: "x", name: "Ana" },
    { familyId: F, name: "" },
    { familyId: F, name: "Ana", email: "not-an-email" },
    { familyId: F, name: "Ana", email: "a@b" },
    { familyId: F, name: "Ana", role: "admin" },
    { familyId: F, name: "Ana", kind: "robot" },
    { familyId: F, name: "x".repeat(121) },
  ]) {
    assert.equal(createMemberSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("update: payload as sent by the families page", () => {
  const r = updateMemberSchema.safeParse({ memberId: M, name: "Ana", email: null, role: "owner", password: null });
  assert.ok(r.success);
  assert.equal(r.data.email, null);
  assert.equal(r.data.password, "");
  const unlink = updateMemberSchema.safeParse({ memberId: M, email: "" });
  assert.ok(unlink.success);
  assert.equal(unlink.data.email, "");
  const none = updateMemberSchema.safeParse({ memberId: M });
  assert.ok(none.success);
  assert.equal(none.data.email, undefined);
});

test("update: empty name is ignored, bad values rejected", () => {
  const r = updateMemberSchema.safeParse({ memberId: M, name: "  ", role: "member" });
  assert.ok(r.success);
  assert.equal(r.data.name, undefined);
  for (const bad of [
    { name: "Ana" },
    { memberId: "x" },
    { memberId: M, email: "nope" },
    { memberId: M, role: "system" },
    { memberId: M, password: "short" },
    { memberId: M, password: "x".repeat(73) },
  ]) {
    assert.equal(updateMemberSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
  assert.ok(updateMemberSchema.safeParse({ memberId: M, password: "12345678" }).success);
});

test("delete: needs a UUID", () => {
  assert.ok(deleteMemberSchema.safeParse({ memberId: M }).success);
  assert.equal(deleteMemberSchema.safeParse({ memberId: "x" }).success, false);
});
