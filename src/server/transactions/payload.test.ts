import assert from "node:assert/strict";
import test from "node:test";
import { stripMemberTag, withMemberIdsTag } from "../../lib/member-tags";
import type { CreateTransactionInput } from "../../lib/validation/transactions";
import { mapCreateTransactionRpcError, type RpcCaller } from "../finance/rpc-errors";
import {
  buildCreateTransactionPayload,
  callCreateTransactionRpc,
  formatLoanTag,
  formatTransferTag,
  parseCreateTransactionResult,
  type CreateTransactionRpcPayload,
} from "./payload";

const FAMILY = "11111111-1111-4111-8111-111111111111";
const SRC = "22222222-2222-4222-8222-222222222222";
const DST = "33333333-3333-4333-8333-333333333333";
const M1 = "44444444-4444-4444-8444-444444444444";
const M2 = "55555555-5555-4555-8555-555555555555";
const LOAN = "66666666-6666-4666-8666-666666666666";
const CAT = "77777777-7777-4777-8777-777777777777";
const TRANSFER = "88888888-8888-4888-8888-888888888888";

const input = (over: Partial<CreateTransactionInput> = {}): CreateTransactionInput =>
  ({ familyId: FAMILY, bank_account_id: SRC, amount: 10, type: "expense", ...over }) as CreateTransactionInput;

// --- Old POST helpers (pre-T302), copied to pin the final descriptions. -------------------
const oldStripLoanTag = (d: string | null) => {
  if (!d) return null;
  return d.replace(/\s*\[loan:[0-9a-fA-F-]{36}\]\s*/g, " ").trim() || null;
};
const oldStripTransferTag = (d: string | null) => {
  if (!d) return null;
  return d.replace(/\s*\[transfer:[0-9a-fA-F-]{36}(?::(?:source|dest))?\]\s*/g, " ").trim() || null;
};
const oldWithLoanTag = (d: string | null, loanId: string | null) => {
  const base = oldStripLoanTag(d);
  if (!loanId) return base;
  return base ? `${base} [loan:${loanId}]` : `[loan:${loanId}]`;
};
const oldWithTransferTag = (d: string | null, id: string, side: "source" | "dest") => {
  const base = oldStripTransferTag(d);
  const tag = `[transfer:${id}:${side}]`;
  return base ? `${base} ${tag}` : tag;
};

// --- Model of what SQL 17 does with the payload (concat_ws(' ', base, tag)). --------------
const concatWs = (...parts: (string | null)[]) => parts.filter((p): p is string => p !== null).join(" ");
const sqlNormalDescription = (p: CreateTransactionRpcPayload, affectsLoan: boolean) =>
  affectsLoan && p.type === "expense" && p.loan_id ? concatWs(p.tagged_description, p.loan_tag) : p.tagged_description;
const sqlTransferDescription = (p: CreateTransactionRpcPayload, side: "source" | "dest", otherName: string) =>
  concatWs(
    p.tagged_description ?? (side === "source" ? `Transfer to ${otherName}` : `Transfer from ${otherName}`).trim(),
    side === "source" ? p.transfer_source_tag : p.transfer_dest_tag,
  );

const build = (over: Partial<CreateTransactionInput> = {}, transferId: string | null = null) => {
  const result = buildCreateTransactionPayload(input(over), { date: "2026-12-14", transferId });
  assert.ok(result.ok);
  return result.payload;
};

test("tag formatters match the tags the API has always written", () => {
  assert.equal(formatLoanTag(LOAN), `[loan:${LOAN}]`);
  assert.equal(formatTransferTag(TRANSFER, "source"), `[transfer:${TRANSFER}:source]`);
  assert.equal(formatTransferTag(TRANSFER), `[transfer:${TRANSFER}]`);
});

test("normal expense: assignee falls back to the first member and members tag is built", () => {
  const p = build({ member_ids: [M1, M2], description: "Jantar" });
  assert.equal(p.kind, "normal");
  assert.equal(p.assigned_to, M1);
  assert.deepEqual(p.member_ids, [M1, M2]);
  assert.equal(p.tagged_description, `Jantar [members:${M1},${M2}]`);
  assert.equal(p.loan_tag, null);
  assert.equal(p.transfer_id, null);
  assert.equal(p.to_bank_account_id, null);
  assert.equal(p.date, "2026-12-14");
});

test("explicit assigned_to wins and is the only member tagged when member_ids is empty", () => {
  const p = build({ assigned_to: M2, description: null });
  assert.equal(p.assigned_to, M2);
  assert.equal(p.tagged_description, `[members:${M2}]`);
});

