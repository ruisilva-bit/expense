import assert from "node:assert/strict";
import test from "node:test";
import {
  mapDeleteLoanPaymentRpcError,
  mapRecordLoanPaymentRpcError,
  type RpcCaller,
} from "../finance/rpc-errors";
import { createLoanPaymentSchema } from "../../lib/validation/loan-payments";
import {
  buildRecordLoanPaymentArgs,
  callDeleteLoanPaymentRpc,
  callRecordLoanPaymentRpc,
  loanAccountIdOf,
  parseRecordLoanPaymentResult,
} from "./payment-rpc";

const FAMILY = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const CATEGORY = "33333333-3333-4333-8333-333333333333";
const LOAN = "44444444-4444-4444-8444-444444444444";
const PAYMENT = "55555555-5555-4555-8555-555555555555";
const USER = "66666666-6666-4666-8666-666666666666";
const TX = "77777777-7777-4777-8777-777777777777";

const fakeRpc = (result: Awaited<ReturnType<RpcCaller>>) => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const rpc: RpcCaller = async (fn, args) => {
    calls.push({ fn, args });
    return result;
  };
  return { rpc, calls };
};

const parse = (body: unknown) => {
  const parsed = createLoanPaymentSchema.safeParse(body);
  assert.ok(parsed.success);
  return parsed.data;
};

test("buildRecordLoanPaymentArgs: full body (amount in cents, tags stripped by the schema)", () => {
  const input = parse({
    loanId: LOAN,
    amount: 120.5,
    paidAt: "2026-03-04T10:00:00Z",
    bank_account_id: ACCOUNT,
    category_id: CATEGORY,
    description: "Prestação [loan:" + LOAN + "]",
  });
  assert.deepEqual(buildRecordLoanPaymentArgs(input, { userId: USER, familyId: FAMILY, today: "2026-12-14" }), {
    p_user_id: USER,
    p_family_id: FAMILY,
    p_loan_id: LOAN,
    p_account_id: ACCOUNT,
    p_category_id: CATEGORY,
    p_amount: 120.5,
    p_date: "2026-03-04",
    p_note: "Prestação",
  });
});

test("buildRecordLoanPaymentArgs: defaults (today, no account → no transaction, no category, no note)", () => {
  const input = parse({ loanId: LOAN, amount: 10, bank_account_id: "", category_id: null, description: "" });
  assert.deepEqual(buildRecordLoanPaymentArgs(input, { userId: USER, familyId: FAMILY, today: "2026-12-14" }), {
    p_user_id: USER,
    p_family_id: FAMILY,
    p_loan_id: LOAN,
    p_account_id: null,
    p_category_id: null,
    p_amount: 10,
    p_date: "2026-12-14",
    p_note: null,
  });
});

