import assert from "node:assert/strict";
import test from "node:test";
import type { CloseAccountRule } from "./monthly-close";
import {
  addMonths,
  analysisSeries,
  incomeMonthOf,
  incomeLoadEnd,
  keepUpToMonthEnd,
  sharesOf,
  isBudgetSpendingRow,
  isSavingsPaidRow,
  isSpendingRow,
  spendingRowsOf,
  summarizeMonth,
  type DashboardTxRow,
} from "./dashboard-month";

const accounts: CloseAccountRule[] = [
  { accountId: "conj", ownerMemberId: null, name: "Conjunta", fixedCents: 65000 },
  { accountId: "a-rui", ownerMemberId: "rui", name: "Rui", fixedCents: 15000 },
  { accountId: "a-jes", ownerMemberId: "jes", name: "Jéssica", fixedCents: 15000 },
];

let seq = 0;
const row = (over: Partial<DashboardTxRow>): DashboardTxRow => ({
  id: `t${++seq}`,
  amount: 10,
  type: "expense",
  date: "2026-12-05",
  reference_month: null,
  bank_account_id: "conj",
  assigned_to: null,
  member_name: null,
  category_id: "super",
  category_name: "Supermercado",
  category_color: "#0f8b7e",
  description: null,
  ...over,
});

test("spending excludes transfers, goal allocate and release; goal spend is paid with savings, not the fixed budget", () => {
  const rows = [
    row({ amount: 100 }),
    row({ amount: 50, type: "transfer", transfer_id: "11111111-1111-4111-8111-111111111111", transfer_side: "source" }),
    row({ amount: 40, type: "transfer_out" }),
    row({ amount: 30, type: "expense", goal_id: "g1", goal_move_type: "allocate" }),
    row({ amount: 20, type: "transfer", goal_id: "g1", goal_move_type: "release" }),
    row({ amount: 7, type: "expense", goal_id: "g1", goal_move_type: "spend" }),
    row({ amount: null }),
    row({ amount: "abc" }),
  ];
  const s = summarizeMonth(rows, accounts, "2026-12-01", "conj");
  assert.equal(s.spentCents, 10000);
  assert.equal(s.savingsPaidCents, 700);
  assert.equal(isSpendingRow(rows[1]), false);
  assert.equal(isSpendingRow(rows[3]), false);
  assert.equal(isSpendingRow(rows[5]), true);
  assert.equal(isSavingsPaidRow(rows[5]), true);
  assert.equal(isBudgetSpendingRow(rows[5]), false);
  assert.equal(isBudgetSpendingRow(rows[0]), true);
  assert.equal(isSavingsPaidRow(rows[0]), false);
  assert.equal(isSavingsPaidRow(rows[3]), false);
});

test("legacy tag-only goal allocate is not spending", () => {
  const r = row({ amount: 30, description: "Reserva [goal:11111111-1111-4111-8111-111111111111] [goal-move:allocate]" });
  assert.equal(isSpendingRow(r), false);
});

test("spending counts by the expense date inside the calendar month", () => {
  const rows = [row({ date: "2026-11-30", amount: 99 }), row({ date: "2026-12-01", amount: 1 }), row({ date: "2027-01-01", amount: 5 })];
  assert.equal(summarizeMonth(rows, accounts, "2026-12-01", "conj").spentCents, 100);
});

test("an income on 2026-11-27 with reference_month 2026-12-01 counts for December, not November", () => {
  const rows = [
    row({
      type: "income",
      amount: 1606.21,
      date: "2026-11-27",
      reference_month: "2026-12-01",
      assigned_to: "rui",
      member_name: "Rui",
      category_id: "sal",
      category_name: "Salário",
    }),
    row({
      type: "income",
      amount: 142.6,
      date: "2026-11-28",
      reference_month: "2026-12-01",
      assigned_to: "rui",
      member_name: "Rui",
      category_id: "sub",
      category_name: "Subsídio de alimentação",
    }),
    row({ type: "income", amount: 12, date: "2026-12-03", assigned_to: "rui", member_name: "Rui", category_name: "Reembolso" }),
  ];
  const dec = summarizeMonth(rows, accounts, "2026-12-01", "conj");
  assert.deepEqual(dec.incomeByMember, [
    { memberId: "rui", name: "Rui", salaryCents: 160621, allowanceCents: 14260, otherCents: 1200 },
  ]);
  const nov = summarizeMonth(rows, accounts, "2026-11-01", "conj");
  assert.deepEqual(nov.incomeByMember, []);
  assert.equal(incomeMonthOf({ date: "2026-11-27", reference_month: "2026-11-01" }), "2026-11-01");
});