test("expense without any member is rejected with the old message", () => {
  const r = buildCreateTransactionPayload(input(), { date: "2026-12-14" });
  assert.deepEqual(r, { ok: false, status: 400, error: "A despesa exige pelo menos um membro atribuído." });
});

test("income without member is allowed and has no members tag", () => {
  const p = build({ type: "income", description: "Salário" });
  assert.equal(p.assigned_to, null);
  assert.equal(p.tagged_description, "Salário");
  assert.equal(p.loan_tag, null);
});

test("loan expense: final description equals the old withLoanTag output", () => {
  for (const description of ["Prestação", null]) {
    const p = build({ assigned_to: M1, loan_id: LOAN, category_id: CAT, description });
    assert.equal(p.loan_tag, `[loan:${LOAN}]`);
    const expectedTagged = withMemberIdsTag(description, [M1]);
    assert.equal(sqlNormalDescription(p, true), oldWithLoanTag(expectedTagged, LOAN));
    assert.equal(sqlNormalDescription(p, false), oldWithLoanTag(expectedTagged, null));
  }
});

test("loan tag is only offered for expenses", () => {
  const p = build({ type: "income", loan_id: LOAN });
  assert.equal(p.loan_tag, null);
  assert.equal(p.loan_id, LOAN);
});

test("amount is absolute and rounded to cents", () => {
  assert.equal(build({ assigned_to: M1, amount: 0.1 + 0.2 }).amount, 0.3);
});

test("transfer: ids, tags and final descriptions equal the old route", () => {
  const p = build({ type: "transfer", to_bank_account_id: DST, assigned_to: M1, description: "Poupança" }, TRANSFER);
  assert.equal(p.kind, "transfer");
  assert.equal(p.to_bank_account_id, DST);
  assert.equal(p.transfer_id, TRANSFER);
  assert.equal(p.description, "Poupança", "transfers row keeps the plain description");
  const tagged = withMemberIdsTag("Poupança", [M1]);
  assert.equal(sqlTransferDescription(p, "source", "Conta B"), oldWithTransferTag(tagged, TRANSFER, "source"));
  assert.equal(sqlTransferDescription(p, "dest", "Conta A"), oldWithTransferTag(tagged, TRANSFER, "dest"));
  assert.equal(stripMemberTag(p.tagged_description), "Poupança");
});

test("transfer without description or members falls back to 'Transfer to/from <name>'", () => {
  const p = build({ type: "transfer", to_bank_account_id: DST }, TRANSFER);
  assert.equal(p.tagged_description, null);
  assert.equal(p.assigned_to, null);
  assert.equal(
    sqlTransferDescription(p, "source", "Conta B"),
    oldWithTransferTag(`Transfer to Conta B`, TRANSFER, "source"),
  );
  assert.equal(
    sqlTransferDescription(p, "dest", "Conta A"),
    oldWithTransferTag(`Transfer from Conta A`, TRANSFER, "dest"),
  );
});

test("transfer guards: destination required and different", () => {
  assert.deepEqual(buildCreateTransactionPayload(input({ type: "transfer" }), { date: "2026-12-14", transferId: TRANSFER }), {
    ok: false,
    status: 400,
    error: "A conta de destino é obrigatória numa transferência.",
  });
  assert.deepEqual(
    buildCreateTransactionPayload(input({ type: "transfer", to_bank_account_id: SRC }), {
      date: "2026-12-14",
      transferId: TRANSFER,
    }),
    { ok: false, status: 400, error: "As contas da transferência têm de ser diferentes." },
  );
  assert.throws(() => buildCreateTransactionPayload(input({ type: "transfer", to_bank_account_id: DST }), { date: "2026-12-14" }));
});

// --- Error mapping -----------------------------------------------------------------------

