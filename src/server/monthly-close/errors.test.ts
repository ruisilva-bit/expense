import assert from "node:assert/strict";
import test from "node:test";
import { classifyDbError, MonthlyCloseError, throwDbError } from "./errors";

const thrown = (error: { code?: string; message?: string }) => {
  try {
    throwDbError(error, "Não foi possível carregar.");
  } catch (e) {
    assert.ok(e instanceof MonthlyCloseError);
    return e;
  }
  assert.fail("throwDbError must throw");
};

test("missing SQL 27/30 objects → 503 not installed", () => {
  for (const error of [
    { code: "42P01", message: 'relation "public.monthly_close_settings" does not exist' },
    { code: "PGRST205", message: "Could not find the table 'public.monthly_closes' in the schema cache" },
    { code: "42703", message: "column bank_accounts.owner_member_id does not exist" },
    { code: "42703", message: "column bank_accounts.archived_at does not exist" },
    { code: "42703", message: "column transactions.reference_month does not exist" },
    { code: "42703", message: "column goals.is_annual does not exist" },
    { code: "42703", message: "column goals.annual_since does not exist" },
    { code: "PGRST202", message: "Could not find the function public.confirm_monthly_close_v1 in the schema cache" },
  ]) {
    assert.equal(classifyDbError(error), "not_installed", error.message);
    const e = thrown(error);
    assert.equal(e.status, 503, error.message);
    assert.match(e.message, /não está instalado/);
  }
});

test("a missing column that is not ours (e.g. goals.family_id) is a bug → 500 with the cause, not 503", () => {
  const error = { code: "42703", message: "column goals.family_id does not exist" };
  assert.equal(classifyDbError(error), "unexpected");
  const e = thrown(error);
  assert.equal(e.status, 500);
  assert.equal(e.cause, error);
  assert.equal(e.message, "Não foi possível carregar.");
});

test("other unexpected DB errors → 500 (not 400), cause kept for the log", () => {
  for (const error of [{ code: "XX000", message: "boom" }, { code: "57014", message: "canceling statement due to statement timeout" }, {}]) {
    const e = thrown(error);
    assert.equal(e.status, 500);
    assert.equal(e.cause, error);
  }
});

test("a message that names monthly_close but has an unrelated code is not 'not installed'", () => {
  assert.equal(classifyDbError({ code: "23514", message: 'new row for relation "monthly_close_events" violates check constraint' }), "unexpected");
});