test("incomeMonthOf without reference_month: day >= 20 belongs to the next month (same rule as SQL 27)", () => {
  assert.equal(incomeMonthOf({ date: "2026-11-27", reference_month: null }), "2026-12-01");
  assert.equal(incomeMonthOf({ date: "2026-11-20", reference_month: null }), "2026-12-01");
  assert.equal(incomeMonthOf({ date: "2026-11-19", reference_month: null }), "2026-11-01");
  assert.equal(incomeMonthOf({ date: "2026-12-31", reference_month: null }), "2027-01-01");
  assert.equal(incomeMonthOf({ date: null, reference_month: null }), null);
  const late = row({ type: "income", amount: 1500, date: "2026-11-27", assigned_to: "rui", member_name: "Rui", category_name: "Salário" });
  assert.deepEqual(summarizeMonth([late], accounts, "2026-11-01", "conj").incomeByMember, []);
  assert.equal(summarizeMonth([late], accounts, "2026-12-01", "conj").incomeByMember[0]?.salaryCents, 150000);
});

test("availableCents = fixed - spent, and can go negative", () => {
  const ok = summarizeMonth([row({ amount: 380 })], accounts, "2026-12-01", "conj");
  assert.equal(ok.fixedCents, 65000);
  assert.equal(ok.availableCents, 27000);
  const over = summarizeMonth([row({ amount: 200, bank_account_id: "a-rui" })], accounts, "2026-12-01", "a-rui");
  assert.equal(over.fixedCents, 15000);
  assert.equal(over.spentCents, 20000);
  assert.equal(over.availableCents, -5000);
});

test("scope filters spending by account; all sums every account", () => {
  const rows = [row({ amount: 10 }), row({ amount: 20, bank_account_id: "a-rui" }), row({ amount: 40, bank_account_id: "archived" })];
  assert.equal(summarizeMonth(rows, accounts, "2026-12-01", "conj").spentCents, 1000);
  assert.equal(summarizeMonth(rows, accounts, "2026-12-01", "a-rui").spentCents, 2000);
  const all = summarizeMonth(rows, accounts, "2026-12-01", "all");
  assert.equal(all.spentCents, 3000);
  assert.equal(all.fixedCents, 95000);
});

test("perAccount is empty outside all and filled for all", () => {
  const rows = [row({ amount: 380 }), row({ amount: 90, bank_account_id: "a-rui" })];
  assert.deepEqual(summarizeMonth(rows, accounts, "2026-12-01", "conj").perAccount, []);
  assert.deepEqual(summarizeMonth(rows, accounts, "2026-12-01", "a-rui").perAccount, []);
  assert.deepEqual(summarizeMonth(rows, accounts, "2026-12-01", "all").perAccount, [
    { accountId: "conj", name: "Conjunta", fixedCents: 65000, spentCents: 38000, availableCents: 27000 },
    { accountId: "a-rui", name: "Rui", fixedCents: 15000, spentCents: 9000, availableCents: 6000 },
    { accountId: "a-jes", name: "Jéssica", fixedCents: 15000, spentCents: 0, availableCents: 15000 },
  ]);
});

test("byCategory is sorted by amount and share adds up to 100", () => {
  const rows = [
    row({ amount: 1, category_id: "a", category_name: "A" }),
    row({ amount: 1, category_id: "b", category_name: "B" }),
    row({ amount: 1, category_id: "c", category_name: "C", category_color: null }),
    row({ amount: 2, category_id: null, category_name: null }),
  ];
  const s = summarizeMonth(rows, accounts, "2026-12-01", "conj");
  assert.equal(s.byCategory[0].categoryId, null);
  assert.equal(s.byCategory[0].name, "Sem categoria");
  assert.equal(s.byCategory[0].cents, 200);
  const total = s.byCategory.reduce((sum, c) => sum + c.share, 0);
  assert.ok(Math.abs(total - 100) <= 1, `share total ${total}`);
  assert.equal(s.byCategory.find((c) => c.categoryId === "c")?.color, null);
});