test("HF codes map to the old statuses and messages", () => {
  const cases: [string, string, number, string][] = [
    ["HF403", "not_family_member", 403, "Acesso negado."],
    ["HF404", "source_account_not_found", 404, "Conta de origem não encontrada."],
    ["HF400", "source_account_wrong_family", 400, "A conta de origem não pertence à família selecionada."],
    ["HF404", "destination_account_not_found", 404, "Conta de destino não encontrada."],
    ["HF400", "destination_account_wrong_family", 400, "A conta de destino não pertence à família selecionada."],
    ["HF400", "assigned_member_not_in_family", 400, "O membro atribuído não pertence a esta família."],
    ["HF400", "assigned_member_is_system", 400, "Os utilizadores de sistema da API não podem ser atribuídos a despesas ou receitas."],
    ["HF404", "category_not_found", 404, "Categoria não encontrada."],
    ["HF400", "category_wrong_family", 400, "A categoria não pertence à família selecionada."],
    ["HF400", "loan_required", 400, "Esta categoria afeta o saldo de um empréstimo. Selecione o empréstimo a aplicar."],
    ["HF404", "loan_not_found", 404, "Empréstimo não encontrado."],
    ["HF400", "loan_wrong_family", 400, "O empréstimo não pertence à família selecionada."],
  ];
  for (const [code, message, status, publicMessage] of cases) {
    assert.deepEqual(mapCreateTransactionRpcError({ code, message }, "x"), { kind: "known", status, message: publicMessage });
  }
});

test("unknown key keeps the class status with a generic message", () => {
  const mapped = mapCreateTransactionRpcError({ code: "HF404", message: "something_new" }, "x");
  assert.equal(mapped.kind, "known");
  assert.equal(mapped.status, 404);
});

test("missing function maps to 503; other errors are unexpected with the fallback", () => {
  assert.equal(mapCreateTransactionRpcError({ code: "PGRST202", message: "Could not find" }, "x").status, 503);
  assert.deepEqual(mapCreateTransactionRpcError({ code: "23505", message: "dup" }, "Não foi possível criar a transação."), {
    kind: "unexpected",
    status: 400,
    message: "Não foi possível criar a transação.",
  });
});

// --- RPC call with a simulated rpc -------------------------------------------------------

const row = (id: string, bank: string) => ({
  id,
  family_id: FAMILY,
  bank_account_id: bank,
  assigned_to: M1,
  amount: 10,
  type: "transfer",
  category_id: null,
  description: "x",
  date: "2026-12-14",
  created_at: "2026-12-14T10:00:00+00:00",
});

test("callCreateTransactionRpc passes the args and returns the normal shape", async () => {
  let seen: unknown;
  const rpc: RpcCaller = async (fn, args) => {
    seen = [fn, args];
    return { data: { transaction: row("t1", SRC) }, error: null };
  };
  const payload = build({ assigned_to: M1 });
  const out = await callCreateTransactionRpc(rpc, { userId: "u", familyId: FAMILY, payload });
  assert.deepEqual(seen, ["create_transaction_v1", { p_user_id: "u", p_family_id: FAMILY, p_payload: payload }]);
  assert.deepEqual(out, { ok: true, result: { transaction: row("t1", SRC) } });
});

test("callCreateTransactionRpc returns the transfer shape (source first)", async () => {
  const data = { transaction: row("t1", SRC), transactions: [row("t1", SRC), row("t2", DST)], transfer_id: TRANSFER };
  const rpc: RpcCaller = async () => ({ data, error: null });
  const payload = build({ type: "transfer", to_bank_account_id: DST }, TRANSFER);
  const out = await callCreateTransactionRpc(rpc, { userId: "u", familyId: FAMILY, payload });
  assert.deepEqual(out, { ok: true, result: data });
});

test("callCreateTransactionRpc maps known and unexpected errors", async () => {
  const payload = build({ assigned_to: M1 });
  const known = await callCreateTransactionRpc(async () => ({ data: null, error: { code: "HF404", message: "loan_not_found" } }), {
    userId: "u",
    familyId: FAMILY,
    payload,
  });
  assert.deepEqual(known, { ok: false, status: 404, error: "Empréstimo não encontrado." });

  const err = { code: "XX000", message: "boom" };
  const transferPayload = build({ type: "transfer", to_bank_account_id: DST }, TRANSFER);
  const unexpected = await callCreateTransactionRpc(async () => ({ data: null, error: err }), {
    userId: "u",
    familyId: FAMILY,
    payload: transferPayload,
  });
  assert.deepEqual(unexpected, { ok: false, status: 400, error: "Não foi possível criar a transferência.", cause: err });
});

test("parseCreateTransactionResult rejects malformed results", () => {
  assert.equal(parseCreateTransactionResult(null, "normal"), null);
  assert.equal(parseCreateTransactionResult({ transaction: {} }, "normal"), null);
  assert.equal(parseCreateTransactionResult({ transaction: row("t1", SRC) }, "transfer"), null);
  assert.deepEqual(parseCreateTransactionResult([{ transaction: row("t1", SRC) }], "normal"), {
    transaction: row("t1", SRC),
  });
});
