import assert from "node:assert/strict";
import test from "node:test";
import { withGoalMoveTags } from "../../lib/goal-moves";
import { buildTransactionMeta, metaColumnsFromDescription, type TransactionMetaColumns } from "./meta";

const GOAL = "e0000000-0000-4000-8000-000000000001";
const TRANSFER = "70000000-0000-4000-8000-000000000001";
const LOAN = "d0000000-0000-4000-8000-000000000001";
const OTHER_LOAN = "d0000000-0000-4000-8000-000000000009";
const REC = "c0000000-0000-4000-8000-000000000001";
const MEMBER = "a1000000-0000-4000-8000-000000000001";

const NONE: TransactionMetaColumns = {
  goal_id: null,
  goal_move_type: null,
  transfer_id: null,
  transfer_side: null,
  loan_id: null,
  recurring_id: null,
  recurring_occurrence_date: null,
};

// Old withRecurringTag (api/recurring-transactions/route.ts and the Edge runner), for comparison.
const oldWithRecurringTag = (description: string | null, recurringId: string, occurrenceDate: string) => {
  const clean = (description ?? "").replace(/\s*\[recurring:([0-9a-fA-F-]{36}):(\d{4}-\d{2}-\d{2})\]\s*$/, "").trim();
  const tag = `[recurring:${recurringId}:${occurrenceDate}]`;
  return clean ? `${clean} ${tag}` : tag;
};

test("no metadata: description trimmed, every column null", () => {
  assert.deepEqual(buildTransactionMeta("  Café  ", {}), { description: "Café", columns: NONE });
  assert.deepEqual(buildTransactionMeta(null, {}), { description: "", columns: NONE });
});

test("loan: [loan:] tag appended and loan_id, other loan tags replaced", () => {
  const meta = buildTransactionMeta(`Prestação [members:${MEMBER}] [loan:${OTHER_LOAN}]`, { loanId: LOAN });
  assert.equal(meta.description, `Prestação [members:${MEMBER}] [loan:${LOAN}]`);
  assert.deepEqual(meta.columns, { ...NONE, loan_id: LOAN });
});

test("transfer: tag with side and transfer_id/transfer_side", () => {
  for (const side of ["source", "dest"] as const) {
    const meta = buildTransactionMeta("Transfer to B", { transfer: { transferId: TRANSFER, side } });
    assert.equal(meta.description, `Transfer to B [transfer:${TRANSFER}:${side}]`);
    assert.deepEqual(meta.columns, { ...NONE, transfer_id: TRANSFER, transfer_side: side });
  }
});

test("goal movement: same description as withGoalMoveTags, goal_id/goal_move_type", () => {
  for (const moveType of ["allocate", "release", "spend"] as const) {
    const input = `Férias  [goal:${GOAL}] x [goal-move:release]`;
    const meta = buildTransactionMeta(input, { goal: { goalId: GOAL, moveType } });
    assert.equal(meta.description, withGoalMoveTags(input, GOAL, moveType));
    assert.deepEqual(meta.columns, { ...NONE, goal_id: GOAL, goal_move_type: moveType });
  }
});

test("goal spend with a loan: loan tag before the goal tags (as SQL 14)", () => {
  const meta = buildTransactionMeta("Prestação", { loanId: LOAN, goal: { goalId: GOAL, moveType: "spend" } });
  assert.equal(meta.description, `Prestação [loan:${LOAN}] [goal:${GOAL}] [goal-move:spend]`);
  assert.deepEqual(meta.columns, { ...NONE, goal_id: GOAL, goal_move_type: "spend", loan_id: LOAN });
});

test("recurring: same description as the old withRecurringTag, recurring_id/date", () => {
  const cases = [
    null,
    "",
    "Renda",
    `Renda  [recurring:${REC}:2026-01-01]`,
    `Renda [recurring:${REC}:2026-01-01] meio`,
    `  Renda   [members:${MEMBER}]  `,
  ];
  for (const description of cases) {
    const meta = buildTransactionMeta(description, { recurring: { recurringId: REC, occurrenceDate: "2026-02-01" } });
    assert.equal(meta.description, oldWithRecurringTag(description, REC, "2026-02-01"));
    assert.equal(meta.columns.recurring_id, REC);
    assert.equal(meta.columns.recurring_occurrence_date, "2026-02-01");
  }
});

test("recurring rule carrying [loan:]/[goal:] tags: those columns follow the inherited tags", () => {
  const meta = buildTransactionMeta(`Renda [loan:${LOAN}] [goal:${GOAL}]`, {
    recurring: { recurringId: REC, occurrenceDate: "2026-02-01" },
  });
  assert.equal(meta.description, `Renda [loan:${LOAN}] [goal:${GOAL}] [recurring:${REC}:2026-02-01]`);
  assert.deepEqual(meta.columns, {
    ...NONE,
    loan_id: LOAN,
    goal_id: GOAL,
    recurring_id: REC,
    recurring_occurrence_date: "2026-02-01",
  });
});

test("coherence: columns always equal the tags parsed back from the description", () => {
  const metas = [
    { loanId: LOAN },
    { transfer: { transferId: TRANSFER, side: "dest" as const } },
    { goal: { goalId: GOAL, moveType: "allocate" as const } },
    { recurring: { recurringId: REC, occurrenceDate: "2026-12-31" } },
    { loanId: LOAN, goal: { goalId: GOAL, moveType: "spend" as const } },
  ];
  for (const meta of metas) {
    const built = buildTransactionMeta(`texto [loan:${OTHER_LOAN}]`, meta);
    const parsed = metaColumnsFromDescription(built.description);
    assert.deepEqual(built.columns, parsed);
    assert.equal(parsed.loan_id, meta.loanId ?? OTHER_LOAN);
  }
});

test("metaColumnsFromDescription: same rules as the SQL 21 backfill", () => {
  assert.deepEqual(metaColumnsFromDescription(null), NONE);
  // legacy transfer tag without side
  assert.deepEqual(metaColumnsFromDescription(`x [transfer:${TRANSFER}]`), { ...NONE, transfer_id: TRANSFER });
  // impossible date → no recurring columns at all
  assert.deepEqual(metaColumnsFromDescription(`x [recurring:${REC}:2026-02-30]`), NONE);
  // malformed uuid (36 chars, wrong shape) → ignored
  assert.deepEqual(metaColumnsFromDescription("[loan:------------------------------------]"), NONE);
  // first match wins
  assert.equal(metaColumnsFromDescription(`[loan:${LOAN}] [loan:${OTHER_LOAN}]`).loan_id, LOAN);
});
