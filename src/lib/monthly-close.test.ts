import assert from "node:assert/strict";
import test from "node:test";
import {
  computeClosePlan,
  effectiveDeadline,
  monthsUntil,
  type CloseGoal,
  type ClosePlanInput,
} from "./monthly-close";

const goal = (over: Partial<CloseGoal> & { goalId: string }): CloseGoal => ({
  name: over.goalId,
  currentCents: 0,
  targetCents: null,
  deadline: null,
  isAnnual: false,
  lastSpendDate: null,
  annualSince: null,
  fixedCents: null,
  ...over,
});

const base = (month = "2026-11-01"): ClosePlanInput => ({
  month,
  incomes: [
    { memberId: "rui", categoryId: "sal", label: "Salário Rui", amountCents: 160621 },
    { memberId: "rui", categoryId: "sub", label: "Subsídio Rui", amountCents: 14260 },
    { memberId: "jes", categoryId: "sal", label: "Salário Jéssica", amountCents: 125100 },
    { memberId: "jes", categoryId: "sub", label: "Subsídio Jéssica", amountCents: 20160 },
  ],
  accounts: [
    { accountId: "conj", ownerMemberId: null, name: "Conjunta", fixedCents: 65000 },
    { accountId: "a-rui", ownerMemberId: "rui", name: "Rui", fixedCents: 15000 },
    { accountId: "a-jes", ownerMemberId: "jes", name: "Jéssica", fixedCents: 15000 },
  ],
  goals: [
    goal({ goalId: "ferias", fixedCents: 12000 }),
    goal({ goalId: "manut", fixedCents: 5500 }),
    goal({ goalId: "audi", currentCents: 2227, targetCents: 24500, deadline: "2027-09-30" }),
    goal({ goalId: "moto", currentCents: 7792, targetCents: 14500, deadline: "2027-04-10" }),
    goal({ goalId: "fundo" }),
    goal({ goalId: "eventos" }),
  ],
  events: [{ name: "Natal", month: 12, amountCents: 4000 }],
  remainderGoalId: "fundo",
  eventsGoalId: "eventos",
});

const line = (plan: ReturnType<typeof computeClosePlan>, key: string) => plan.lines.find((l) => l.key === key);

test("novembro 2026 (modelo novo)", () => {
  const plan = computeClosePlan(base());
  assert.equal(line(plan, "transfer:a-rui")?.finalCents, 160621 + 14260 - 15000);
  assert.equal(line(plan, "transfer:a-jes")?.finalCents, 125100 + 20160 - 15000);
  assert.equal(line(plan, "goal:ferias")?.finalCents, 12000);
  assert.equal(line(plan, "goal:manut")?.finalCents, 5500);
  assert.equal(line(plan, "goal:audi")?.finalCents, 2025);
  assert.equal(line(plan, "goal:moto")?.finalCents, 1118);
  assert.equal(line(plan, "events"), undefined);
  assert.equal(plan.deficitCents, 0);
  assert.equal(plan.totalIncomeCents, 320141);
  assert.equal(plan.distributedCents, 320141);
  const allocs = plan.lines.filter((l) => l.kind === "allocation" && l.key !== "remainder");
  const sum = allocs.reduce((s, l) => s + l.finalCents, 0);
  assert.equal(line(plan, "remainder")?.finalCents, 320141 - 95000 - sum);
  assert.equal(line(plan, "remainder")?.goalId, "fundo");
});

test("dezembro 2026: eventos do mês vão para o objetivo de eventos", () => {
  const plan = computeClosePlan(base("2026-12-01"));
  assert.equal(line(plan, "events")?.finalCents, 4000);
  assert.equal(line(plan, "events")?.goalId, "eventos");
  assert.equal(plan.distributedCents, plan.totalIncomeCents);
  assert.equal(plan.deficitCents, 0);
});

test("rendimento abaixo do fixo pessoal gera défice e nenhuma transferência", () => {
  const input = base();
  input.incomes = [
    { memberId: "rui", categoryId: "sal", label: "Rui", amountCents: 200000 },
    { memberId: "jes", categoryId: "sal", label: "Jéssica", amountCents: 10000 },
  ];
  const plan = computeClosePlan(input);
  assert.equal(line(plan, "transfer:a-jes"), undefined);
  assert.equal(plan.deficitCents >= 5000, true);
  const only = computeClosePlan({ ...input, goals: [goal({ goalId: "fundo" })], events: [] });
  assert.equal(only.deficitCents, 5000);
  assert.ok(plan.lines.every((l) => l.finalCents >= 0));
});

test("prazo no próprio mês ou passado nunca divide por 0", () => {
  assert.equal(monthsUntil("2026-12-01", "2026-12-15"), 1);
  assert.equal(monthsUntil("2026-12-01", "2026-10-01"), 1);
  assert.equal(monthsUntil("2026-11-01", "2027-09-30"), 11);
});

test("anual avança um ano depois de paga", () => {
  const g = goal({ goalId: "a", isAnnual: true, deadline: "2027-09-30", lastSpendDate: "2027-08-20", annualSince: "2026-12-16" });
  assert.equal(effectiveDeadline(g, "2027-09-01"), "2028-09-30");
  const input = { ...base("2027-09-01"), goals: [g, goal({ goalId: "fundo" })] };
  const plan = computeClosePlan(input);
  assert.deepEqual(plan.goalDeadlineUpdates, [{ goalId: "a", deadline: "2028-09-30" }]);
});