test("no spending gives an empty category list (no division by zero)", () => {
  const s = summarizeMonth([], accounts, "2026-12-01", "conj");
  assert.deepEqual(s.byCategory, []);
  assert.equal(s.spentCents, 0);
  assert.equal(s.availableCents, 65000);
});

test("addMonths walks across years", () => {
  assert.equal(addMonths("2026-12-01", 1), "2027-01-01");
  assert.equal(addMonths("2026-01-01", -1), "2025-12-01");
  assert.equal(addMonths("2026-12-01", -11), "2026-01-01");
});

test("analysisSeries groups spending per account and income per member by month and year", () => {
  const rows = [
    row({ amount: 10, date: "2026-11-03" }),
    row({ amount: 5, date: "2026-12-03", bank_account_id: "a-rui" }),
    row({ amount: 4, date: "2026-12-04", bank_account_id: "archived" }),
    row({ type: "income", amount: 100, date: "2026-11-27", reference_month: "2026-12-01", assigned_to: "rui" }),
  ];
  const months = analysisSeries(rows, accounts, ["2026-11-01", "2026-12-01"], "month");
  assert.deepEqual(months[0], { period: "2026-11-01", spend: { conj: 1000 }, income: {} });
  assert.deepEqual(months[1], { period: "2026-12-01", spend: { "a-rui": 500 }, income: { rui: 10000 } });
  const years = analysisSeries(rows, accounts, ["2026"], "year");
  assert.deepEqual(years[0].spend, { conj: 1000, "a-rui": 500 });
});

test("late close: income dated in M+1 with reference_month M counts in M; other M+1 rows are dropped", () => {
  assert.equal(incomeLoadEnd("2026-11-01"), "2026-12-31");
  assert.equal(incomeLoadEnd("2026-12-01"), "2027-01-31");
  const loaded = [
    row({ type: "income", amount: 1500, date: "2026-12-02", reference_month: "2026-11-01", assigned_to: "rui", member_name: "Rui", category_name: "Salário" }),
    row({ amount: 40, date: "2026-12-03" }),
    row({ amount: 10, date: "2026-11-10" }),
  ];
  const rows = keepUpToMonthEnd(loaded, "2026-11-30");
  assert.equal(rows.length, 2);
  const nov = summarizeMonth(rows, accounts, "2026-11-01", "conj");
  assert.equal(nov.incomeByMember[0]?.salaryCents, 150000);
  assert.equal(nov.spentCents, 1000);
});

test("share is an integer percentage 0-100 (52 means 52%, never 0.52)", () => {
  const rows = [
    row({ amount: 52, category_id: "a", category_name: "A" }),
    row({ amount: 48, category_id: "b", category_name: "B" }),
  ];
  const s = summarizeMonth(rows, accounts, "2026-12-01", "conj");
  assert.deepEqual(s.byCategory.map((c) => c.share), [52, 48]);
  assert.deepEqual(sharesOf([52, 48]), [52, 48]);
  assert.equal(sharesOf([1, 1, 1]).reduce((a, b) => a + b, 0), 100);
});

const insurance = (over: Partial<DashboardTxRow> = {}) =>
  row({ amount: 245, goal_id: "g-seguro", goal_move_type: "spend", category_id: "seg", category_name: "Seguro automóvel", ...over });

test("savings-paid spend does not touch spent, available, ring or per-account availability", () => {
  const rows = [row({ amount: 300 }), insurance()];
  const conj = summarizeMonth(rows, accounts, "2026-12-01", "conj");
  assert.equal(conj.spentCents, 30000);
  assert.equal(conj.availableCents, 35000);
  assert.equal(conj.savingsPaidCents, 24500);
  const all = summarizeMonth(rows, accounts, "2026-12-01", "all");
  assert.equal(all.spentCents, 30000);
  assert.equal(all.savingsPaidCents, 24500);
  assert.deepEqual(all.perAccount[0], { accountId: "conj", name: "Conjunta", fixedCents: 65000, spentCents: 30000, availableCents: 35000 });
  // scope-aware: another account sees none of it
  assert.equal(summarizeMonth(rows, accounts, "2026-12-01", "a-rui").savingsPaidCents, 0);
});

