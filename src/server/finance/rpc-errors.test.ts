import assert from "node:assert/strict";
import { test } from "node:test";
import { mapConfirmMonthlyCloseRpcError, mapVoidMonthlyCloseRpcError } from "./rpc-errors";

test("confirm_monthly_close_v1: HF409 close_already_exists → 409 with a PT-PT message", () => {
  assert.deepEqual(mapConfirmMonthlyCloseRpcError({ code: "HF409", message: "close_already_exists" }), {
    kind: "known",
    status: 409,
    message: "Este mês já foi fechado.",
  });
});

test("confirm_monthly_close_v1: HF400 lines_do_not_balance and HF404 account_not_found", () => {
  const unbalanced = mapConfirmMonthlyCloseRpcError({ code: "HF400", message: "lines_do_not_balance" });
  assert.equal(unbalanced.status, 400);
  assert.match(unbalanced.message, /rendimentos/);
  assert.equal(mapConfirmMonthlyCloseRpcError({ code: "HF404", message: "account_not_found" }).status, 404);
});

test("void_monthly_close_v1: HF409 close_movements_changed and close_already_voided", () => {
  const changed = mapVoidMonthlyCloseRpcError({ code: "HF409", message: "close_movements_changed" });
  assert.equal(changed.kind, "known");
  assert.equal(changed.status, 409);
  assert.match(changed.message, /editados ou eliminados/);
  assert.equal(mapVoidMonthlyCloseRpcError({ code: "HF409", message: "close_already_voided" }).message, "Este fecho já foi anulado.");
});

test("monthly close: missing function → 503, unknown error → unexpected", () => {
  assert.equal(mapVoidMonthlyCloseRpcError({ code: "PGRST202", message: "x" }).kind, "missing_function");
  assert.equal(mapConfirmMonthlyCloseRpcError({ code: "P0001", message: "HOMEFUND_RETRY: x" }).kind, "unexpected");
});
