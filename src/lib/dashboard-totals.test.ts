import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyDashboardRow,
  parseDashboardTotals,
  rowBasedDashboardTotals,
  type DashboardTotalsRow,
} from "./dashboard-totals";
import type { FinancialTotals } from "./financial-totals";
import { buildTransferLookupMap } from "./transaction-balance";

/*
 * T604 parity fixture. supabase/tests/48_dashboard_totals_test.sql inserts EXACTLY these rows (same ids,
 * amounts, columns, descriptions) and asserts that dashboard_totals_v1 returns the same expected values
 * asserted here for the row-based reference (the pre-T604 dashboard path). Change both together.
 */
const A = "b8000000-0000-0000-0000-0000000000a1";
const B = "b8000000-0000-0000-0000-0000000000a2";
const OTHER = "b8000000-0000-0000-0000-0000000000a3"; // same family, not in the account list
const M1 = "a1000000-0000-0000-0000-000000000001";
const M2 = "a2000000-0000-0000-0000-000000000002";
const TR1 = "e8000000-0000-0000-0000-000000000001"; // transfers row: source A → dest B
const GOAL = "d8000000-0000-0000-0000-000000000001";
const LOAN = "98000000-0000-0000-0000-000000000001";

type FixtureRow = DashboardTotalsRow & { bank_account_id: string; date: string };
const row = (partial: Partial<FixtureRow> & Pick<FixtureRow, "amount" | "type" | "bank_account_id" | "date">): FixtureRow => ({
  description: "t604",
  assigned_to: M1,
  goal_id: null,
  goal_move_type: null,
  transfer_id: null,
  transfer_side: null,
  loan_id: null,
  ...partial,
});

const FIXTURE: FixtureRow[] = [
  /* 1 */ row({ amount: 1000, type: "income", bank_account_id: A, date: "2026-03-05" }),
  /* 2 */ row({ amount: 200.1, type: "expense", bank_account_id: A, date: "2026-03-10" }),
  /* 3 */ row({ amount: 50, type: "expense", bank_account_id: B, date: "2026-04-02", description: `t604 [members:${M2}]` }),
  /* 4 */ row({ amount: 100, type: "transfer", bank_account_id: A, date: "2026-03-15", transfer_id: TR1, transfer_side: "source" }),
  /* 5 */ row({ amount: 100, type: "transfer", bank_account_id: B, date: "2026-03-15", description: `t604 [transfer:${TR1}:dest]` }),
  /* 6 */ row({ amount: 30, type: "transfer", bank_account_id: A, date: "2026-04-01", transfer_id: TR1 }),
  /* 7 */ row({ amount: 40, type: "transfer", bank_account_id: B, date: "2026-04-01", description: "t604 Transfer from A" }),
  /* 8 */ row({ amount: 25, type: "transfer", bank_account_id: A, date: "2026-04-03", goal_id: GOAL, goal_move_type: "allocate" }),
  /* 9 */ row({ amount: 15, type: "expense", bank_account_id: A, date: "2026-04-04", description: `t604 [goal:${GOAL}] [goal-move:release]` }),
  /* 10 */ row({ amount: 12, type: "income", bank_account_id: A, date: "2026-04-05", goal_id: GOAL, goal_move_type: "spend" }),
  /* 11 */ row({ amount: 7, type: "transfer", bank_account_id: A, date: "2026-04-06", goal_move_type: "allocate" }),
  /* 12 */ row({ amount: 9, type: "transfer", bank_account_id: A, date: "2026-04-07", transfer_side: "dest", description: "t604 transfer to B" }),
  /* 13 */ row({ amount: 999, type: "expense", bank_account_id: A, date: "2026-02-28" }),
  /* 14 */ row({ amount: 999, type: "expense", bank_account_id: OTHER, date: "2026-03-10" }),
  /* 15 */ row({ amount: 300, type: "expense", bank_account_id: A, date: "2026-03-20", loan_id: LOAN, description: `t604 [loan:${LOAN}]` }),
  /* 16 */ row({ amount: 5, type: "expense", bank_account_id: B, date: "2026-03-25", assigned_to: null }),
  /* 17 */ row({ amount: 60, type: "income", bank_account_id: B, date: "2026-04-10", assigned_to: null, description: `t604 [members:${M1}, ${M2}]` }),
  /* 18 */ row({ amount: 999, type: "income", bank_account_id: A, date: "2026-05-01" }),
];

const transferById = buildTransferLookupMap([{ id: TR1, source_account_id: A, dest_account_id: B }]);

/** What the /api/dashboard query selects: account list + inclusive date range (family is implicit). */
const query = (rows: FixtureRow[], accountIds: string[], from: string, to: string) =>
  rows.filter((r) => accountIds.includes(r.bank_account_id) && r.date >= from && r.date <= to);

const round = (totals: FinancialTotals): FinancialTotals =>
  Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Math.round(value * 100) / 100])) as FinancialTotals;

const totals = (t: Partial<FinancialTotals>): FinancialTotals => ({
  income: 0,
  spent: 0,
  accountTransferOut: 0,
  accountTransferIn: 0,
  goalTransferOut: 0,
  goalTransferIn: 0,
  ...t,
});

