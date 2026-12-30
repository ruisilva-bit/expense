import assert from "node:assert/strict";
import test from "node:test";
import type { UpdateTransactionInput } from "../../lib/validation/transactions";
import { mapUpdateTransactionRpcError, type RpcCaller } from "../finance/rpc-errors";
import {
  buildGoalMovePatch,
  buildNormalPatch,
  buildTransferPatch,
  callUpdateTransactionRpc,
  checkExpenseMember,
  needsDefaultMemberOnUpdate,
  goalMoveUpdateDeltas,
  loanUpdateDeltas,
  nextMembersOf,
  nextTransferAccounts,
  normalUpdateBalanceDeltas,
  planTransactionUpdate,
  stripSystemTags,
  transferEditedSide,
  transferUpdateBalanceDeltas,
  type ExistingTransactionRow,
  type NormalPatch,
} from "./update-plan";

const FAMILY = "11111111-1111-4111-8111-111111111111";
const ACC_X = "22222222-2222-4222-8222-222222222222";
const ACC_Y = "33333333-3333-4333-8333-333333333333";
const ACC_Z = "77777777-7777-4777-8777-777777777777";
const GOAL = "44444444-4444-4444-8444-444444444444";
const TX = "55555555-5555-4555-8555-555555555555";
const USER = "66666666-6666-4666-8666-666666666666";
const TRANSFER = "88888888-8888-4888-8888-888888888888";
const M1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LOAN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const LOAN2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CAT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const row = (over: Partial<ExistingTransactionRow> = {}): ExistingTransactionRow => ({
  id: TX,
  family_id: FAMILY,
  bank_account_id: ACC_X,
  assigned_to: M1,
  amount: 100,
  type: "expense",
  category_id: CAT,
  description: `Jantar [members:${M1}]`,
  date: "2026-12-01",
  created_at: "2026-12-01T10:00:00+00:00",
  ...over,
});

const input = (over: Partial<UpdateTransactionInput> = {}): UpdateTransactionInput =>
  ({ transactionId: TX, ...over }) as UpdateTransactionInput;

// ------------------------------------------------------------------------------ branch

test("goal movements are planned before the type, including spend", () => {
  assert.deepEqual(
    planTransactionUpdate({ type: "transfer", description: `R [goal:${GOAL}] [goal-move:allocate]` }, input({ type: "income" })),
    { kind: "goal_move", goalId: GOAL, moveType: "allocate" },
  );
  assert.deepEqual(planTransactionUpdate({ type: "expense", description: `[goal:${GOAL}] [goal-move:spend]` }, input()), {
    kind: "goal_move", goalId: GOAL, moveType: "spend",
  });
});

test("transfer ↔ other type is refused; transfer keeps its tag side", () => {
  assert.deepEqual(planTransactionUpdate({ type: "transfer", description: null }, input({ type: "expense" })), {
    kind: "transfer_type_change",
  });
  assert.deepEqual(planTransactionUpdate({ type: "income", description: null }, input({ type: "transfer" })), {
    kind: "transfer_type_change",
  });
  assert.deepEqual(
    planTransactionUpdate({ type: "transfer_out", description: `x [transfer:${TRANSFER}:dest]` }, input({ amount: 5 })),
    { kind: "transfer", taggedTransfer: { id: TRANSFER, side: "dest" } },
  );
  assert.deepEqual(planTransactionUpdate({ type: "transfer", description: "legacy" }, input()), {
    kind: "transfer",
    taggedTransfer: null,
  });
  assert.deepEqual(planTransactionUpdate({ type: "expense", description: null }, input({ type: "income" })), {
    kind: "normal",
  });
});

// ------------------------------------------------------------------- inherited values

test("members: inherited from the old row, replaced by member_ids, or by assigned_to", () => {
  const existing = row({ assigned_to: M1, description: `Jantar [members:${M1},${M2}]` });
  assert.deepEqual(nextMembersOf(existing, input()), {
    assignedMember: M1,
    memberIds: [M1, M2],
    taggedDescription: `Jantar [members:${M1},${M2}]`,
  });
  assert.deepEqual(nextMembersOf(existing, input({ member_ids: [M2] })), {
    assignedMember: M1, // assigned_to is still inherited
    memberIds: [M2],
    taggedDescription: `Jantar [members:${M2}]`,
  });
  assert.deepEqual(nextMembersOf(existing, input({ assigned_to: M2 })), {
    assignedMember: M2,
    memberIds: [M2],
    taggedDescription: `Jantar [members:${M2}]`,
  });
  assert.deepEqual(nextMembersOf(existing, input({ assigned_to: null })), {
    assignedMember: null,
    memberIds: [],
    taggedDescription: "Jantar",
  });
});

