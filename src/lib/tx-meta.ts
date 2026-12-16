/**
 * T403: effective metadata of a stored transaction row — the SQL 21 COLUMNS first, the description
 * TAGS only when the column is NULL (rows not yet backfilled, or written by code that predates T402).
 *
 * Pure (no "server-only", no I/O) so it is shared by the API routes, the server helpers and the tests.
 * The tag regexes are the ones of the SQL 21 backfill (strict UUID, real calendar date), so a value
 * read from a tag is exactly the value the backfill would have written to the column.
 *
 * Rule (same as the SQL functions): per field, `coalesce(column, tag)`. A column always wins, even
 * if the tag names something else (they only diverge through a bug; the column is the source of
 * truth from T402 on).
 */
import type { GoalMoveType } from "./goal-moves";

export type TransferSide = "source" | "dest";

/** The 7 SQL 21 columns of `transactions`, as selected from the table. */
export type TransactionMetaColumns = {
  goal_id: string | null;
  goal_move_type: GoalMoveType | null;
  transfer_id: string | null;
  transfer_side: TransferSide | null;
  loan_id: string | null;
  recurring_id: string | null;
  recurring_occurrence_date: string | null;
};

/** Column list to append to the `select(...)` of every read that needs the metadata. */
export const TX_META_SELECT =
  "goal_id,goal_move_type,transfer_id,transfer_side,loan_id,recurring_id,recurring_occurrence_date";

/** A row as read from the table: the description and (optionally — old selects) the columns. */
export type TransactionMetaSource = {
  description?: string | null;
  goal_id?: string | null;
  goal_move_type?: string | null;
  transfer_id?: string | null;
  transfer_side?: string | null;
  loan_id?: string | null;
  recurring_id?: string | null;
  recurring_occurrence_date?: string | null;
};

export type EffectiveTransactionMeta = {
  goalId: string | null;
  goalMoveType: GoalMoveType | null;
  /** goalId + goalMoveType, both present (what a goal movement is); null otherwise. */
  goalMove: { goalId: string; moveType: GoalMoveType } | null;
  transferId: string | null;
  transferSide: TransferSide | null;
  loanId: string | null;
  recurringId: string | null;
  recurringOccurrenceDate: string | null;
};

// Same shapes as the SQL 21 backfill: strict UUID, so a value never fails the uuid cast.
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const GOAL_TAG = new RegExp(`\\[goal:(${UUID})\\]`);
const GOAL_MOVE_TAG = /\[goal-move:(allocate|release|spend)\]/;
const TRANSFER_TAG = new RegExp(`\\[transfer:(${UUID})(?::(source|dest))?\\]`);
const LOAN_TAG = new RegExp(`\\[loan:(${UUID})\\]`);
const RECURRING_TAG = new RegExp(`\\[recurring:(${UUID}):(\\d{4}-\\d{2}-\\d{2})\\]`);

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

const asMoveType = (value: string | null | undefined): GoalMoveType | null =>
  value === "allocate" || value === "release" || value === "spend" ? value : null;
const asSide = (value: string | null | undefined): TransferSide | null =>
  value === "source" || value === "dest" ? value : null;
const text = (value: string | null | undefined) => (typeof value === "string" && value ? value : null);

/** The single place that answers "which goal / transfer / loan / recurring rule is this row linked to". */
export function effectiveTransactionMeta(row: TransactionMetaSource): EffectiveTransactionMeta {
  const tag = metaColumnsFromDescription(row.description);
  const goalId = text(row.goal_id) ?? tag.goal_id;
  const goalMoveType = asMoveType(row.goal_move_type) ?? tag.goal_move_type;
  return {
    goalId,
    goalMoveType,
    goalMove: goalId && goalMoveType ? { goalId, moveType: goalMoveType } : null,
    transferId: text(row.transfer_id) ?? tag.transfer_id,
    transferSide: asSide(row.transfer_side) ?? tag.transfer_side,
    loanId: text(row.loan_id) ?? tag.loan_id,
    recurringId: text(row.recurring_id) ?? tag.recurring_id,
    recurringOccurrenceDate: text(row.recurring_occurrence_date) ?? tag.recurring_occurrence_date,
  };
}

/** The row without the 7 metadata columns (API responses keep the shape they had before the columns). */
export function omitMetaColumns<T extends TransactionMetaSource>(row: T): Omit<T, keyof TransactionMetaColumns> {
  const copy: Record<string, unknown> = { ...row };
  for (const key of META_COLUMN_KEYS) delete copy[key];
  return copy as Omit<T, keyof TransactionMetaColumns>;
}
const META_COLUMN_KEYS: Array<keyof TransactionMetaColumns> = [
  "goal_id",
  "goal_move_type",
  "transfer_id",
  "transfer_side",
  "loan_id",
  "recurring_id",
  "recurring_occurrence_date",
];

/**
 * Feature flag of T403: while the SQL 21 backfill is not validated (CP3), queries on a metadata
 * kind also match the legacy description tag. On by default; TX_META_FALLBACK=0 (or "false"/"off")
 * turns the fallback off. Removing the flag is a later PR (after CP3).
 */
export const txMetaFallbackEnabled = (env: Record<string, string | undefined> = process.env) => {
  const value = (env.TX_META_FALLBACK ?? "").trim().toLowerCase();
  return !(value === "0" || value === "false" || value === "off");
};

export type TxMetaKind = "transfer" | "recurring" | "goal" | "loan";
const KIND_COLUMN: Record<TxMetaKind, string> = {
  transfer: "transfer_id",
  recurring: "recurring_id",
  goal: "goal_id",
  loan: "loan_id",
};

/**
 * PostgREST `.or(...)` expression selecting the rows that carry the metadata kind: the column is
 * set, or (fallback on) the legacy tag is in the description. `ilike` with the `%` wildcard.
 */
export const metaPresentFilter = (kind: TxMetaKind, fallback = txMetaFallbackEnabled()) => {
  const column = `${KIND_COLUMN[kind]}.not.is.null`;
  return fallback ? `${column},description.ilike.%[${kind}:%` : column;
};
