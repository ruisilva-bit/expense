import assert from "node:assert/strict";
import test from "node:test";
import { checkImportRow, importRequestSchema, MAX_IMPORT_ROWS } from "./import";

const FAMILY = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const valid = { row: 2, date: "2026-03-01", description: "Café", amount: 1.5, type: "expense" };

test("request: at most 500 rows, at least one", () => {
  const rows = (n: number) => Array.from({ length: n }, () => valid);
  assert.equal(importRequestSchema.safeParse({ familyId: FAMILY, bank_account_id: ACCOUNT, rows: rows(MAX_IMPORT_ROWS) }).success, true);
  const tooMany = importRequestSchema.safeParse({ familyId: FAMILY, bank_account_id: ACCOUNT, rows: rows(MAX_IMPORT_ROWS + 1) });
  assert.equal(tooMany.success, false);
  assert.match(tooMany.error!.issues[0].message, /500/);
  assert.equal(importRequestSchema.safeParse({ familyId: FAMILY, bank_account_id: ACCOUNT, rows: [] }).success, false);
  assert.equal(importRequestSchema.safeParse({ familyId: FAMILY, bank_account_id: "x", rows: rows(1) }).success, false);
  const parsed = importRequestSchema.parse({ familyId: FAMILY, bank_account_id: ACCOUNT, rows: rows(1) });
  assert.equal(parsed.dryRun, false);
});

test("row: valid, reserved tags stripped, skip defaults to false", () => {
  const check = checkImportRow({ ...valid, description: "Café [goal:x] [members:y]", category_id: "" }, 0);
  assert.deepEqual(check, {
    ok: true,
    row: { row: 2, date: "2026-03-01", description: "Café", amount: 1.5, type: "expense", category_id: null, skip: false },
  });
  const onlyTags = checkImportRow({ ...valid, description: "[loan:abc]" }, 0);
  assert.equal(onlyTags.ok && onlyTags.row.description, null);
});

test("row: invalid date / amount / type reported with the row number", () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...valid, date: "2026-02-30" }, /^date: Data inválida/],
    [{ ...valid, amount: 0 }, /^amount: O montante tem de ser superior a zero/],
    [{ ...valid, amount: 1.555 }, /2 casas decimais/],
    [{ ...valid, type: "transfer" }, /^type: Tipo inválido/],
    [{ ...valid, description: "x".repeat(501) }, /500 caracteres/],
  ];
  for (const [raw, reason] of cases) {
    const check = checkImportRow({ ...raw, row: 7 }, 0);
    assert.equal(check.ok, false);
    if (!check.ok) {
      assert.equal(check.row, 7);
      assert.match(check.reason, reason);
    }
  }
  const noRow = checkImportRow("nonsense", 4);
  assert.equal(!noRow.ok && noRow.row, 6);
});