test("classification: goal moves, transfer sides from type / metadata / transfers row / description", () => {
  const c = (r: FixtureRow) => classifyDashboardRow(r, transferById);
  assert.deepEqual(c(FIXTURE[3]), { type: "transfer", transfer_side: "source", goal_move_type: null });
  assert.deepEqual(c(FIXTURE[4]), { type: "transfer", transfer_side: "dest", goal_move_type: null });
  assert.deepEqual(c(FIXTURE[5]), { type: "transfer", transfer_side: "source", goal_move_type: null }, "transfers row");
  assert.deepEqual(c(FIXTURE[6]), { type: "transfer", transfer_side: "dest", goal_move_type: null }, "description");
  assert.deepEqual(c(FIXTURE[7]), { type: "transfer", transfer_side: null, goal_move_type: "allocate" });
  assert.deepEqual(c(FIXTURE[8]), { type: "transfer", transfer_side: null, goal_move_type: "release" }, "goal tags");
  assert.deepEqual(c(FIXTURE[9]), { type: "income", transfer_side: null, goal_move_type: "spend" });
  assert.deepEqual(c(FIXTURE[10]), { type: "transfer", transfer_side: null, goal_move_type: null }, "move type without goal id");
  assert.deepEqual(c(FIXTURE[11]), { type: "transfer", transfer_side: "source", goal_move_type: null }, "side column without transfer id");
  assert.equal(classifyDashboardRow({ ...FIXTURE[0], type: "transfer_in" }, transferById).transfer_side, "dest");
  assert.equal(classifyDashboardRow({ ...FIXTURE[0], type: "transfer_out" }, transferById).transfer_side, "source");
});

test("period totals (all members) — same values as 48_dashboard_totals_test.sql", () => {
  const rows = query(FIXTURE, [A, B], "2026-03-01", "2026-04-30");
  assert.deepEqual(
    round(rowBasedDashboardTotals(rows, { transferById })),
    totals({ income: 1060, spent: 567.1, accountTransferOut: 139, accountTransferIn: 140, goalTransferOut: 25, goalTransferIn: 15 })
  );
});

test("member filter: [members:] tag wins over assigned_to; untagged rows use assigned_to", () => {
  const rows = query(FIXTURE, [A, B], "2026-03-01", "2026-04-30");
  assert.deepEqual(round(rowBasedDashboardTotals(rows, { transferById, memberIds: [M2] })), totals({ income: 60, spent: 50 }));
  assert.deepEqual(
    round(rowBasedDashboardTotals(rows, { transferById, memberIds: [M1] })),
    totals({ income: 1060, spent: 512.1, accountTransferOut: 139, accountTransferIn: 140, goalTransferOut: 25, goalTransferIn: 15 })
  );
});

test("per month and account subset", () => {
  const march = query(FIXTURE, [A, B], "2026-03-01", "2026-03-31");
  assert.deepEqual(
    round(rowBasedDashboardTotals(march, { transferById })),
    totals({ income: 1000, spent: 505.1, accountTransferOut: 100, accountTransferIn: 100 })
  );
  const april = query(FIXTURE, [A, B], "2026-04-01", "2026-04-30");
  assert.deepEqual(
    round(rowBasedDashboardTotals(april, { transferById })),
    totals({ income: 60, spent: 62, accountTransferOut: 39, accountTransferIn: 40, goalTransferOut: 25, goalTransferIn: 15 })
  );
  const onlyB = query(FIXTURE, [B], "2026-03-01", "2026-04-30");
  assert.deepEqual(round(rowBasedDashboardTotals(onlyB, { transferById })), totals({ income: 60, spent: 55, accountTransferIn: 140 }));
});

test("more than 1000 rows: the full sum differs from the old first-1000 truncation", () => {
  const bulk: FixtureRow[] = Array.from({ length: 2500 }, (_, i) =>
    row({ amount: 1.25, type: "expense", bank_account_id: A, date: `2026-07-${String((i % 28) + 1).padStart(2, "0")}` })
  );
  assert.equal(rowBasedDashboardTotals(bulk, { transferById }).spent, 3125);
  assert.equal(rowBasedDashboardTotals(bulk.slice(0, 1000), { transferById }).spent, 1250);
});

test("parseDashboardTotals maps the jsonb of dashboard_totals_v1", () => {
  assert.equal(parseDashboardTotals(null), null);
  assert.equal(parseDashboardTotals([]), null);
  assert.equal(parseDashboardTotals({ by_month: [] }), null);
  assert.deepEqual(
    parseDashboardTotals({
      income: 1060,
      spent: "567.10",
      account_transfer_out: 139,
      account_transfer_in: 140,
      goal_transfer_out: 25,
      goal_transfer_in: 15,
      by_month: [{ month: "2026-03-01", income: 1000, spent: 505.1, account_transfer_out: 100, account_transfer_in: 100, goal_transfer_out: 0, goal_transfer_in: 0 }],
    }),
    {
      income: 1060,
      spent: 567.1,
      accountTransferOut: 139,
      accountTransferIn: 140,
      goalTransferOut: 25,
      goalTransferIn: 15,
      byMonth: [{ month: "2026-03-01", ...totals({ income: 1000, spent: 505.1, accountTransferOut: 100, accountTransferIn: 100 }) }],
    }
  );
});