test("expense without any member is refused before any lookup (old message)", () => {
  assert.deepEqual(checkExpenseMember(row(), input({ assigned_to: null })), {
    ok: false,
    status: 400,
    error: "A despesa exige pelo menos um membro atribuído.",
  });
  assert.deepEqual(checkExpenseMember(row(), input({ assigned_to: null, type: "income" })), { ok: true });
});

test("stripSystemTags removes every system tag from the stored description", () => {
  assert.equal(
    stripSystemTags(`Renda [members:${M1}] [loan:${LOAN}] [recurring:${GOAL}:2026-01-01]`),
    "Renda",
  );
  assert.equal(stripSystemTags(`[transfer:${TRANSFER}:source]`), null);
});

// ---------------------------------------------------------------------------- normal

test("normal patch: defaults from the old row, date kept, old loan tag re-requested", () => {
  const existing = row({ description: `Prestação [members:${M1}] [loan:${LOAN}]` });
  const built = buildNormalPatch(existing, input({ amount: 150 }));
  assert.equal(built.ok, true);
  const patch = (built as { ok: true; patch: NormalPatch }).patch;
  assert.deepEqual(patch, {
    kind: "normal",
    type: "expense",
    expected: {
      bank_account_id: ACC_X,
      amount: 100,
      type: "expense",
      description: `Prestação [members:${M1}] [loan:${LOAN}]`,
      assigned_to: M1,
      category_id: CAT,
      date: "2026-12-01",
    },
    bank_account_id: ACC_X,
    amount: 150,
    date: null,
    assigned_to: M1,
    member_ids: [M1],
    category_id: CAT,
    loan_id: LOAN,
    loan_tag: `[loan:${LOAN}]`,
    tagged_description: `Prestação [members:${M1}]`,
  });
});

test("normal patch: explicit changes (type, account, category cleared, loan cleared, new text, date)", () => {
  const existing = row({ description: `Prestação [members:${M1}] [loan:${LOAN}]` });
  const built = buildNormalPatch(
    existing,
    input({
      type: "income",
      bank_account_id: ACC_Y,
      category_id: null,
      loan_id: null,
      description: "Reembolso [loan:x]",
      date: "2026-12-05",
    }),
  );
  assert.equal(built.ok, true);
  const patch = (built as { ok: true; patch: NormalPatch }).patch;
  assert.equal(patch.type, "income");
  assert.equal(patch.bank_account_id, ACC_Y);
  assert.equal(patch.category_id, null);
  assert.equal(patch.loan_id, null);
  assert.equal(patch.loan_tag, null);
  assert.equal(patch.date, "2026-12-05");
  assert.equal(patch.tagged_description, `Reembolso [members:${M1}]`);
});

// ----------------------------------------------------------------------- goal movement

test("goal patch: fallback left to SQL when there is no visible text; members tag dropped", () => {
  const existing = row({
    type: "transfer",
    description: `[goal:${GOAL}] [goal-move:allocate] [members:${M1}]`,
    date: null,
  });
  const built = buildGoalMovePatch(existing, input({ bank_account_id: ACC_Y }), {
    goalId: GOAL,
    moveType: "allocate",
    today: "2026-12-14",
  });
  assert.deepEqual(built.ok && { ...built.patch, expected: undefined }, {
    kind: "goal_move",
    expected: undefined,
    goal_id: GOAL,
    move_type: "allocate",
    bank_account_id: ACC_Y,
    amount: 100,
    date: "2026-12-14",
    description: null,
    goal_tags: `[goal:${GOAL}] [goal-move:allocate]`,
  });
});

test("goal patch: visible text keeps single spaces; amount 0 is refused like before", () => {
  const existing = row({ description: `Férias   2027 [goal:${GOAL}] [goal-move:release]` });
  const built = buildGoalMovePatch(existing, input({ amount: 30 }), { goalId: GOAL, moveType: "release", today: "x" });
  assert.equal(built.ok && built.patch.description, "Férias 2027");
  assert.equal(built.ok && built.patch.date, "2026-12-01");
  assert.deepEqual(
    buildGoalMovePatch(row({ amount: 0 }), input({ description: "x" }), { goalId: GOAL, moveType: "allocate", today: "x" }),
    { ok: false, status: 400, error: "O montante é obrigatório." },
  );
});

