import test from "node:test";
import assert from "node:assert/strict";

import { buildTransferLookupMap, collectTransferIds, transactionImpact } from "./transaction-balance";

test("collectTransferIds deduplicates tagged transfer rows", () => {
  const ids = collectTransferIds([
    {
      type: "transfer",
      description: "Transfer to savings [transfer:11111111-1111-1111-1111-111111111111:source]",
    },
    {
      type: "transfer_in",
      description: "Transfer from checking [transfer:11111111-1111-1111-1111-111111111111:dest]",
    },
    {
      type: "expense",
      description: "Groceries",
    },
  ]);

  assert.deepEqual(ids, ["11111111-1111-1111-1111-111111111111"]);
});

test("transactionImpact signs each kind of row by its effect on its account", () => {
  const transferById = buildTransferLookupMap([
    { id: "11111111-1111-1111-1111-111111111111", source_account_id: "checking", dest_account_id: "savings" },
  ]);
  const impact = (row: Parameters<typeof transactionImpact>[0]) => transactionImpact(row, transferById);
  assert.equal(impact({ bank_account_id: "checking", amount: 100, type: "income", description: "Salary" }), 100);
  assert.equal(impact({ bank_account_id: "checking", amount: 25, type: "expense", description: "Groceries" }), -25);
  assert.equal(
    impact({ bank_account_id: "checking", amount: 50, type: "transfer_out", description: "[transfer:11111111-1111-1111-1111-111111111111:source]" }),
    -50
  );
  assert.equal(
    impact({ bank_account_id: "savings", amount: 50, type: "transfer", description: "[transfer:11111111-1111-1111-1111-111111111111]" }),
    50
  );
  assert.equal(
    impact({ bank_account_id: "checking", amount: 40, type: "transfer", description: "[goal:22222222-2222-2222-2222-222222222222] [goal-move:release]" }),
    40
  );
  assert.equal(
    impact({ bank_account_id: "savings", amount: 20, type: "transfer", description: "[goal:33333333-3333-3333-3333-333333333333] [goal-move:allocate]" }),
    -20
  );
});
