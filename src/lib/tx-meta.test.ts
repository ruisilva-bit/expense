import assert from "node:assert/strict";
import test from "node:test";
import {
  effectiveTransactionMeta,
  metaPresentFilter,
  omitMetaColumns,
  TX_META_SELECT,
  txMetaFallbackEnabled,
} from "./tx-meta";
import { collectTransferIds, resolveTransferSide, transactionImpact } from "./transaction-balance";
import { planTransactionDelete } from "../server/transactions/delete-plan";
import { planTransactionUpdate } from "../server/transactions/update-plan";

const GOAL = "e0000000-0000-4000-8000-000000000001";
const OTHER_GOAL = "e0000000-0000-4000-8000-000000000002";
const TRANSFER = "70000000-0000-4000-8000-000000000001";
const OTHER_TRANSFER = "70000000-0000-4000-8000-000000000002";
const LOAN = "d0000000-0000-4000-8000-000000000001";
const REC = "c0000000-0000-4000-8000-000000000001";
const OTHER_REC = "c0000000-0000-4000-8000-000000000002";

const EMPTY = {
  goalId: null,
  goalMoveType: null,
  goalMove: null,
  transferId: null,
  transferSide: null,
  loanId: null,
  recurringId: null,
  recurringOccurrenceDate: null,
};

test("both null: no metadata (also with no description)", () => {
  assert.deepEqual(effectiveTransactionMeta({ description: "Groceries" }), EMPTY);
  assert.deepEqual(effectiveTransactionMeta({}), EMPTY);
  assert.deepEqual(effectiveTransactionMeta({ description: null, goal_id: null, loan_id: "" }), EMPTY);
});

test("column only (tag already removed from the description)", () => {
  const meta = effectiveTransactionMeta({
    description: "Plain",
    goal_id: GOAL,
    goal_move_type: "allocate",
    transfer_id: TRANSFER,
    transfer_side: "dest",
    loan_id: LOAN,
    recurring_id: REC,
    recurring_occurrence_date: "2026-03-01",
  });
  assert.deepEqual(meta, {
    goalId: GOAL,
    goalMoveType: "allocate",
    goalMove: { goalId: GOAL, moveType: "allocate" },
    transferId: TRANSFER,
    transferSide: "dest",
    loanId: LOAN,
    recurringId: REC,
    recurringOccurrenceDate: "2026-03-01",
  });
});

test("tag only (column not backfilled): same result as the columns", () => {
  const description =
    `Mix [loan:${LOAN}] [transfer:${TRANSFER}:source] [goal:${GOAL}] [goal-move:release] [recurring:${REC}:2026-03-01]`;
  const meta = effectiveTransactionMeta({ description, goal_id: null, transfer_id: null, loan_id: null });
  assert.equal(meta.goalId, GOAL);
  assert.deepEqual(meta.goalMove, { goalId: GOAL, moveType: "release" });
  assert.equal(meta.transferId, TRANSFER);
  assert.equal(meta.transferSide, "source");
  assert.equal(meta.loanId, LOAN);
  assert.equal(meta.recurringId, REC);
  assert.equal(meta.recurringOccurrenceDate, "2026-03-01");
});

test("the column wins over a different tag; each field is independent", () => {
  const meta = effectiveTransactionMeta({
    description: `x [goal:${OTHER_GOAL}] [goal-move:spend] [transfer:${OTHER_TRANSFER}:dest] [recurring:${OTHER_REC}:2026-04-01]`,
    goal_id: GOAL,
    goal_move_type: null, // column null → the tag fills only this field
    transfer_id: TRANSFER,
    transfer_side: "source",
    recurring_id: REC,
    recurring_occurrence_date: null,
  });
  assert.equal(meta.goalId, GOAL);
  assert.equal(meta.goalMoveType, "spend");
  assert.equal(meta.transferId, TRANSFER);
  assert.equal(meta.transferSide, "source");
  assert.equal(meta.recurringId, REC);
  assert.equal(meta.recurringOccurrenceDate, "2026-04-01");
});