// ----------------------------------------------------------------------------- transfer

test("transfer edited side: tag side, else dest when on the dest account, else source", () => {
  const transfer = { dest_account_id: ACC_Y };
  assert.equal(transferEditedSide({ bank_account_id: ACC_X }, transfer, "dest"), "dest");
  assert.equal(transferEditedSide({ bank_account_id: ACC_Y }, transfer, null), "dest");
  assert.equal(transferEditedSide({ bank_account_id: ACC_X }, transfer, undefined), "source");
});

test("transfer next accounts: bank_account_id replaces the edited side; to_bank_account_id the dest", () => {
  const transfer = { source_account_id: ACC_X, dest_account_id: ACC_Y };
  assert.deepEqual(nextTransferAccounts({ transfer, editedSide: "source", bankAccountId: ACC_Z }), {
    sourceAccountId: ACC_Z,
    destAccountId: ACC_Y,
  });
  assert.deepEqual(nextTransferAccounts({ transfer, editedSide: "dest", bankAccountId: ACC_Z }), {
    sourceAccountId: ACC_X,
    destAccountId: ACC_Z,
  });
  // dest side but both given: bank_account_id is the source.
  assert.deepEqual(
    nextTransferAccounts({ transfer, editedSide: "dest", bankAccountId: ACC_Z, toBankAccountId: ACC_X }),
    { sourceAccountId: ACC_Z, destAccountId: ACC_X },
  );
  assert.deepEqual(nextTransferAccounts({ transfer, editedSide: "source" }), {
    sourceAccountId: ACC_X,
    destAccountId: ACC_Y,
  });
});

