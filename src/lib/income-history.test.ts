import assert from "node:assert/strict";
import test from "node:test";
import type { DashboardTxRow } from "./dashboard-month";
import { buildIncomeHistory } from "./income-history";

let seq = 0;
const row = (over: Partial<DashboardTxRow>): DashboardTxRow => ({
  id: `t${++seq}`,
  amount: 100,
  type: "income",
  date: "2026-11-05",
  reference_month: null,
  bank_account_id: "acc",
  assigned_to: "rui",
  member_name: null,
  category_id: "c",
  category_name: "Salário",
  category_color: null,
  ...over,
});

const people = [
  { memberId: "rui", name: "Rui" },
  { memberId: "jes", name: "Jéssica" },
];

test("12 meses a acabar no mês pedido, separados por salário, subsídio e outros", () => {
  const rows = [
    row({ amount: 2000, reference_month: "2026-12-01", date: "2026-11-28" }),
    row({ amount: 150, category_name: "Subsídio de alimentação", reference_month: "2026-12-01" }),
    row({ amount: 50, category_name: "Prémio", reference_month: "2026-12-01" }),
    row({ amount: 1500, assigned_to: "jes", date: "2026-12-03" }),
  ];
  const h = buildIncomeHistory(rows, people, "2026-12-01");
  assert.equal(h.months.length, 12);
  assert.equal(h.months[0], "2026-01-01");
  assert.equal(h.months[11], "2026-12-01");
  const rui = h.people.find((p) => p.memberId === "rui")!;
  assert.deepEqual(rui.months[11], { month: "2026-12-01", salaryCents: 200000, allowanceCents: 15000, otherCents: 5000, totalCents: 220000 });
  assert.equal(rui.months[10].totalCents, 0);
  const jes = h.people.find((p) => p.memberId === "jes")!;
  assert.equal(jes.months[11].salaryCents, 150000);
});

test("sem reference_month: dia >= 20 conta no mês seguinte", () => {
  const h = buildIncomeHistory([row({ amount: 10, date: "2026-11-25" }), row({ amount: 5, date: "2026-11-19" })], people, "2026-12-01");
  const rui = h.people[0];
  assert.equal(rui.months[11].salaryCents, 1000);
  assert.equal(rui.months[10].salaryCents, 500);
});

test("anos: todos os anos com rendimentos mais o ano do mês pedido, por ordem decrescente", () => {
  const rows = [
    row({ amount: 100, reference_month: "2024-03-01" }),
    row({ amount: 200, reference_month: "2026-02-01" }),
    row({ amount: 300, reference_month: "2026-07-01", category_name: "Subsídio de alimentação" }),
  ];
  const h = buildIncomeHistory(rows, people, "2026-12-01");
  assert.deepEqual(h.years, ["2026", "2024"]);
  const rui = h.people[0];
  assert.deepEqual(rui.years[0], { year: "2026", salaryCents: 20000, allowanceCents: 30000, otherCents: 0, totalCents: 50000 });
  assert.equal(rui.years[1].totalCents, 10000);
  assert.equal(h.people[1].years[0].totalCents, 0);
});

test("ignora despesas, transferências e montantes a zero; membro desconhecido ganha linha própria", () => {
  const rows = [
    row({ type: "expense", amount: 999 }),
    row({ amount: 999, transfer_id: "tr" }),
    row({ amount: 0 }),
    row({ amount: 70, assigned_to: "x", member_name: "Outro", reference_month: "2026-12-01" }),
    row({ amount: 30, assigned_to: null, reference_month: "2026-12-01" }),
  ];
  const h = buildIncomeHistory(rows, people, "2026-12-01");
  assert.equal(h.people[0].years[0].totalCents, 0);
  assert.deepEqual(
    h.people.map((p) => p.name),
    ["Rui", "Jéssica", "Outro", "Sem membro"],
  );
  assert.equal(h.people[2].months[11].otherCents, 0);
  assert.equal(h.people[2].months[11].salaryCents, 7000);
});