test("callRecordLoanPaymentRpc returns the payment exactly as the old response ({id,loan_id,amount,paid_at})", async () => {
  const { rpc, calls } = fakeRpc({
    data: {
      payment: { id: PAYMENT, loan_id: LOAN, amount: 120.5, paid_at: "2026-03-04" },
      transaction_id: TX,
      remaining_amount: 879.5,
    },
    error: null,
  });
  const args = buildRecordLoanPaymentArgs(parse({ loanId: LOAN, amount: 120.5, paidAt: "2026-03-04" }), {
    userId: USER,
    familyId: FAMILY,
    today: "2026-12-14",
  });
  const outcome = await callRecordLoanPaymentRpc(rpc, args);
  assert.deepEqual(outcome, {
    ok: true,
    result: { id: PAYMENT, loan_id: LOAN, amount: 120.5, paid_at: "2026-03-04" },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, "record_loan_payment_v1");
  assert.deepEqual(calls[0].args, args);
});

test("callRecordLoanPaymentRpc: amount > remaining → 400; unexpected errors keep the cause; bad result → 500", async () => {
  const exceeded = await callRecordLoanPaymentRpc(
    fakeRpc({ data: null, error: { code: "HF400", message: "amount_exceeds_remaining" } }).rpc,
    buildRecordLoanPaymentArgs(parse({ loanId: LOAN, amount: 1 }), { userId: USER, familyId: FAMILY, today: "2026-12-14" }),
  );
  assert.deepEqual(exceeded, { ok: false, status: 400, error: "O pagamento excede o valor em dívida do empréstimo." });

  const dbError = { code: "40P01", message: "deadlock detected" };
  const unexpected = await callRecordLoanPaymentRpc(
    fakeRpc({ data: null, error: dbError }).rpc,
    buildRecordLoanPaymentArgs(parse({ loanId: LOAN, amount: 1 }), { userId: USER, familyId: FAMILY, today: "2026-12-14" }),
  );
  assert.deepEqual(unexpected, { ok: false, status: 400, error: "Não foi possível guardar o pagamento.", cause: dbError });

  const bad = await callRecordLoanPaymentRpc(
    fakeRpc({ data: { payment: null }, error: null }).rpc,
    buildRecordLoanPaymentArgs(parse({ loanId: LOAN, amount: 1 }), { userId: USER, familyId: FAMILY, today: "2026-12-14" }),
  );
  assert.equal(bad.ok, false);
  assert.equal(!bad.ok && bad.status, 500);
});

test("parseRecordLoanPaymentResult accepts numeric strings and rejects incomplete rows", () => {
  assert.deepEqual(
    parseRecordLoanPaymentResult({ payment: { id: PAYMENT, loan_id: LOAN, amount: "12.30", paid_at: "2026-01-01" } }),
    { id: PAYMENT, loan_id: LOAN, amount: 12.3, paid_at: "2026-01-01" },
  );
  assert.equal(parseRecordLoanPaymentResult(null), null);
  assert.equal(parseRecordLoanPaymentResult({ payment: { id: PAYMENT, loan_id: LOAN, amount: null, paid_at: "x" } }), null);
  assert.equal(parseRecordLoanPaymentResult({ payment: { id: PAYMENT, amount: 1, paid_at: "x" } }), null);
});

test("callDeleteLoanPaymentRpc sends the three arguments; maps 404/409 and keeps unexpected causes", async () => {
  const { rpc, calls } = fakeRpc({ data: { legacy: true }, error: null });
  assert.deepEqual(await callDeleteLoanPaymentRpc(rpc, { userId: USER, familyId: FAMILY, paymentId: PAYMENT }), {
    ok: true,
    result: null,
  });
  assert.deepEqual(calls, [
    { fn: "delete_loan_payment_v1", args: { p_user_id: USER, p_family_id: FAMILY, p_payment_id: PAYMENT } },
  ]);

  const notFound = await callDeleteLoanPaymentRpc(
    fakeRpc({ data: null, error: { code: "HF404", message: "payment_not_found" } }).rpc,
    { userId: USER, familyId: FAMILY, paymentId: PAYMENT },
  );
  assert.deepEqual(notFound, { ok: false, status: 404, error: "Pagamento não encontrado." });

  const changed = await callDeleteLoanPaymentRpc(
    fakeRpc({ data: null, error: { code: "HF409", message: "payment_changed" } }).rpc,
    { userId: USER, familyId: FAMILY, paymentId: PAYMENT },
  );
  assert.equal(!changed.ok && changed.status, 409);

  const dbError = { code: "XX000", message: "boom" };
  const unexpected = await callDeleteLoanPaymentRpc(fakeRpc({ data: null, error: dbError }).rpc, {
    userId: USER,
    familyId: FAMILY,
    paymentId: PAYMENT,
  });
  assert.deepEqual(unexpected, { ok: false, status: 400, error: "Não foi possível eliminar o pagamento.", cause: dbError });
});

test("SQL 20 not applied (PGRST202) → 503 for both functions", () => {
  assert.equal(mapRecordLoanPaymentRpcError({ code: "PGRST202", message: "x" }).status, 503);
  assert.equal(mapRecordLoanPaymentRpcError({ code: "PGRST202", message: "x" }).kind, "missing_function");
  assert.equal(
    mapDeleteLoanPaymentRpcError({ message: "Could not find the function public.delete_loan_payment_v1 in the schema cache" })
      .status,
    503,
  );
});

test("mapRecordLoanPaymentRpcError / mapDeleteLoanPaymentRpcError: SQL 20 keys keep the old messages", () => {
  const record: Array<[string, string, number, string]> = [
    ["HF403", "not_family_member", 403, "Acesso negado."],
    ["HF404", "loan_not_found", 404, "Empréstimo não encontrado."],
    ["HF404", "account_not_found", 404, "Conta bancária não encontrada."],
    ["HF400", "account_wrong_family", 400, "A conta bancária não pertence a esta família."],
    ["HF404", "category_not_found", 404, "Categoria não encontrada."],
    ["HF400", "category_wrong_family", 400, "A categoria não pertence a esta família."],
  ];
  for (const [code, key, status, message] of record) {
    assert.deepEqual(mapRecordLoanPaymentRpcError({ code, message: key }), { kind: "known", status, message }, key);
  }
  const del: Array<[string, string, number, string]> = [
    ["HF403", "not_family_member", 403, "Acesso negado."],
    ["HF404", "payment_not_found", 404, "Pagamento não encontrado."],
    ["HF404", "loan_not_found", 404, "Empréstimo não encontrado."],
    ["HF404", "account_not_found", 404, "Conta bancária não encontrada."],
  ];
  for (const [code, key, status, message] of del) {
    assert.deepEqual(mapDeleteLoanPaymentRpcError({ code, message: key }), { kind: "known", status, message }, key);
  }
  assert.equal(mapDeleteLoanPaymentRpcError({ code: "HF409", message: "payment_transaction_changed" }).status, 409);
});

test("loan account helpers (bank_account_id first, legacy account_id as read fallback)", () => {
  assert.equal(loanAccountIdOf({ account_id: ` ${ACCOUNT} `, bank_account_id: null }), ACCOUNT);
  assert.equal(loanAccountIdOf({ account_id: null, bank_account_id: ACCOUNT }), ACCOUNT);
  assert.equal(loanAccountIdOf(null), "");
  // T407: bank_account_id wins over a stale legacy account_id.
  assert.equal(loanAccountIdOf({ account_id: "old", bank_account_id: ACCOUNT }), ACCOUNT);
});