test("transfer patch: tags, expected accounts, same-account refusal", () => {
  const existing = row({
    type: "transfer",
    assigned_to: null,
    description: `Poupança [transfer:${TRANSFER}:source]`,
  });
  const transfer = { id: TRANSFER, family_id: FAMILY, source_account_id: ACC_X, dest_account_id: ACC_Y };
  const built = buildTransferPatch(existing, input({ amount: 150, to_bank_account_id: ACC_Z }), {
    transfer,
    editedSide: "source",
    today: "2026-12-14",
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.patch.transfer_id, TRANSFER);
  assert.equal(built.patch.expected_source_account_id, ACC_X);
  assert.equal(built.patch.expected_dest_account_id, ACC_Y);
  assert.equal(built.patch.source_account_id, ACC_X);
  assert.equal(built.patch.dest_account_id, ACC_Z);
  assert.equal(built.patch.amount, 150);
  assert.equal(built.patch.date, "2026-12-01");
  assert.equal(built.patch.tagged_description, "Poupança");
  assert.equal(built.patch.transfer_source_tag, `[transfer:${TRANSFER}:source]`);
  assert.equal(built.patch.transfer_dest_tag, `[transfer:${TRANSFER}:dest]`);

  assert.deepEqual(
    buildTransferPatch(existing, input({ bank_account_id: ACC_Y }), { transfer, editedSide: "source", today: "x" }),
    { ok: false, status: 400, error: "As contas da transferência têm de ser diferentes." },
  );
});

// ------------------------------------------------- deltas: old effect vs new effect

test("normal deltas: amount, account, type changes (characterization table D)", () => {
  const base = { oldAccountId: ACC_X, oldType: "expense" as const, oldAmount: 100 };
  // 100 → 80 on X: +20
  assert.deepEqual(normalUpdateBalanceDeltas({ ...base, nextAccountId: ACC_X, nextType: "expense", nextAmount: 80 }), [
    { accountId: ACC_X, delta: 20 },
  ]);
  // X → Y: X +100, Y −100
  assert.deepEqual(normalUpdateBalanceDeltas({ ...base, nextAccountId: ACC_Y, nextType: "expense", nextAmount: 100 }), [
    { accountId: ACC_X, delta: 100 },
    { accountId: ACC_Y, delta: -100 },
  ]);
  // X → Y and 100 → 80: no cents lost
  assert.deepEqual(normalUpdateBalanceDeltas({ ...base, nextAccountId: ACC_Y, nextType: "expense", nextAmount: 80 }), [
    { accountId: ACC_X, delta: 100 },
    { accountId: ACC_Y, delta: -80 },
  ]);
  // expense → income: +200
  assert.deepEqual(normalUpdateBalanceDeltas({ ...base, nextAccountId: ACC_X, nextType: "income", nextAmount: 100 }), [
    { accountId: ACC_X, delta: 200 },
  ]);
  // metadata only: no delta at all
  assert.deepEqual(normalUpdateBalanceDeltas({ ...base, nextAccountId: ACC_X, nextType: "expense", nextAmount: 100 }), []);
  // float noise never reaches numeric
  assert.deepEqual(
    normalUpdateBalanceDeltas({ oldAccountId: ACC_X, oldType: "income", oldAmount: 0.1, nextAccountId: ACC_X, nextType: "income", nextAmount: 0.3 }),
    [{ accountId: ACC_X, delta: 0.2 }],
  );
});

test("goal deltas: allocate/release, account change and insufficient goal balance", () => {
  // allocate 50 → 80 on X, goal 100 → 130, X −30
  assert.deepEqual(
    goalMoveUpdateDeltas({ moveType: "allocate", oldAccountId: ACC_X, oldAmount: 50, nextAccountId: ACC_X, nextAmount: 80, goalCurrent: 100 }),
    { balances: [{ accountId: ACC_X, delta: -30 }], goalNext: 130, ok: true },
  );
  // allocate 50 moved to Y: X +50, Y −50, goal unchanged
  assert.deepEqual(
    goalMoveUpdateDeltas({ moveType: "allocate", oldAccountId: ACC_X, oldAmount: 50, nextAccountId: ACC_Y, nextAmount: 50, goalCurrent: 100 }),
    { balances: [{ accountId: ACC_X, delta: 50 }, { accountId: ACC_Y, delta: -50 }], goalNext: 100, ok: true },
  );
  // release 30 → 10: X −20, goal +20
  assert.deepEqual(
    goalMoveUpdateDeltas({ moveType: "release", oldAccountId: ACC_X, oldAmount: 30, nextAccountId: ACC_X, nextAmount: 10, goalCurrent: 100 }),
    { balances: [{ accountId: ACC_X, delta: -20 }], goalNext: 120, ok: true },
  );
  // release 30 → 50 with goal 10: refused
  assert.equal(
    goalMoveUpdateDeltas({ moveType: "release", oldAccountId: ACC_X, oldAmount: 30, nextAccountId: ACC_X, nextAmount: 50, goalCurrent: 10 }).ok,
    false,
  );
});

test("transfer deltas: undo old (source +, dest −) then apply new (source −, dest +)", () => {
  // amount 100 → 150 on the same accounts: net A −50, B +50
  const deltas = transferUpdateBalanceDeltas({
    oldSourceAccountId: ACC_X,
    oldDestAccountId: ACC_Y,
    oldAmount: 100,
    nextSourceAccountId: ACC_X,
    nextDestAccountId: ACC_Y,
    nextAmount: 150,
  });
  const net = new Map<string, number>();
  for (const d of deltas) net.set(d.accountId, (net.get(d.accountId) ?? 0) + d.delta);
  assert.deepEqual(Object.fromEntries(net), { [ACC_X]: -50, [ACC_Y]: 50 });
  // source X → Z: X +100, Z −100, Y unchanged
  const moved = transferUpdateBalanceDeltas({
    oldSourceAccountId: ACC_X,
    oldDestAccountId: ACC_Y,
    oldAmount: 100,
    nextSourceAccountId: ACC_Z,
    nextDestAccountId: ACC_Y,
    nextAmount: 100,
  });
  const net2 = new Map<string, number>();
  for (const d of moved) net2.set(d.accountId, (net2.get(d.accountId) ?? 0) + d.delta);
  assert.deepEqual(Object.fromEntries(net2), { [ACC_X]: 100, [ACC_Y]: 0, [ACC_Z]: -100 });
});

test("loan deltas: same loan → one combined delta; change of loan → undo + apply", () => {
  assert.deepEqual(loanUpdateDeltas({ oldLoanId: LOAN, oldAffects: true, oldAmount: 100, nextLoanId: LOAN, nextAmount: 150 }), [
    { loanId: LOAN, delta: -50 },
  ]);
  assert.deepEqual(loanUpdateDeltas({ oldLoanId: LOAN, oldAffects: true, oldAmount: 100, nextLoanId: LOAN, nextAmount: 100 }), []);
  assert.deepEqual(loanUpdateDeltas({ oldLoanId: LOAN, oldAffects: true, oldAmount: 100, nextLoanId: LOAN2, nextAmount: 100 }), [
    { loanId: LOAN, delta: 100 },
    { loanId: LOAN2, delta: -100 },
  ]);
  // category no longer affects loans / became income: only the undo
  assert.deepEqual(loanUpdateDeltas({ oldLoanId: LOAN, oldAffects: true, oldAmount: 100, nextLoanId: null, nextAmount: 100 }), [
    { loanId: LOAN, delta: 100 },
  ]);
  // old tag without effect (e.g. old type income) and the same loan now applied: only −new
  assert.deepEqual(loanUpdateDeltas({ oldLoanId: LOAN, oldAffects: false, oldAmount: 100, nextLoanId: LOAN, nextAmount: 40 }), [
    { loanId: LOAN, delta: -40 },
  ]);
});

// ----------------------------------------------------------------------------- RPC call

const fakeRpc = (result: Awaited<ReturnType<RpcCaller>>) => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const rpc: RpcCaller = async (fn, args) => {
    calls.push({ fn, args });
    return result;
  };
  return { rpc, calls };
};

