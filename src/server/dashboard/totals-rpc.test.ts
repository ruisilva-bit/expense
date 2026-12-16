import assert from "node:assert/strict";
import test from "node:test";
import type { RpcCaller } from "../finance/rpc-errors";
import { buildDashboardTotalsArgs, callDashboardTotalsRpc } from "./totals-rpc";

const FAMILY = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const range = { from: "2026-03-01", to: "2026-03-31", accountIds: [ACCOUNT], memberIds: [] as string[] };

test("args: family, accounts, bounds; empty member list → null (everyone)", () => {
  assert.deepEqual(buildDashboardTotalsArgs(FAMILY, range), {
    p_family_id: FAMILY,
    p_account_ids: [ACCOUNT],
    p_from: "2026-03-01",
    p_to: "2026-03-31",
    p_member_ids: null,
  });
  assert.deepEqual(buildDashboardTotalsArgs(FAMILY, { ...range, from: null, to: null, memberIds: [MEMBER] }).p_member_ids, [MEMBER]);
});

test("ok: parses the jsonb (numeric strings included)", async () => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const rpc: RpcCaller = async (fn, args) => {
    calls.push({ fn, args });
    return {
      data: { income: "10.50", spent: 3, account_transfer_out: 0, account_transfer_in: 0, goal_transfer_out: 1, goal_transfer_in: 0, by_month: [] },
      error: null,
    };
  };
  const outcome = await callDashboardTotalsRpc(rpc, FAMILY, range);
  assert.equal(calls[0].fn, "dashboard_totals_v1");
  assert.deepEqual(outcome, {
    kind: "ok",
    totals: { income: 10.5, spent: 3, accountTransferOut: 0, accountTransferIn: 0, goalTransferOut: 1, goalTransferIn: 0, byMonth: [] },
  });
});

test("no account in scope: zeros without calling the RPC", async () => {
  let called = false;
  const rpc: RpcCaller = async () => {
    called = true;
    return { data: null, error: null };
  };
  const outcome = await callDashboardTotalsRpc(rpc, FAMILY, { ...range, accountIds: [] });
  assert.equal(called, false);
  assert.equal(outcome.kind, "ok");
  if (outcome.kind === "ok") assert.equal(outcome.totals.spent, 0);
});

test("SQL 26 not applied (PGRST202 / schema cache) → missing (row-based fallback)", async () => {
  for (const error of [
    { code: "PGRST202", message: "Could not find the function public.dashboard_totals_v1 in the schema cache" },
    { code: null, message: "Could not find the function public.dashboard_totals_v1(...) in the schema cache" },
  ]) {
    const rpc: RpcCaller = async () => ({ data: null, error });
    assert.deepEqual(await callDashboardTotalsRpc(rpc, FAMILY, range), { kind: "missing" });
  }
});

test("other errors and unexpected shapes are errors (never silent zeros)", async () => {
  const failing: RpcCaller = async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
  const outcome = await callDashboardTotalsRpc(failing, FAMILY, range);
  assert.equal(outcome.kind, "error");
  if (outcome.kind === "error") assert.equal(outcome.message, "Não foi possível calcular os totais do painel.");

  const weird: RpcCaller = async () => ({ data: [1, 2], error: null });
  assert.equal((await callDashboardTotalsRpc(weird, FAMILY, range)).kind, "error");
});
