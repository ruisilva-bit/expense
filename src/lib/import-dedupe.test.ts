import assert from "node:assert/strict";
import test from "node:test";
import { dedupeKey, duplicateFlags, isDuplicate, normalizeImportDescription } from "./import-dedupe";

const A = "b8000000-0000-0000-0000-0000000000a1";
const B = "b8000000-0000-0000-0000-0000000000a2";
const MEMBER = "a1000000-0000-0000-0000-000000000001";
const existing = [
  { bank_account_id: A, date: "2026-03-01", amount: "12.50", description: `Café  Central [members:${MEMBER}]` },
  { bank_account_id: A, date: "2026-03-02", amount: 40, description: null },
];

test("normalizeImportDescription: trim, lower case, accents, spaces, system tags", () => {
  assert.equal(normalizeImportDescription("  Café   CENTRAL "), "cafe central");
  assert.equal(normalizeImportDescription(`Pão [members:${MEMBER}] [recurring:${MEMBER}:2026-03-01]`), "pao");
  assert.equal(normalizeImportDescription(null), "");
});

test("isDuplicate: same account + date + amount + normalised description", () => {
  assert.equal(isDuplicate({ bank_account_id: A, date: "2026-03-01", amount: 12.5, description: "cafe central" }, existing), true);
  assert.equal(isDuplicate({ bank_account_id: A, date: "2026-03-01", amount: -12.5, description: " CAFÉ Central" }, existing), true, "sign ignored");
  assert.equal(isDuplicate({ bank_account_id: A, date: "2026-03-02", amount: 40, description: "" }, existing), true, "empty description");
});

test("isDuplicate: any difference in account, date, amount or text is not a duplicate", () => {
  assert.equal(isDuplicate({ bank_account_id: B, date: "2026-03-01", amount: 12.5, description: "Café Central" }, existing), false);
  assert.equal(isDuplicate({ bank_account_id: A, date: "2026-03-03", amount: 12.5, description: "Café Central" }, existing), false);
  assert.equal(isDuplicate({ bank_account_id: A, date: "2026-03-01", amount: 12.51, description: "Café Central" }, existing), false);
  assert.equal(isDuplicate({ bank_account_id: A, date: "2026-03-01", amount: 12.5, description: "Café" }, existing), false);
  assert.equal(isDuplicate({ bank_account_id: A, date: "2026-03-01", amount: 12.5, description: "Café Central" }, []), false);
});

test("duplicateFlags equals isDuplicate per candidate; amounts compared in cents", () => {
  const candidates = [
    { bank_account_id: A, date: "2026-03-01", amount: 12.5, description: "Café Central" },
    { bank_account_id: A, date: "2026-03-01", amount: 12.49, description: "Café Central" },
  ];
  assert.deepEqual(duplicateFlags(candidates, existing), candidates.map((c) => isDuplicate(c, existing)));
  assert.equal(dedupeKey({ bank_account_id: A, date: "2026-03-01T10:00:00Z", amount: 0.1 + 0.2, description: "x" }), `${A}|2026-03-01|30|x`);
});