const normalPatch = () => {
  const built = buildNormalPatch(row(), input({ amount: 80 }));
  if (!built.ok) throw new Error("unexpected");
  return built.patch;
};

test("callUpdateTransactionRpc sends the four arguments and returns { transaction } unchanged", async () => {
  const txRow = { ...row(), amount: 80 };
  const { rpc, calls } = fakeRpc({ data: { transaction: txRow }, error: null });
  const patch = normalPatch();
  const outcome = await callUpdateTransactionRpc(rpc, { userId: USER, familyId: FAMILY, transactionId: TX, patch });
  assert.deepEqual(outcome, { ok: true, result: { transaction: txRow } });
  assert.deepEqual(calls, [
    { fn: "update_transaction_v1", args: { p_user_id: USER, p_family_id: FAMILY, p_transaction_id: TX, p_patch: patch } },
  ]);
});

test("callUpdateTransactionRpc keeps the transfer response shape", async () => {
  const source = row({ type: "transfer" });
  const dest = row({ id: GOAL, type: "transfer", bank_account_id: ACC_Y });
  const data = { transaction: source, transactions: [source, dest], transfer_id: TRANSFER };
  const existing = row({ type: "transfer", description: `x [transfer:${TRANSFER}:source]` });
  const built = buildTransferPatch(existing, input({ amount: 5 }), {
    transfer: { id: TRANSFER, family_id: FAMILY, source_account_id: ACC_X, dest_account_id: ACC_Y },
    editedSide: "source",
    today: "x",
  });
  if (!built.ok) throw new Error("unexpected");
  const outcome = await callUpdateTransactionRpc(fakeRpc({ data, error: null }).rpc, {
    userId: USER,
    familyId: FAMILY,
    transactionId: TX,
    patch: built.patch,
  });
  assert.deepEqual(outcome, { ok: true, result: data });
});

test("callUpdateTransactionRpc maps errors: known keys, 409, missing function, unexpected", async () => {
  const args = { userId: USER, familyId: FAMILY, transactionId: TX, patch: normalPatch() };
  assert.deepEqual(
    await callUpdateTransactionRpc(fakeRpc({ data: null, error: { code: "HF400", message: "category_wrong_family" } }).rpc, args),
    { ok: false, status: 400, error: "A categoria não pertence a esta família." },
  );
  assert.deepEqual(
    await callUpdateTransactionRpc(fakeRpc({ data: null, error: { code: "HF409", message: "transaction_changed" } }).rpc, args),
    { ok: false, status: 409, error: "Os dados da transação mudaram. Atualize a página e tente novamente." },
  );
  const missing = await callUpdateTransactionRpc(
    fakeRpc({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }).rpc,
    args,
  );
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.status, 503);
  const dbError = { code: "23514", message: "violates check constraint" };
  assert.deepEqual(await callUpdateTransactionRpc(fakeRpc({ data: null, error: dbError }).rpc, args), {
    ok: false,
    status: 400,
    error: "Não foi possível atualizar a transação.",
    cause: dbError,
  });
  const bad = await callUpdateTransactionRpc(fakeRpc({ data: { nope: true }, error: null }).rpc, args);
  assert.equal(!bad.ok && bad.status, 500);
});

