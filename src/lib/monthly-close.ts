/**
 * Cálculo puro do fecho mensal. Sem I/O e sem imports de código de servidor.
 * Todos os valores estão em cêntimos inteiros; os meses são `YYYY-MM-01`.
 */

export type MealAllowanceRule = { memberId: string; destination: "shared" | "goal"; goalId?: string };
export const isMealAllowance = (label: string) => label.trim().toLocaleLowerCase("pt-PT") === "subsídio de alimentação";

export type CloseIncomeInput = { memberId: string; categoryId: string; label: string; amountCents: number };
export type CloseAccountRule = { accountId: string; ownerMemberId: string | null; name: string; fixedCents: number };
export type CloseGoal = {
  goalId: string;
  name: string;
  currentCents: number;
  targetCents: number | null;
  deadline: string | null;
  isAnnual: boolean;
  lastSpendDate: string | null;
  /** Data em que passou a anual (`goals.annual_since`); despesas anteriores não contam como pagas. */
  annualSince: string | null;
  fixedCents: number | null;
};
export type CloseEvent = { name: string; month: number; amountCents: number };
export type ClosePlanInput = {
  month: string;
  mealAllowanceRules?: MealAllowanceRule[];
  incomes: CloseIncomeInput[];
  accounts: CloseAccountRule[];
  goals: CloseGoal[];
  events: CloseEvent[];
  remainderGoalId: string;
  eventsGoalId: string | null;
  /** Substitui `finalCents` das linhas de afetação (`goal:<id>`, `events`) por chave. */
  overrides?: Record<string, number>;
};
export type CloseLine = {
  key: string;
  kind: "income" | "transfer" | "allocation" | "card_credit";
  label: string;
  memberId?: string;
  categoryId?: string;
  fromAccountId?: string;
  toAccountId?: string;
  goalId?: string;
  ruleCents: number | null;
  finalCents: number;
};
export type ClosePlan = {
  lines: CloseLine[];
  totalIncomeCents: number;
  distributedCents: number;
  deficitCents: number;
  goalDeadlineUpdates: { goalId: string; deadline: string }[];
};

const EVENTS_LABEL = "Presentes/Eventos do mês";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function parts(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return { y, m, d };
}

function addYear(iso: string): string {
  const { y, m, d } = parts(iso);
  const last = new Date(Date.UTC(y + 1, m, 0)).getUTCDate();
  return `${y + 1}-${pad(m)}-${pad(Math.min(d, last))}`;
}

/** Meses de calendário do mês de `month` até ao mês de `deadline`, inclusive, mínimo 1. */
export function monthsUntil(month: string, deadline: string): number {
  const a = parts(month);
  const b = parts(deadline);
  return Math.max(1, (b.y - a.y) * 12 + (b.m - a.m) + 1);
}

/**
 * Prazo efetivo: um objetivo anual avança um ano enquanto o prazo passou ou já foi pago.
 * Só contam as despesas feitas desde que o objetivo é anual (`annualSince`); sem essa data, nenhuma.
 */
export function effectiveDeadline(goal: CloseGoal, month: string): string | null {
  if (!goal.deadline) return null;
  if (!goal.isAnnual) return goal.deadline;
  let deadline = goal.deadline;
  const monthStart = `${month.slice(0, 7)}-01`;
  const lastSpend =
    goal.lastSpendDate != null && goal.annualSince != null && goal.lastSpendDate >= goal.annualSince.slice(0, 10)
      ? goal.lastSpendDate
      : null;
  for (let i = 0; i < 200; i++) {
    const spent =
      lastSpend != null &&
      lastSpend > addYearBack(deadline) &&
      lastSpend <= deadline;
    if (deadline < monthStart || spent) deadline = addYear(deadline);
    else break;
  }
  return deadline;
}

