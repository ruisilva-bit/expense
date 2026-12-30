import assert from "node:assert/strict";
import test from "node:test";
import { mapCreateTransactionRpcError, mapDeleteTransactionRpcError, type RpcCaller } from "../finance/rpc-errors";
import {
  callDeleteTransactionRpc,
  checkTransferForDelete,
  extractTransferTagId,
  isTransferType,
  planTransactionDelete,
} from "./delete-plan";

const FAMILY = "11111111-1111-4111-8111-111111111111";
const OTHER_FAMILY = "99999999-9999-4999-8999-999999999999";
const SRC = "22222222-2222-4222-8222-222222222222";
const DST = "33333333-3333-4333-8333-333333333333";
const GOAL = "44444444-4444-4444-8444-444444444444";
const TX = "55555555-5555-4555-8555-555555555555";
const USER = "66666666-6666-4666-8666-666666666666";
const TRANSFER = "88888888-8888-4888-8888-888888888888";

test("goal reservation movements are planned before the type (they are stored as transfers)", () => {
  assert.deepEqual(
    planTransactionDelete({ type: "transfer", description: `Reserva [goal:${GOAL}] [goal-move:allocate]` }),
    { kind: "goal_move", goalId: GOAL, moveType: "allocate" },
  );
  assert.deepEqual(
    planTransactionDelete({ type: "transfer", description: `[goal:${GOAL}] [goal-move:release]` }),
    { kind: "goal_move", goalId: GOAL, moveType: "release" },
  );
});

test("goal spend movements use the atomic goal deletion branch", () => {
  assert.deepEqual(planTransactionDelete({ type: "expense", description: `x [goal:${GOAL}] [goal-move:spend]` }), {
    kind: "goal_move",
    goalId: GOAL,
    moveType: "spend",
  });
});

test("a goal tag without a move tag is not a goal movement", () => {
  assert.deepEqual(planTransactionDelete({ type: "expense", description: `x [goal:${GOAL}]` }), { kind: "normal" });
});

test("transfers: tagged id, legacy (untagged) and every transfer type alias", () => {
  assert.deepEqual(planTransactionDelete({ type: "transfer", description: `Ida [transfer:${TRANSFER}:source]` }), {
    kind: "transfer",
    taggedTransferId: TRANSFER,
  });
  assert.deepEqual(planTransactionDelete({ type: "transfer_out", description: "Transfer to Poupança" }), {
    kind: "transfer",
    taggedTransferId: null,
  });
  assert.equal(isTransferType("transfer_in"), true);
  assert.equal(isTransferType("income"), false);
  assert.equal(extractTransferTagId(`[transfer:${TRANSFER}]`), TRANSFER);
  assert.equal(extractTransferTagId(null), null);
});

test("income, expense and unknown types are normal deletions (loan reversal is decided in SQL)", () => {
  assert.deepEqual(planTransactionDelete({ type: "income", description: null }), { kind: "normal" });
  assert.deepEqual(planTransactionDelete({ type: "expense", description: "[loan:" + TX + "]" }), { kind: "normal" });
  assert.deepEqual(planTransactionDelete({ type: null, description: null }), { kind: "normal" });
});

test("checkTransferForDelete: family first, then access to both accounts (old messages)", () => {
  const transfer = { id: TRANSFER, family_id: FAMILY, source_account_id: SRC, dest_account_id: DST };
  assert.deepEqual(checkTransferForDelete(transfer, FAMILY, [SRC, DST]), { ok: true });
  assert.deepEqual(checkTransferForDelete({ ...transfer, family_id: OTHER_FAMILY }, FAMILY, [SRC, DST]), {
    ok: false,
    status: 400,
    error: "A transferência não pertence a esta família.",
  });
  assert.deepEqual(checkTransferForDelete(transfer, FAMILY, [SRC]), {
    ok: false,
    status: 403,
    error: "Não tem acesso a uma das contas da transferência.",
  });
});

const fakeRpc = (result: Awaited<ReturnType<RpcCaller>>) => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const rpc: RpcCaller = async (fn, args) => {
    calls.push({ fn, args });
    return result;
  };
  return { rpc, calls };
};

test("callDeleteTransactionRpc sends the four arguments and succeeds on no error", async () => {
  const { rpc, calls } = fakeRpc({ data: { kind: "transfer" }, error: null });
  const outcome = await callDeleteTransactionRpc(rpc, {
    userId: USER,
    familyId: FAMILY,
    transactionId: TX,
    transferId: TRANSFER,
  });
  assert.deepEqual(outcome, { ok: true });
  assert.deepEqual(calls, [
    {
      fn: "delete_transaction_v1",
      args: { p_user_id: USER, p_family_id: FAMILY, p_transaction_id: TX, p_transfer_id: TRANSFER },
    },
  ]);
});

