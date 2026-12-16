import assert from "node:assert/strict";
import test from "node:test";
import type { CloseAccountRule } from "./monthly-close";
import { summarizeMonth, type DashboardTxRow } from "./dashboard-month";
import {
  isYear,
  monthlySpendSeries,
  paceStats,
  summarizePeriod,
  summarizeYear,
  yearLoadRange,
  yearMonths,
} from "./dashboard-period";
import { fixedForMonth, RULE_ORIGIN, type RuleVersion } from "./rule-versions";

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

const income = (over: Partial<DashboardTxRow>) =>
  row({ type: "income", category_id: "sal", category_name: "Salário", assigned_to: "rui", member_name: "Rui", ...over });

test("isYear accepts only four-digit years", () => {
  assert.equal(isYear("2026"), true);
  assert.equal(isYear("1999"), true);
  for (const bad of [null, "", "26", "20261", "abcd", "2026-01"]) assert.equal(isYear(bad), false, String(bad));
});

test("yearMonths lists the 12 months of the calendar year", () => {
  const months = yearMonths("2026");
  assert.equal(months.length, 12);
  assert.equal(months[0], "2026-01-01");
  assert.equal(months[11], "2026-12-01");
});

test("yearLoadRange covers December before (late incomes) and January after (late close)", () => {
  assert.deepEqual(yearLoadRange("2026"), { from: "2025-12-01", to: "2027-01-31", periodEnd: "2026-12-31" });
});

test("summarizePeriod of one month equals summarizeMonth", () => {
  const rows = [
    row({ amount: 120 }),
    row({ amount: 30, category_id: "rest", category_name: "Restaurantes" }),
    row({ amount: 600, paid_from_savings: true, category_id: "terr", category_name: "Terreno" }),
    row({ amount: 15, bank_account_id: "a-rui" }),
    income({ amount: 1500, date: "2026-11-27", reference_month: "2026-12-01" }),
  ];
  for (const scope of ["conj", "all"] as const) {
    assert.deepEqual(summarizePeriod(rows, accounts, ["2026-12-01"], scope), summarizeMonth(rows, accounts, "2026-12-01", scope));
  }
});

test("summarizeYear: budget spending of the whole year vs fixed x 12, savings-paid apart", () => {
  const rows = [
    row({ amount: 100, date: "2026-01-10" }),
    row({ amount: 200, date: "2026-06-15" }),
    row({ amount: 300, date: "2026-12-31" }),
    row({ amount: 999, date: "2025-12-31" }), // previous year
    row({ amount: 888, date: "2027-01-01" }), // next year
    row({ amount: 600, date: "2026-03-01", paid_from_savings: true, category_id: "terr", category_name: "Terreno" }),
    row({ amount: 245, date: "2026-05-01", goal_id: "g1", goal_move_type: "spend", category_id: "seg", category_name: "Seguro" }),
  ];
  const s = summarizeYear(rows, accounts, "2026", "conj");
  assert.equal(s.spentCents, 60000);
  assert.equal(s.fixedCents, 65000 * 12);
  assert.equal(s.availableCents, 65000 * 12 - 60000);
  assert.equal(s.savingsPaidCents, 84500);
  assert.deepEqual(
    s.byCategory.map((c) => [c.name, c.cents, c.share]),
    [["Supermercado", 60000, 100]]
  );
  assert.deepEqual(
    s.savingsByCategory.map((c) => [c.name, c.cents, c.share]),
    [
      ["Terreno", 60000, 71],
      ["Seguro", 24500, 29],
    ]
  );
});

test("summarizeYear: category shares are integers 0-100 that add up to 100", () => {
  const rows = [
    row({ amount: 1, date: "2026-02-01", category_id: "a", category_name: "A" }),
    row({ amount: 1, date: "2026-04-01", category_id: "b", category_name: "B" }),
    row({ amount: 1, date: "2026-08-01", category_id: "c", category_name: "C" }),
  ];
  const shares = summarizeYear(rows, accounts, "2026", "conj").byCategory.map((c) => c.share);
  assert.equal(shares.reduce((a, b) => a + b, 0), 100);
  for (const s of shares) assert.ok(Number.isInteger(s) && s >= 0 && s <= 100);
});

test("summarizeYear: income by reference month inside the year (late December income goes to next year)", () => {
  const rows = [
    income({ amount: 1000, date: "2025-12-22" }), // day >= 20 → January 2026
    income({ amount: 1100, date: "2026-06-05" }),
    income({ amount: 1200, date: "2026-12-21" }), // → January 2027
    income({ amount: 1300, date: "2027-01-02", reference_month: "2026-12-01" }), // late close of December
    income({ amount: 80, date: "2026-03-05", category_id: "sub", category_name: "Subsídio de alimentação" }),
  ];
  const s = summarizeYear(rows, accounts, "2026", "conj");
  assert.deepEqual(s.incomeByMember, [
    { memberId: "rui", name: "Rui", salaryCents: 340000, allowanceCents: 8000, otherCents: 0 },
  ]);
});

test("summarizeYear with scope all: perAccount fixed x 12 and per-account budget spending", () => {
  const rows = [
    row({ amount: 100, date: "2026-02-01" }),
    row({ amount: 40, date: "2026-07-01", bank_account_id: "a-rui" }),
    row({ amount: 70, date: "2026-07-01", bank_account_id: "a-rui", paid_from_savings: true }),
  ];
  const s = summarizeYear(rows, accounts, "2026", "all");
  assert.equal(s.fixedCents, (65000 + 15000 + 15000) * 12);
  assert.equal(s.spentCents, 14000);
  assert.deepEqual(
    s.perAccount.map((a) => [a.accountId, a.fixedCents, a.spentCents, a.availableCents]),
    [
      ["conj", 780000, 10000, 770000],
      ["a-rui", 180000, 4000, 176000],
      ["a-jes", 180000, 0, 180000],
    ]
  );
});

