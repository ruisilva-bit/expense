/**
 * T402: dual write of transaction metadata — the SQL 21 columns AND the description tags.
 *
 * buildTransactionMeta appends the system tags for the metadata it is given and returns the
 * columns to write next to the description, so that column and tag never diverge:
 *   - kinds given in `meta` → tag appended (old tags of that kind replaced) and column = given id;
 *   - other kinds → column read from a tag already present in the description (e.g. a recurring
 *     rule whose description carries [loan:…]), first match wins as String.match / SQL 21 backfill.
 *
 * The RPCs (create/update/delete_transaction_v1, apply_goal_movement_v1) fill the columns in SQL
 * (supabase/sql/21b_rpc_dual_write.sql); this helper is for the inserts still done in TypeScript.
 * supabase/functions/recurring-runner/index.ts (Deno) keeps an inline copy of the parsing part.
 *
 * Pure (no "server-only") so it can be unit tested.
 */
import { stripGoalTags, type GoalMoveType } from "../../lib/goal-moves";
import { formatLoanTag, formatTransferTag, type TransferSide } from "./payload";

export type TransactionMeta = {
  loanId?: string | null;
  transfer?: { transferId: string; side: TransferSide } | null;
  goal?: { goalId: string; moveType: GoalMoveType } | null;
  recurring?: { recurringId: string; occurrenceDate: string } | null;
};

export type TransactionMetaColumns = {
  goal_id: string | null;
  goal_move_type: GoalMoveType | null;
  transfer_id: string | null;
  transfer_side: TransferSide | null;
  loan_id: string | null;
  recurring_id: string | null;
  recurring_occurrence_date: string | null;
};

// Same shapes as the SQL 21 backfill: strict UUID, so a value never fails the uuid cast.
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const GOAL_TAG = new RegExp(`\\[goal:(${UUID})\\]`);
const GOAL_MOVE_TAG = /\[goal-move:(allocate|release|spend)\]/;
const TRANSFER_TAG = new RegExp(`\\[transfer:(${UUID})(?::(source|dest))?\\]`);
const LOAN_TAG = new RegExp(`\\[loan:(${UUID})\\]`);
const RECURRING_TAG = new RegExp(`\\[recurring:(${UUID}):(\\d{4}-\\d{2}-\\d{2})\\]`);

// Strip patterns of the code that wrote these tags until now (update-plan.ts, recurring route).
const LOAN_TAG_STRIP = /\s*\[loan:[0-9a-fA-F-]{36}\]\s*/g;
const TRANSFER_TAG_STRIP = /\s*\[transfer:[0-9a-fA-F-]{36}(?::(?:source|dest))?\]\s*/g;
/** Only a trailing tag, exactly as withRecurringTag did. */
const RECURRING_TAG_TRAILING = /\s*\[recurring:([0-9a-fA-F-]{36}):(\d{4}-\d{2}-\d{2})\]\s*$/;

export const formatGoalTags = (goalId: string, moveType: GoalMoveType) => `[goal:${goalId}] [goal-move:${moveType}]`;
export const formatRecurringTag = (recurringId: string, occurrenceDate: string) =>
  `[recurring:${recurringId}:${occurrenceDate}]`;

/** A real calendar date (2026-02-30 is not), as the SQL 21 backfill requires. */
const isCalendarDate = (value: string) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

/** Columns implied by the tags of a stored description (first match of each kind). */
export function metaColumnsFromDescription(description: string | null | undefined): TransactionMetaColumns {
  const text = description ?? "";
  const goal = text.match(GOAL_TAG);
  const move = text.match(GOAL_MOVE_TAG);
  const transfer = text.match(TRANSFER_TAG);
  const loan = text.match(LOAN_TAG);
  const recurring = text.match(RECURRING_TAG);
  const recurringOk = Boolean(recurring && isCalendarDate(recurring[2]));
  return {
    goal_id: goal?.[1] ?? null,
    goal_move_type: (move?.[1] as GoalMoveType | undefined) ?? null,
    transfer_id: transfer?.[1] ?? null,
    transfer_side: (transfer?.[2] as TransferSide | undefined) ?? null,
    loan_id: loan?.[1] ?? null,
    recurring_id: recurringOk ? recurring![1] : null,
    recurring_occurrence_date: recurringOk ? recurring![2] : null,
  };
}

export function buildTransactionMeta(
  description: string | null | undefined,
  meta: TransactionMeta
): { description: string; columns: TransactionMetaColumns } {
  let base = description ?? "";
  let collapse = false;
  if (meta.loanId) {
    base = base.replace(LOAN_TAG_STRIP, " ");
    collapse = true;
  }
  if (meta.transfer) {
    base = base.replace(TRANSFER_TAG_STRIP, " ");
    collapse = true;
  }
  if (meta.goal) {
    base = stripGoalTags(base) ?? "";
    collapse = true;
  }
  if (meta.recurring) base = base.replace(RECURRING_TAG_TRAILING, "");
  base = collapse ? base.replace(/\s+/g, " ").trim() : base.trim();

  const tags = [
    meta.loanId ? formatLoanTag(meta.loanId) : null,
    meta.transfer ? formatTransferTag(meta.transfer.transferId, meta.transfer.side) : null,
    meta.goal ? formatGoalTags(meta.goal.goalId, meta.goal.moveType) : null,
    meta.recurring ? formatRecurringTag(meta.recurring.recurringId, meta.recurring.occurrenceDate) : null,
  ];
  const finalDescription = [base, ...tags].filter(Boolean).join(" ");

  const columns = metaColumnsFromDescription(finalDescription);
  if (meta.loanId) columns.loan_id = meta.loanId;
  if (meta.transfer) {
    columns.transfer_id = meta.transfer.transferId;
    columns.transfer_side = meta.transfer.side;
  }
  if (meta.goal) {
    columns.goal_id = meta.goal.goalId;
    columns.goal_move_type = meta.goal.moveType;
  }
  if (meta.recurring) {
    columns.recurring_id = meta.recurring.recurringId;
    columns.recurring_occurrence_date = meta.recurring.occurrenceDate;
  }
  return { description: finalDescription, columns };
}