test("callDeleteTransactionRpc: known HF errors have no cause; unexpected ones keep it for logging", async () => {
  const known = await callDeleteTransactionRpc(
    fakeRpc({ data: null, error: { code: "HF404", message: "goal_not_found" } }).rpc,
    { userId: USER, familyId: FAMILY, transactionId: TX, transferId: null },
  );
  assert.deepEqual(known, { ok: false, status: 404, error: "Poupança não encontrada." });

  const dbError = { code: "40P01", message: "deadlock detected" };
  const unexpected = await callDeleteTransactionRpc(fakeRpc({ data: null, error: dbError }).rpc, {
    userId: USER,
    familyId: FAMILY,
    transactionId: TX,
    transferId: null,
  });
  assert.deepEqual(unexpected, { ok: false, status: 400, error: "Não foi possível eliminar a transação.", cause: dbError });
});

test("mapDeleteTransactionRpcError: every SQL 18 key maps to the old status and message", () => {
  const cases: Array<[string, string, number, string]> = [
    ["HF403", "not_family_member", 403, "Acesso negado."],
    ["HF404", "transaction_not_found", 404, "Transação não encontrada."],
    ["HF404", "account_not_found", 404, "Conta bancária não encontrada."],
    ["HF400", "goal_spend_not_deletable", 400, "A atualização de despesas de poupanças ainda não está instalada."],
    ["HF404", "goal_not_found", 404, "Poupança não encontrada."],
    ["HF400", "goal_insufficient_funds", 400, "A poupança não tem saldo suficiente para eliminar este movimento."],
    ["HF404", "transfer_not_found", 404, "Dados da transferência não encontrados."],
    ["HF400", "transfer_wrong_family", 400, "A transferência não pertence a esta família."],
    ["HF400", "invalid_payload", 400, "Dados da transação inválidos."],
  ];
  for (const [code, key, status, message] of cases) {
    assert.deepEqual(mapDeleteTransactionRpcError({ code, message: key }), { kind: "known", status, message }, key);
  }
  const mismatch = mapDeleteTransactionRpcError({ code: "HF400", message: "transfer_mismatch" });
  assert.equal(mismatch.kind, "known");
  assert.equal(mismatch.status, 400);
});

test("mapDeleteTransactionRpcError: unknown key falls back to the generic text of the status", () => {
  assert.deepEqual(mapDeleteTransactionRpcError({ code: "HF404", message: "something_new" }), {
    kind: "known",
    status: 404,
    message: "Registo não encontrado.",
  });
});

test("mapDeleteTransactionRpcError: SQL 18 not installed → 503", () => {
  assert.equal(mapDeleteTransactionRpcError({ code: "PGRST202", message: "x" }).status, 503);
  const bySchemaCache = mapDeleteTransactionRpcError({
    code: null,
    message: "Could not find the function public.delete_transaction_v1 in the schema cache",
  });
  assert.equal(bySchemaCache.kind, "missing_function");
  assert.match(bySchemaCache.message, /eliminação atómica/);
});

test("mapDeleteTransactionRpcError: other errors are unexpected (generic message, never the DB text)", () => {
  assert.deepEqual(mapDeleteTransactionRpcError({ code: "23503", message: "fk violation detail" }), {
    kind: "unexpected",
    status: 400,
    message: "Não foi possível eliminar a transação.",
  });
});

test("create mapping is unchanged by the shared helper", () => {
  assert.deepEqual(mapCreateTransactionRpcError({ code: "HF404", message: "loan_not_found" }, "F"), {
    kind: "known",
    status: 404,
    message: "Empréstimo não encontrado.",
  });
  assert.equal(mapCreateTransactionRpcError({ code: "PGRST202" }, "F").kind, "missing_function");
  // A delete_transaction_v1 schema-cache message is not a missing create function.
  assert.equal(
    mapCreateTransactionRpcError({ message: "delete_transaction_v1 schema cache" }, "F").kind,
    "unexpected",
  );
});

test("deleting a goal spend dispatches to the atomic expense RPC, not legacy delete", async () => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rpc: RpcCaller = async (fn, args) => { calls.push({ fn, args }); return { data: { deleted_count: 1 }, error: null }; };
  const result = await callDeleteTransactionRpc(rpc, { userId: USER, familyId: FAMILY, transactionId: TX, transferId: null, goalSpend: true });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, [{ fn: "mutate_goal_spend_v1", args: { p_user_id: USER, p_family_id: FAMILY, p_transaction_id: TX, p_patch: null } }]);
});