test("monthlySpendSeries: budget spending per month of the scope with the monthly fixed amount", () => {
  const rows = [
    row({ amount: 100, date: "2026-01-10" }),
    row({ amount: 50, date: "2026-01-20", bank_account_id: "a-rui" }),
    row({ amount: 600, date: "2026-03-01", paid_from_savings: true }),
    row({ amount: 25, date: "2026-12-01" }),
  ];
  const series = monthlySpendSeries(rows, accounts, yearMonths("2026"), "conj");
  assert.equal(series.length, 12);
  assert.deepEqual(series[0], { month: "2026-01-01", spentCents: 10000, fixedCents: 65000 });
  assert.equal(series[2].spentCents, 0);
  assert.equal(series[11].spentCents, 2500);
  assert.equal(monthlySpendSeries(rows, accounts, ["2026-01-01"], "all")[0].spentCents, 15000);
  assert.equal(monthlySpendSeries(rows, accounts, ["2026-01-01"], "all")[0].fixedCents, 95000);
});

test("fixed amounts versioned by month (SQL 33): per-month series, year = sum of the 12 months", () => {
  // Conjunta: 650 until November 2026, 800 in December 2026; Rui: 150 from July 2026; Jéssica: none.
  const versions: RuleVersion[] = [
    { accountId: "conj", effectiveFrom: RULE_ORIGIN, amountCents: 65000 },
    { accountId: "conj", effectiveFrom: "2026-12-01", amountCents: 80000 },
    { accountId: "conj", effectiveFrom: "2027-01-01", amountCents: 65000 },
    { accountId: "a-rui", effectiveFrom: "2026-07-01", amountCents: 15000 },
  ];
  const fixedAt = (id: string, m: string) => fixedForMonth(versions, id, m) ?? 0;
  const rows = [row({ amount: 700, date: "2026-12-03" }), row({ amount: 100, date: "2026-06-03", bank_account_id: "a-rui" })];

  const series = monthlySpendSeries(rows, accounts, ["2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01"], "conj", fixedAt);
  assert.deepEqual(series.map((p) => p.fixedCents), [65000, 65000, 80000, 65000], "a step in December only");
  assert.deepEqual(
    monthlySpendSeries(rows, accounts, ["2026-06-01", "2026-07-01"], "all", fixedAt).map((p) => p.fixedCents),
    [65000, 80000],
    "scope all: Rui's 150 counts from July",
  );

  const year = summarizeYear(rows, accounts, "2026", "all", fixedAt);
  assert.equal(year.fixedCents, 11 * 65000 + 80000 + 6 * 15000, "sum of the 12 monthly values, not current x 12");
  assert.deepEqual(
    year.perAccount.map((a) => [a.accountId, a.fixedCents]),
    [["conj", 11 * 65000 + 80000], ["a-rui", 6 * 15000], ["a-jes", 0]],
  );
  assert.equal(summarizeYear(rows, accounts, "2026", "conj", fixedAt).availableCents, 11 * 65000 + 80000 - 70000);
  // One month gives the value in force that month.
  assert.equal(summarizePeriod(rows, accounts, ["2026-12-01"], "conj", fixedAt).fixedCents, 80000);
  assert.equal(summarizePeriod(rows, accounts, ["2026-11-01"], "conj", fixedAt).fixedCents, 65000);
});

test("paceStats month view: average per elapsed day and what is left per day (today included)", () => {
  assert.deepEqual(
    paceStats({ period: "month", key: "2026-12-01", today: "2026-12-16", spentCents: 32000, availableCents: 33000, hasFixed: true }),
    [
      { label: "Média por dia", cents: 2000 },
      { label: "Pode gastar por dia", cents: 2062 },
      { label: "Dias até ao fim do mês", count: 16 },
    ]
  );
  // Past month: whole month, no "left" figures. Over budget: never negative.
  assert.deepEqual(
    paceStats({ period: "month", key: "2026-11-01", today: "2026-12-16", spentCents: 30000, availableCents: -100, hasFixed: true }),
    [{ label: "Média por dia", cents: 1000 }]
  );
  assert.equal(
    paceStats({ period: "month", key: "2026-12-01", today: "2026-12-31", spentCents: 1, availableCents: -5, hasFixed: true })[1].cents,
    0
  );
});

test("paceStats year view: average per elapsed month and what is left per month", () => {
  assert.deepEqual(
    paceStats({ period: "year", key: "2026", today: "2026-12-16", spentCents: 720000, availableCents: 60000, hasFixed: true }),
    [
      { label: "Média por mês", cents: 60000 },
      { label: "Pode gastar por mês", cents: 60000 },
      { label: "Meses até ao fim do ano", count: 1 },
    ]
  );
  assert.deepEqual(
    paceStats({ period: "year", key: "2025", today: "2026-12-16", spentCents: 120000, availableCents: 0, hasFixed: true }),
    [{ label: "Média por mês", cents: 10000 }]
  );
  assert.deepEqual(
    paceStats({ period: "year", key: "2026", today: "2026-03-02", spentCents: 3000, availableCents: 0, hasFixed: false }),
    [{ label: "Média por mês", cents: 1000 }]
  );
});