test("update error keys keep the old PATCH messages", () => {
  const cases: Array<[string, string, number, string]> = [
    ["HF400", "goal_spend_not_editable", 400, "A atualização de despesas de poupanças ainda não está instalada."],
    ["HF400", "goal_insufficient_funds", 400, "A poupança não tem saldo suficiente para essa alteração."],
    ["HF404", "goal_not_found", 404, "Poupança não encontrada."],
    ["HF400", "transfer_type_change", 400, "Não é possível converter uma transferência noutro tipo. Elimine-a e crie-a de novo."],
    ["HF400", "transfer_accounts_wrong_family", 400, "As contas da transferência têm de pertencer à mesma família."],
    ["HF404", "source_account_not_found", 404, "Conta de origem não encontrada."],
    ["HF404", "account_not_found", 404, "Conta bancária não encontrada."],
    ["HF400", "loan_wrong_family", 400, "O empréstimo não pertence a esta família."],
    ["HF400", "loan_required", 400, "Esta categoria afeta o saldo de um empréstimo. Selecione o empréstimo a aplicar."],
    ["HF403", "not_family_member", 403, "Acesso negado."],
  ];
  for (const [code, key, status, message] of cases) {
    assert.deepEqual(mapUpdateTransactionRpcError({ code, message: key }, "x"), { kind: "known", status, message });
  }
});

test("needsDefaultMemberOnUpdate: only an expense that would end without member", () => {
  const noMember = row({ assigned_to: null, description: "Jantar" });
  assert.equal(needsDefaultMemberOnUpdate(noMember, input({ amount: 5 })), true);
  assert.equal(needsDefaultMemberOnUpdate(noMember, input({ assigned_to: M2 })), false);
  assert.equal(needsDefaultMemberOnUpdate(noMember, input({ type: "income" })), false);
  assert.equal(needsDefaultMemberOnUpdate(row(), input({ amount: 5 })), false);
});

test("goal expense edit preserves metadata, loan and members and dispatches to the atomic expense RPC", async () => {
  const existing = row({ type: "expense", goal_id: GOAL, goal_move_type: "spend", loan_id: LOAN, category_id: CAT, assigned_to: M1 });
  const built = buildGoalMovePatch(existing, input({ amount: 504.27, description: "Liquidar", date: "2027-01-05" }),
    { goalId: GOAL, moveType: "spend", today: "2027-01-01" });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.patch.loan_id, LOAN);
  assert.equal(built.patch.category_id, CAT);
  assert.equal(built.patch.assigned_to, M1);
  assert.equal(built.patch.expected.goal_id, GOAL);
  assert.equal(built.patch.expected.loan_id, LOAN);
  assert.equal(built.patch.move_type, "spend");
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rpc: RpcCaller = async (fn, args) => { calls.push({ fn, args }); return { data: { transaction: existing }, error: null }; };
  assert.equal((await callUpdateTransactionRpc(rpc, { userId: USER, familyId: FAMILY, transactionId: TX, patch: built.patch })).ok, true);
  assert.equal(calls[0].fn, "mutate_goal_spend_v1");
  assert.deepEqual(calls[0].args.p_patch, built.patch);
});

test("goal expense cannot change to income/transfer or leave its goal account; loan can be explicitly cleared", () => {
  const existing = row({ type: "expense", goal_id: GOAL, goal_move_type: "spend", loan_id: LOAN });
  const opts = { goalId: GOAL, moveType: "spend" as const, today: "2027-01-01" };
  assert.equal(buildGoalMovePatch(existing, input({ type: "income" }), opts).ok, false);
  assert.equal(buildGoalMovePatch(existing, input({ type: "transfer" }), opts).ok, false);
  assert.equal(buildGoalMovePatch(existing, input({ bank_account_id: ACC_Y }), opts).ok, false);
  const cleared = buildGoalMovePatch(existing, input({ loan_id: null, category_id: null }), opts);
  assert.equal(cleared.ok, true);
  if (cleared.ok) { assert.equal(cleared.patch.loan_id, null); assert.equal(cleared.patch.category_id, null); }
});