test("legacy transfer tag without side keeps side null; unknown column values are ignored", () => {
  assert.equal(effectiveTransactionMeta({ description: `[transfer:${TRANSFER}]` }).transferSide, null);
  const meta = effectiveTransactionMeta({ description: "x", goal_id: GOAL, goal_move_type: "bogus", transfer_side: "middle" });
  assert.equal(meta.goalMove, null);
  assert.equal(meta.transferSide, null);
});

test("malformed tags and impossible dates are not metadata (as the SQL 21 backfill)", () => {
  assert.deepEqual(effectiveTransactionMeta({ description: "[goal:not-a-uuid] [recurring:" + REC + ":2026-02-30]" }), EMPTY);
});

test("omitMetaColumns drops the 7 columns and keeps the rest", () => {
  const out = omitMetaColumns({ id: "t", description: "d", goal_id: GOAL, recurring_id: REC, loan_id: null });
  assert.deepEqual(out, { id: "t", description: "d" });
  assert.equal(TX_META_SELECT.split(",").length, 7);
});

test("fallback flag: on by default, TX_META_FALLBACK=0/false/off turns it off", () => {
  assert.equal(txMetaFallbackEnabled({}), true);
  assert.equal(txMetaFallbackEnabled({ TX_META_FALLBACK: "1" }), true);
  for (const value of ["0", "false", "OFF", " off "]) assert.equal(txMetaFallbackEnabled({ TX_META_FALLBACK: value }), false);
});

test("metaPresentFilter: column, plus the legacy tag while the fallback is on", () => {
  assert.equal(metaPresentFilter("recurring", true), "recurring_id.not.is.null,description.ilike.%[recurring:%");
  assert.equal(metaPresentFilter("transfer", true), "transfer_id.not.is.null,description.ilike.%[transfer:%");
  assert.equal(metaPresentFilter("recurring", false), "recurring_id.not.is.null");
  assert.equal(metaPresentFilter("goal", false), "goal_id.not.is.null");
});

test("plans and balance read the columns first", () => {
  // goal movement known only by columns
  const goalRow = { type: "transfer", description: "Reserva", goal_id: GOAL, goal_move_type: "allocate" as const };
  assert.deepEqual(planTransactionDelete(goalRow), { kind: "goal_move", goalId: GOAL, moveType: "allocate" });
  assert.deepEqual(planTransactionUpdate(goalRow, {}), { kind: "goal_move", goalId: GOAL, moveType: "allocate" });
  assert.deepEqual(planTransactionDelete({ ...goalRow, goal_move_type: "spend" }), { kind: "goal_move", goalId: GOAL, moveType: "spend" });
  // goal_id alone (recurring with goal): not a goal movement
  assert.deepEqual(planTransactionDelete({ type: "expense", description: "x", goal_id: GOAL }), { kind: "normal" });

  // transfer known only by columns
  const trRow = { type: "transfer", description: "Transfer to B", transfer_id: TRANSFER, transfer_side: "source" as const };
  assert.deepEqual(planTransactionDelete(trRow), { kind: "transfer", taggedTransferId: TRANSFER });
  assert.deepEqual(planTransactionUpdate(trRow, {}), { kind: "transfer", taggedTransfer: { id: TRANSFER, side: "source" } });
  assert.deepEqual(collectTransferIds([trRow]), [TRANSFER]);
  assert.equal(resolveTransferSide({ ...trRow, bank_account_id: "a" }, new Map()), "source");

  // balance impact of a goal move known only by the column
  assert.equal(transactionImpact({ type: "transfer", amount: 10, description: "x", bank_account_id: "a", goal_id: GOAL, goal_move_type: "allocate" }, new Map()), -10);
  assert.equal(transactionImpact({ type: "transfer", amount: 10, description: "x", bank_account_id: "a", goal_id: GOAL, goal_move_type: "release" }, new Map()), 10);
});