test("byCategory is budget spending only (shares sum to 100); savings-paid has its own breakdown", () => {
  const rows = [
    row({ amount: 100, category_id: "seg", category_name: "Seguro automóvel" }),
    insurance({ amount: 300 }),
    row({ amount: 100 }),
  ];
  const s = summarizeMonth(rows, accounts, "2026-12-01", "conj");
  assert.deepEqual(
    s.byCategory.map((c) => [c.categoryId, c.cents, c.share]),
    [
      ["seg", 10000, 50],
      ["super", 10000, 50],
    ],
  );
  assert.equal(s.byCategory.reduce((sum, c) => sum + c.share, 0), 100);
  assert.deepEqual(
    s.savingsByCategory.map((c) => [c.categoryId, c.cents, c.share]),
    [["seg", 30000, 100]],
  );
});

const terreno = (over: Partial<DashboardTxRow> = {}) =>
  row({ amount: 500, paid_from_savings: true, category_id: "terreno", category_name: "Terreno 🏡", ...over });

test("paid_from_savings row is savings-paid: excluded from budget, spent and shares", () => {
  const flagged = terreno();
  assert.equal(isSpendingRow(flagged), true);
  assert.equal(isSavingsPaidRow(flagged), true);
  assert.equal(isBudgetSpendingRow(flagged), false);
  // a flagged transfer or goal allocate is still not spending at all
  assert.equal(isSavingsPaidRow(row({ amount: 5, type: "transfer", transfer_id: "11111111-1111-4111-8111-111111111111", paid_from_savings: true })), false);
  const s = summarizeMonth([row({ amount: 200 }), flagged], accounts, "2026-12-01", "conj");
  assert.equal(s.spentCents, 20000);
  assert.equal(s.availableCents, 45000);
  assert.equal(s.savingsPaidCents, 50000);
  assert.deepEqual(s.byCategory.map((c) => [c.categoryId, c.share]), [["super", 100]]);
  assert.deepEqual(s.savingsByCategory.map((c) => [c.categoryId, c.name, c.cents, c.share]), [["terreno", "Terreno 🏡", 50000, 100]]);
});

test("same category split across both cards: budget part and savings part", () => {
  const rows = [
    row({ amount: 40, category_id: "carro", category_name: "Manutenção Carro" }),
    row({ amount: 160, category_id: "carro", category_name: "Manutenção Carro", paid_from_savings: true }),
    terreno({ amount: 240 }),
    insurance({ amount: 200 }),
    row({ amount: 60 }),
  ];
  const s = summarizeMonth(rows, accounts, "2026-12-01", "conj");
  assert.equal(s.spentCents, 10000);
  assert.equal(s.savingsPaidCents, 60000);
  assert.deepEqual(s.byCategory.map((c) => [c.categoryId, c.cents, c.share]), [
    ["super", 6000, 60],
    ["carro", 4000, 40],
  ]);
  assert.deepEqual(s.savingsByCategory.map((c) => [c.categoryId, c.cents, c.share]), [
    ["terreno", 24000, 40],
    ["seg", 20000, 33],
    ["carro", 16000, 27],
  ]);
  assert.equal(s.savingsByCategory.reduce((sum, c) => sum + c.share, 0), 100);
  // scope-aware: another account has no savings-paid rows
  assert.deepEqual(summarizeMonth(rows, accounts, "2026-12-01", "a-rui").savingsByCategory, []);
});

test("6 months and analysis exclude paid_from_savings rows", () => {
  const rows = [row({ amount: 10, date: "2026-12-03" }), terreno({ date: "2026-12-04" })];
  assert.equal(spendingRowsOf(rows, accounts, "2026-12-01", "conj").length, 1);
  const [dec] = analysisSeries(rows, accounts, ["2026-12-01"], "month");
  assert.deepEqual(dec.spend, { conj: 1000 });
});

test("spendingRowsOf excludes savings-paid by default and includes it on request", () => {
  const rows = [row({ amount: 10 }), insurance()];
  assert.equal(spendingRowsOf(rows, accounts, "2026-12-01", "conj").length, 1);
  assert.equal(spendingRowsOf(rows, accounts, "2026-12-01", "conj", { includeSavings: true }).length, 2);
});

test("analysisSeries per-account spending excludes savings-paid (consistent with the fixed budget)", () => {
  const rows = [row({ amount: 10, date: "2026-12-03" }), insurance({ date: "2026-12-04" })];
  const [dec] = analysisSeries(rows, accounts, ["2026-12-01"], "month");
  assert.deepEqual(dec.spend, { conj: 1000 });
});