function addYearBack(iso: string): string {
  const { y, m, d } = parts(iso);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${y - 1}-${pad(m)}-${pad(Math.min(d, last))}`;
}

export function computeClosePlan(input: ClosePlanInput): ClosePlan {
  const { month, incomes, accounts, goals, events, remainderGoalId, eventsGoalId } = input;
  const overrides = input.overrides ?? {};
  const lines: CloseLine[] = [];
  let deficit = 0;
  let distributed = 0;

  const shared = accounts.find((a) => a.ownerMemberId === null) ?? null;

  const allowanceRules = input.mealAllowanceRules ?? [];
  const cardGoals = new Set(allowanceRules.filter((r) => r.destination === "goal").map((r) => r.goalId));
  let sharedIncome = 0;
  let cardIncome = 0;
  // Rendimentos bancários e valores do cartão por receber seguem circuitos separados.
  const byMember = new Map<string, number>();
  for (const inc of incomes) {
    const rule = isMealAllowance(inc.label) ? allowanceRules.find((r) => r.memberId === inc.memberId) : undefined;
    if (rule?.destination === "goal") {
      cardIncome += inc.amountCents;
      lines.push({ key: `card:${inc.memberId}:${inc.categoryId}`, kind: "card_credit", label: inc.label,
        memberId: inc.memberId, categoryId: inc.categoryId, goalId: rule.goalId,
        ruleCents: inc.amountCents, finalCents: inc.amountCents });
      continue;
    }
    if (rule?.destination === "shared") sharedIncome += inc.amountCents;
    lines.push({
      key: `income:${inc.memberId}:${inc.categoryId}`,
      kind: "income",
      label: inc.label,
      memberId: inc.memberId,
      categoryId: inc.categoryId,
      toAccountId: rule?.destination === "shared" ? shared?.accountId : undefined,
      ruleCents: inc.amountCents,
      finalCents: inc.amountCents,
    });
    if (rule?.destination !== "shared") byMember.set(inc.memberId, (byMember.get(inc.memberId) ?? 0) + inc.amountCents);
  }
  const totalIncomeCents = incomes.reduce((s, v) => s + v.amountCents, 0);
  distributed += cardIncome;

  // 1. Contas pessoais e transferências para a conjunta
  let transfersTotal = 0;
  const personal = accounts.filter((a) => a.ownerMemberId !== null);
  const members = new Set<string>([...byMember.keys(), ...personal.map((a) => a.ownerMemberId as string)]);
  for (const memberId of members) {
    const income = byMember.get(memberId) ?? 0;
    const account = personal.find((a) => a.ownerMemberId === memberId) ?? null;
    const fixed = account ? account.fixedCents : 0;
    const kept = Math.min(income, fixed);
    deficit += fixed - kept;
    distributed += kept;
    const transfer = income - kept;
    if (transfer > 0) {
      transfersTotal += transfer;
      lines.push({
        key: `transfer:${account?.accountId ?? memberId}`,
        kind: "transfer",
        label: `Transferência ${account?.name ?? ""}`.trim(),
        memberId,
        fromAccountId: account?.accountId,
        toAccountId: shared?.accountId,
        ruleCents: transfer,
        finalCents: transfer,
      });
    }
  }

  // 2. Conta conjunta
  transfersTotal += sharedIncome;
  const sharedFixed = shared ? shared.fixedCents : 0;
  const sharedCovered = Math.min(sharedFixed, transfersTotal);
  deficit += sharedFixed - sharedCovered;
  distributed += sharedCovered;
  let available = transfersTotal - sharedCovered;

  // 3. Afetações
  const allocate = (key: string, label: string, goalId: string, rule: number) => {
    const wanted = Object.hasOwn(overrides, key) ? Math.max(0, Math.round(overrides[key])) : rule;
    const final = Math.min(wanted, available);
    deficit += Math.max(0, wanted - final);
    available -= final;
    distributed += final;
    if (final > 0 || rule > 0) {
      lines.push({ key, kind: "allocation", label, goalId, ruleCents: rule, finalCents: final });
    }
  };

  const regular = goals.filter((g) => g.goalId !== remainderGoalId && g.goalId !== eventsGoalId && !cardGoals.has(g.goalId));
  const updates: { goalId: string; deadline: string }[] = [];

  for (const g of regular) {
    if (g.fixedCents != null && !g.deadline) {
      allocate(`goal:${g.goalId}`, g.name, g.goalId, Math.max(0, g.fixedCents));
    }
  }
  for (const g of regular) {
    if (!g.deadline) continue;
    const deadline = effectiveDeadline(g, month) as string;
    if (deadline !== g.deadline) updates.push({ goalId: g.goalId, deadline });
    let rule = 0;
    if (g.targetCents != null && g.currentCents < g.targetCents) {
      rule = Math.max(0, Math.round((g.targetCents - g.currentCents) / monthsUntil(month, deadline)));
    }
    allocate(`goal:${g.goalId}`, g.name, g.goalId, rule);
  }
  if (eventsGoalId) {
    const m = parts(month).m;
    const total = events.filter((e) => e.month === m).reduce((s, e) => s + e.amountCents, 0);
    allocate("events", EVENTS_LABEL, eventsGoalId, total);
  }

  // 4. Resto
  const remainder = Math.max(0, available);
  distributed += remainder;
  lines.push({
    key: "remainder",
    kind: "allocation",
    label: goals.find((g) => g.goalId === remainderGoalId)?.name ?? "Fundo de Emergência",
    goalId: remainderGoalId,
    ruleCents: remainder,
    finalCents: remainder,
  });

  return { lines, totalIncomeCents, distributedCents: distributed, deficitCents: deficit, goalDeadlineUpdates: updates };
}
