import assert from "node:assert/strict";
import test from "node:test";
import type { ClosePlan, CloseLine } from "./monthly-close";
import { groupIncomeRowsByPerson, groupPlanForBar, parseEuroInput, storedLinesToCloseLines, type StoredCloseLine } from "./close-view";

const line = (key: string, kind: CloseLine["kind"], finalCents: number, label = key): CloseLine => ({
  key,
  kind,
  label,
  ruleCents: finalCents,
  finalCents,
});

const plan: ClosePlan = {
  lines: [
    { ...line("income:rui:sal", "income", 200000), memberId: "rui" },
    { ...line("income:jes:sal", "income", 150000), memberId: "jes" },
    { ...line("transfer:acc-rui", "transfer", 120000, "Transferência Rui"), memberId: "rui" },
    line("goal:ferias", "allocation", 12000, "Férias"),
    line("goal:carros", "allocation", 5500, "Manutenção Carros"),
    line("events", "allocation", 4000, "Presentes/Eventos do mês"),
    line("remainder", "allocation", 8500, "Fundo de Emergência"),
  ],
  totalIncomeCents: 350000,
  distributedCents: 350000,
  deficitCents: 0,
  goalDeadlineUpdates: [],
};

test("groupPlanForBar: soma é igual ao rendimento total", () => {
  const groups = groupPlanForBar(plan, [
    { accountId: "acc-rui", name: "Rui", ownerMemberId: "rui", fixedCents: 80000 },
    { accountId: "acc-jes", name: "Jéssica", ownerMemberId: "jes", fixedCents: 150000 },
    { accountId: "acc-c", name: "Conjunta", ownerMemberId: null, fixedCents: 65000 },
  ]);
  assert.equal(groups.reduce((s, g) => s + g.cents, 0), plan.totalIncomeCents);
  assert.deepEqual(
    groups.map((g) => g.label),
    ["Rui", "Jéssica", "Conjunta", "Poupanças", "Eventos", "Fundo de Emergência"],
  );
  assert.ok(groups.every((g) => g.cents > 0 && g.color));
});

test("groupPlanForBar: omite grupos a zero", () => {
  const groups = groupPlanForBar(
    { ...plan, lines: [line("income:a:b", "income", 1000), line("remainder", "allocation", 1000, "Fundo")], totalIncomeCents: 1000 },
    [],
  );
  assert.deepEqual(groups.map((g) => g.label), ["Fundo"]);
});

test("parseEuroInput", () => {
  assert.equal(parseEuroInput("1 606,21"), 1606.21);
  assert.equal(parseEuroInput("1606.21"), 1606.21);
  assert.equal(parseEuroInput("1606,21"), 1606.21);
  assert.equal(parseEuroInput("1.606,21"), 1606.21);
  assert.equal(parseEuroInput(" 150 € "), 150);
  assert.equal(parseEuroInput(""), null);
  assert.equal(parseEuroInput("abc"), null);
  assert.equal(parseEuroInput("-5"), null);
  assert.equal(parseEuroInput("1,234"), null);
});

test("storedLinesToCloseLines usa a chave guardada e ignora linhas deadline", () => {
  const row = (over: Partial<StoredCloseLine>): StoredCloseLine => ({
    key: "goal:g1", kind: "allocation", member_id: null, category_id: null, from_account_id: null,
    to_account_id: null, goal_id: "g1", label: "Férias", rule_amount: "120.00", final_amount: "120.00", ...over,
  });
  const lines = storedLinesToCloseLines([
    row({}),
    row({ key: "events", goal_id: "ge", label: "Prendas de Natal", rule_amount: 40, final_amount: 40 }),
    row({ key: "remainder", goal_id: "gr", label: "Fundo de Emergência", rule_amount: "85.50", final_amount: "85.50" }),
    row({ key: "deadline:g1", label: "Prazo: Férias", rule_amount: null, final_amount: 0 }),
  ]);
  assert.deepEqual(lines.map((l) => l.key), ["goal:g1", "events", "remainder"]);
  assert.equal(lines[0].finalCents, 12000);
  assert.equal(lines[1].label, "Prendas de Natal");
  assert.equal(lines[2].finalCents, 8550);
});

