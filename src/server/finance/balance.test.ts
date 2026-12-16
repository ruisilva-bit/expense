import assert from "node:assert/strict";
import test from "node:test";
import { callDeltaRpc, FinanceRpcError, toCents, type RpcCaller } from "./rpc-errors";

test("callDeltaRpc returns the numeric result and passes args", async () => {
  let seen: unknown;
  const rpc: RpcCaller = async (fn, args) => {
    seen = [fn, args];
    return { data: "12.5", error: null };
  };
  const out = await callDeltaRpc(rpc, "apply_account_balance_delta_v1", { p_account_id: "a", p_delta: 2 });
  assert.equal(out, 12.5);
  assert.deepEqual(seen, ["apply_account_balance_delta_v1", { p_account_id: "a", p_delta: 2 }]);
});

test("callDeltaRpc maps P0002 to a notFound FinanceRpcError", async () => {
  const rpc: RpcCaller = async () => ({ data: null, error: { code: "P0002", message: "bank_account_not_found" } });
  await assert.rejects(callDeltaRpc(rpc, "apply_account_balance_delta_v1", {}), (e: unknown) => {
    assert.ok(e instanceof FinanceRpcError);
    assert.equal(e.notFound, true);
    assert.equal(e.code, "P0002");
    return true;
  });
});

test("callDeltaRpc keeps generic errors as non-notFound", async () => {
  const rpc: RpcCaller = async () => ({ data: null, error: { code: "42883", message: "function does not exist" } });
  await assert.rejects(callDeltaRpc(rpc, "apply_loan_remaining_delta_v1", {}), (e: unknown) => {
    assert.ok(e instanceof FinanceRpcError);
    assert.equal(e.notFound, false);
    return true;
  });
});

test("callDeltaRpc rejects a null result", async () => {
  const rpc: RpcCaller = async () => ({ data: null, error: null });
  await assert.rejects(callDeltaRpc(rpc, "apply_loan_remaining_delta_v1", {}), FinanceRpcError);
});

test("toCents removes float noise", () => {
  assert.equal(toCents(0.1 + 0.2), 0.3);
});
