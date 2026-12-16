import assert from "node:assert/strict";
import test from "node:test";
import { resolveMemberKind, resolveStoredMemberKind } from "./member-kind-resolve";

test("app_metadata system is respected", () => {
  assert.equal(resolveMemberKind({ homefund_member_kind: "system" }), "system");
});

test("empty or missing app_metadata resolves to human", () => {
  assert.equal(resolveMemberKind({}), "human");
  assert.equal(resolveMemberKind(null), "human");
  assert.equal(resolveMemberKind(undefined), "human");
});

test("unexpected values resolve to human", () => {
  assert.equal(resolveMemberKind({ homefund_member_kind: "owner" }), "human");
  assert.equal(resolveMemberKind({ homefund_member_kind: 1 }), "human");
  assert.equal(resolveMemberKind("system"), "human");
});

test("resolveStoredMemberKind reads stored kind and treats null as human", () => {
  assert.deepEqual(resolveStoredMemberKind("system"), { kind: "system", missing: false });
  assert.deepEqual(resolveStoredMemberKind("human"), { kind: "human", missing: false });
  assert.deepEqual(resolveStoredMemberKind(null), { kind: "human", missing: true });
  assert.deepEqual(resolveStoredMemberKind(undefined), { kind: "human", missing: true });
  assert.deepEqual(resolveStoredMemberKind("owner"), { kind: "human", missing: true });
});