test("groupIncomeRowsByPerson: um bloco por dono de conta pessoal, pela ordem das contas", () => {
  const accounts = [
    { accountId: "a-c", ownerMemberId: null, name: "Conjunta", fixedCents: 0 },
    { accountId: "a-r", ownerMemberId: "rui", name: "Conta Rui", fixedCents: 0 },
    { accountId: "a-j", ownerMemberId: "jes", name: "Conta Jéssica", fixedCents: 0 },
  ];
  const members = [{ id: "rui", name: "Rui" }, { id: "jes", name: "Jéssica" }];
  const rows = [
    { memberId: "jes", categoryId: "sal" },
    { memberId: "rui", categoryId: "sal" },
    { memberId: "rui", categoryId: "sub" },
  ];
  const blocks = groupIncomeRowsByPerson(rows, accounts, members);
  assert.deepEqual(blocks, [
    { memberId: "rui", name: "Rui", rowIndexes: [1, 2] },
    { memberId: "jes", name: "Jéssica", rowIndexes: [0] },
  ]);
});

test("groupIncomeRowsByPerson: membro sem conta pessoal ganha bloco próprio; sem nome usa a conta", () => {
  const accounts = [{ accountId: "a-r", ownerMemberId: "rui", name: "Conta Rui", fixedCents: 0 }];
  const rows = [{ memberId: "outro", categoryId: "sal" }];
  const blocks = groupIncomeRowsByPerson(rows, accounts, [{ id: "outro", name: "Outro" }]);
  assert.deepEqual(blocks, [
    { memberId: "rui", name: "Conta Rui", rowIndexes: [] },
    { memberId: "outro", name: "Outro", rowIndexes: [0] },
  ]);
});

test("groupIncomeRowsByPerson: o mesmo dono com duas contas tem um só bloco", () => {
  const accounts = [
    { accountId: "a1", ownerMemberId: "rui", name: "A", fixedCents: 0 },
    { accountId: "a2", ownerMemberId: "rui", name: "B", fixedCents: 0 },
  ];
  assert.equal(groupIncomeRowsByPerson([], accounts, []).length, 1);
});

test("bar separates direct shared income and card pending from personal balances", async () => {
  const { computeClosePlan } = await import("./monthly-close");
  const accounts = [
    { accountId: "shared", ownerMemberId: null, name: "Conjunta", fixedCents: 10000 },
    { accountId: "personal", ownerMemberId: "rui", name: "Rui", fixedCents: 0 },
  ];
  const plan = computeClosePlan({ month: "2027-01-01", accounts,
    incomes: [
      { memberId: "rui", categoryId: "allow", label: "Subsídio de alimentação", amountCents: 15000 },
      { memberId: "jes", categoryId: "allow", label: "Subsídio de alimentação", amountCents: 20000 },
    ],
    mealAllowanceRules: [{ memberId: "rui", destination: "shared" }, { memberId: "jes", destination: "goal", goalId: "card" }],
    goals: [], events: [], remainderGoalId: "rest", eventsGoalId: null });
  const groups = groupPlanForBar(plan, accounts);
  assert.equal(groups.reduce((sum, g) => sum + g.cents, 0), 35000);
  assert.equal(groups.find((g) => g.label === "Cartão por receber")?.cents, 20000);
  assert.equal(groups.find((g) => g.label === "Rui"), undefined);
});

test("historical salary destinations are personal accounts, not shared allowance income", async () => {
  const { computeClosePlan } = await import("./monthly-close");
  const accounts = [
    { accountId: "personal", ownerMemberId: "rui", name: "Rui", fixedCents: 15000 },
    { accountId: "shared", ownerMemberId: null, name: "Conjunta", fixedCents: 65000 },
  ];
  const plan = computeClosePlan({ month: "2026-12-01", accounts,
    incomes: [{ memberId: "rui", categoryId: "salary", label: "Salário", amountCents: 100000 }],
    goals: [], events: [], remainderGoalId: "rest", eventsGoalId: null });
  const saved = { ...plan, lines: plan.lines.map((l) => l.kind === "income" ? { ...l, toAccountId: "personal" } : l) };
  assert.deepEqual(groupPlanForBar(saved, accounts), groupPlanForBar(plan, accounts));
});