test("anual: despesa anterior a annualSince não conta como paga (não salta dois anos)", () => {
  // Pago em 2026-11-20 e prazo movido à mão para 2027-11-30; marcado anual em 2026-12-16.
  const g = goal({ goalId: "a", isAnnual: true, deadline: "2027-11-30", lastSpendDate: "2026-12-01", annualSince: "2026-12-16" });
  assert.equal(effectiveDeadline(g, "2026-12-01"), "2027-11-30");
  const plan = computeClosePlan({ ...base("2026-12-01"), goals: [g, goal({ goalId: "fundo" })] });
  assert.deepEqual(plan.goalDeadlineUpdates, []);
});

test("anual: annualSince nulo ignora a última despesa", () => {
  const g = goal({ goalId: "a", isAnnual: true, deadline: "2027-09-30", lastSpendDate: "2027-08-20", annualSince: null });
  assert.equal(effectiveDeadline(g, "2027-09-01"), "2027-09-30");
});

test("anual: despesa no próprio dia de annualSince conta", () => {
  const g = goal({ goalId: "a", isAnnual: true, deadline: "2027-09-30", lastSpendDate: "2027-08-20", annualSince: "2027-08-20" });
  assert.equal(effectiveDeadline(g, "2027-09-01"), "2028-09-30");
});

test("anual avança quando o prazo passou", () => {
  const g = goal({ goalId: "a", isAnnual: true, deadline: "2026-10-01" });
  assert.equal(effectiveDeadline(g, "2026-12-01"), "2027-10-01");
  const n = goal({ goalId: "n", deadline: "2026-10-01" });
  assert.equal(effectiveDeadline(n, "2026-12-01"), "2026-10-01");
});

test("override substitui a linha e o resto recalcula", () => {
  const plain = computeClosePlan(base());
  const plan = computeClosePlan({ ...base(), overrides: { "goal:ferias": 0 } });
  assert.equal(line(plan, "goal:ferias")?.finalCents, 0);
  assert.equal(line(plan, "goal:ferias")?.ruleCents, 12000);
  assert.equal(line(plan, "remainder")!.finalCents, line(plain, "remainder")!.finalCents + 12000);
  assert.equal(plan.distributedCents, plan.totalIncomeCents);
});

test("override acima do disponível conta como défice", () => {
  const plan = computeClosePlan({ ...base(), overrides: { "goal:ferias": 99999999 } });
  assert.equal(line(plan, "remainder")!.finalCents, 0);
  assert.ok(plan.deficitCents > 0);
});

test("objetivo atingido recebe 0", () => {
  const input = base();
  input.goals.push(goal({ goalId: "oferecido", currentCents: 510000, targetCents: 250000, deadline: "2027-03-01" }));
  const plan = computeClosePlan(input);
  assert.equal(line(plan, "goal:oferecido")?.finalCents ?? 0, 0);
});

test("meal cards: salary transfers exclude allowances, shared income and pending goal stay separate", () => {
  const input = base();
  input.incomes = input.incomes.map((i) => i.categoryId === "sub" ? { ...i, label: "Subsídio de alimentação" } : i);
  input.mealAllowanceRules = [{ memberId: "rui", destination: "shared" }, { memberId: "jes", destination: "goal", goalId: "cartao" }];
  input.goals.push(goal({ goalId: "cartao", fixedCents: 50000, deadline: "2026-12-01", targetCents: 100000 }));
  const plan = computeClosePlan(input);
  assert.equal(line(plan, "transfer:a-rui")?.finalCents, 160621 - 15000);
  assert.equal(line(plan, "transfer:a-jes")?.finalCents, 125100 - 15000);
  assert.equal(line(plan, "income:rui:sub")?.toAccountId, "conj");
  assert.equal(line(plan, "card:jes:sub")?.finalCents, 20160);
  assert.equal(line(plan, "card:jes:sub")?.goalId, "cartao");
  assert.equal(line(plan, "goal:cartao"), undefined);
  assert.equal(plan.totalIncomeCents, 320141);
  assert.equal(plan.distributedCents, plan.totalIncomeCents);
  assert.equal(plan.deficitCents, 0);
  const old = computeClosePlan({ ...input, mealAllowanceRules: [] });
  assert.equal(line(plan, "remainder")!.finalCents + 20160, line(old, "remainder")!.finalCents + line(old, "goal:cartao")!.finalCents);
});

test("a card receivable cannot fund a bank deficit or be overridden", () => {
  const input = base();
  input.incomes = [{ memberId: "jes", categoryId: "sub", label: "  SUBSÍDIO DE ALIMENTAÇÃO ", amountCents: 20000 }];
  input.mealAllowanceRules = [{ memberId: "jes", destination: "goal", goalId: "cartao" }];
  input.overrides = { "card:jes:sub": 0 };
  const plan = computeClosePlan(input);
  assert.equal(line(plan, "card:jes:sub")?.finalCents, 20000);
  assert.equal(line(plan, "transfer:a-jes"), undefined);
  assert.ok(plan.deficitCents >= 95000);
});

test("shared allowance can cover shared budget without a personal transfer", () => {
  const input = base();
  input.accounts = [{ accountId: "conj", ownerMemberId: null, name: "Conjunta", fixedCents: 10000 }];
  input.incomes = [{ memberId: "rui", categoryId: "sub", label: "Subsídio de alimentação", amountCents: 14260 }];
  input.mealAllowanceRules = [{ memberId: "rui", destination: "shared" }];
  input.goals = [goal({ goalId: "fundo" })]; input.events = []; input.eventsGoalId = null;
  const plan = computeClosePlan(input);
  assert.equal(plan.deficitCents, 0);
  assert.equal(line(plan, "remainder")?.finalCents, 4260);
  assert.equal(plan.distributedCents, 14260);
  assert.equal(plan.lines.filter((l) => l.kind === "transfer").length, 0);
});
