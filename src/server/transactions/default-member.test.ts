import assert from "node:assert/strict";
import test from "node:test";
import { needsDefaultMember, resolveDefaultMember } from "./default-member";

const members = [
  { id: "agent", role: "owner" as const, kind: "system" as const, created_at: "2026-01-01T00:00:00Z" },
  { id: "jes", role: "member" as const, kind: "human" as const, created_at: "2026-01-02T00:00:00Z" },
  { id: "rui", role: "owner" as const, kind: "human" as const, created_at: "2026-01-03T00:00:00Z" },
  { id: "ana", role: "owner" as const, kind: null, created_at: "2026-01-04T00:00:00Z" },
];

test("conta pessoal: o dono da conta", () => {
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: "jes", requester: members[2], members }), "jes");
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: "jes", requester: members[0], members }), "jes");
});

test("conta partilhada: o membro humano que faz o pedido", () => {
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: null, requester: members[1], members }), "jes");
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: null, requester: { id: "ana", kind: null }, members }), "ana");
});

test("conta partilhada pelo Agent: o primeiro proprietário humano por data de criação", () => {
  const shuffled = [members[3], members[2], members[1], members[0]];
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: null, requester: members[0], members: shuffled }), "rui");
});

test("sem proprietário humano: o primeiro humano; sem humanos: null", () => {
  const noOwner = members.map((m) => ({ ...m, role: m.kind === "system" ? ("owner" as const) : ("member" as const) }));
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: null, requester: noOwner[0], members: noOwner }), "jes");
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: null, requester: members[0], members: [members[0]] }), null);
});

test("dono da conta que é do sistema não é usado", () => {
  assert.equal(resolveDefaultMember({ accountOwnerMemberId: "agent", requester: members[1], members }), "jes");
});

test("needsDefaultMember: só receitas/despesas sem membros indicados", () => {
  assert.equal(needsDefaultMember({ type: "expense" }), true);
  assert.equal(needsDefaultMember({ type: "income", member_ids: [] }), true);
  assert.equal(needsDefaultMember({ type: "expense", assigned_to: "x" }), false);
  assert.equal(needsDefaultMember({ type: "expense", member_ids: ["x"] }), false);
  assert.equal(needsDefaultMember({ type: "transfer" }), false);
});
