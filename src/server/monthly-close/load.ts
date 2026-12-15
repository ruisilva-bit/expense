import "server-only";
import type { CloseAccountRule, CloseEvent, CloseGoal, CloseIncomeInput, ClosePlan, CloseLine, ClosePlanInput } from "@/lib/monthly-close";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { MonthlyCloseError, throwDbError } from "./errors";

export type LoadedCloseInput = Omit<ClosePlanInput, "incomes" | "overrides"> & {
  previousIncomes: CloseIncomeInput[];
  existingClose: { id: string; status: string } | null;
};

const toCents = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const SALARY_NAMES = ["salário", "subsídio de alimentação"];
const norm = (s: string) => s.trim().toLocaleLowerCase("pt-PT");

type Row = Record<string, unknown>;

async function rows(query: PromiseLike<{ data: unknown; error: { code?: string | null; message?: string } | null }>, fallback: string) {
  const res = await query;
  if (res.error) throwDbError(res.error, fallback);
  return (res.data ?? []) as Row[];
}

/** Accounts (non-archived, with a rule) + goals of the shared account + events + settings + previous incomes. */
export async function loadCloseInput(familyId: string, month: string): Promise<LoadedCloseInput> {
  const db = supabaseAdmin();

  const [accountRows, ruleRows, settingsRows, eventRows, closeRows] = await Promise.all([
    rows(
      db.from("bank_accounts").select("id,name,owner_member_id").eq("family_id", familyId).is("archived_at", null),
      "Não foi possível carregar as contas.",
    ),
    rows(
      db.from("monthly_close_account_rules").select("bank_account_id,fixed_amount").eq("family_id", familyId),
      "Não foi possível carregar as regras do fecho.",
    ),
    rows(
      db.from("monthly_close_settings").select("remainder_goal_id,events_goal_id").eq("family_id", familyId),
      "Não foi possível carregar as definições do fecho.",
    ),
    rows(
      db.from("monthly_close_events").select("name,month,amount").eq("family_id", familyId),
      "Não foi possível carregar os eventos.",
    ),
    rows(
      db
        .from("monthly_closes")
        .select("id,month,status")
        .eq("family_id", familyId)
        .eq("status", "confirmed")
        .order("month", { ascending: false }),
      "Não foi possível carregar os fechos.",
    ),
  ]);

  const fixedByAccount = new Map(ruleRows.map((r) => [String(r.bank_account_id), toCents(r.fixed_amount)]));
  const accounts: CloseAccountRule[] = accountRows
    .filter((a) => fixedByAccount.has(String(a.id)))
    .map((a) => ({
      accountId: String(a.id),
      ownerMemberId: (a.owner_member_id as string | null) ?? null,
      name: String(a.name),
      fixedCents: fixedByAccount.get(String(a.id)) as number,
    }));
  const shared = accounts.find((a) => a.ownerMemberId === null) ?? null;

  const settings = settingsRows[0] ?? {};
  const events: CloseEvent[] = eventRows.map((e) => ({
    name: String(e.name),
    month: Number(e.month),
    amountCents: toCents(e.amount),
  }));

  // Goals of the shared account.
  let goals: CloseGoal[] = [];
  if (shared) {
    const [goalRows, goalRuleRows] = await Promise.all([
      rows(
        db
          .from("goals")
          .select("id,name,current_amount,target_amount,deadline,is_annual")
          .eq("family_id", familyId)
          .eq("bank_account_id", shared.accountId),
        "Não foi possível carregar as poupanças.",
      ),
      rows(
        db.from("monthly_close_goal_rules").select("goal_id,fixed_amount").eq("family_id", familyId),
        "Não foi possível carregar as regras das poupanças.",
      ),
    ]);
    const fixedByGoal = new Map(goalRuleRows.map((r) => [String(r.goal_id), toCents(r.fixed_amount)]));

    const annualIds = goalRows.filter((g) => g.is_annual === true && g.deadline).map((g) => String(g.id));
    const lastSpend = new Map<string, string>();
    if (annualIds.length > 0) {
      const spendRows = await rows(
        db
          .from("transactions")
          .select("goal_id,date")
          .in("goal_id", annualIds)
          .eq("goal_move_type", "spend")
          .order("date", { ascending: false }),
        "Não foi possível carregar os movimentos das poupanças.",
      );
      for (const r of spendRows) {
        const id = String(r.goal_id);
        if (!lastSpend.has(id)) lastSpend.set(id, String(r.date).slice(0, 10));
      }
    }

    goals = goalRows.map((g) => ({
      goalId: String(g.id),
      name: String(g.name),
      currentCents: toCents(g.current_amount),
      targetCents: g.target_amount == null ? null : toCents(g.target_amount),
      deadline: g.deadline ? String(g.deadline).slice(0, 10) : null,
      isAnnual: g.is_annual === true,
      lastSpendDate: lastSpend.get(String(g.id)) ?? null,
      fixedCents: fixedByGoal.has(String(g.id)) ? (fixedByGoal.get(String(g.id)) as number) : null,
    }));
  }

  let remainderGoalId = (settings.remainder_goal_id as string | null) ?? null;
  if (!remainderGoalId) {
    remainderGoalId = goals.find((g) => norm(g.name) === norm("Fundo de Emergência"))?.goalId ?? null;
  }
  if (!remainderGoalId) {
    throw new MonthlyCloseError(409, "Defina a poupança que recebe o resto do mês (Fundo de Emergência) nas regras do fecho.");
  }

  const existing = closeRows.find((c) => String(c.month).slice(0, 10) === month);
  const existingClose = existing ? { id: String(existing.id), status: String(existing.status) } : null;

  const previousIncomes = await loadPreviousIncomes(familyId, closeRows, accounts);

  return {
    month,
    accounts,
    goals,
    events,
    remainderGoalId,
    eventsGoalId: (settings.events_goal_id as string | null) ?? null,
    previousIncomes,
    existingClose,
  };
}

async function loadPreviousIncomes(
  familyId: string,
  confirmedCloses: Row[],
  accounts: CloseAccountRule[],
): Promise<CloseIncomeInput[]> {
  const db = supabaseAdmin();
  const last = confirmedCloses[0];
  if (last) {
    const lines = await rows(
      db
        .from("monthly_close_lines")
        .select("member_id,category_id,label,final_amount,position")
        .eq("close_id", String(last.id))
        .eq("kind", "income")
        .order("position", { ascending: true }),
      "Não foi possível carregar os rendimentos do último fecho.",
    );
    return lines.map((l) => ({
      memberId: String(l.member_id),
      categoryId: String(l.category_id),
      label: String(l.label),
      amountCents: toCents(l.final_amount),
    }));
  }

  // No previous close: default lines (amount 0) for each human member with a personal account.
  const ownerIds = accounts.map((a) => a.ownerMemberId).filter((id): id is string => id !== null);
  if (ownerIds.length === 0) return [];
  const [members, categories] = await Promise.all([
    rows(
      db.from("family_members").select("id,kind").eq("family_id", familyId).in("id", ownerIds),
      "Não foi possível carregar os membros.",
    ),
    rows(
      db.from("categories").select("id,name,type").eq("family_id", familyId).eq("type", "income"),
      "Não foi possível carregar as categorias.",
    ),
  ]);
  const humans = new Set(members.filter((m) => (m.kind ?? "human") !== "system").map((m) => String(m.id)));
  const out: CloseIncomeInput[] = [];
  for (const memberId of ownerIds) {
    if (!humans.has(memberId)) continue;
    for (const wanted of SALARY_NAMES) {
      const cat = categories.find((c) => norm(String(c.name)) === wanted);
      if (cat) out.push({ memberId, categoryId: String(cat.id), label: String(cat.name), amountCents: 0 });
    }
  }
  return out;
}

const EVENTS_LABEL = "Presentes/Eventos do mês";

/** Lines of a confirmed close, as a read-only plan (cents). Keys are rebuilt as `computeClosePlan` makes them. */
export async function loadClosedPlan(familyId: string, closeId: string): Promise<ClosePlan | null> {
  const db = supabaseAdmin();
  const closes = await rows(
    db.from("monthly_closes").select("id").eq("id", closeId).eq("family_id", familyId).eq("status", "confirmed"),
    "Não foi possível carregar o fecho.",
  );
  if (closes.length === 0) return null;
  const lineRows = await rows(
    db
      .from("monthly_close_lines")
      .select("position,kind,member_id,category_id,from_account_id,to_account_id,goal_id,label,rule_amount,final_amount")
      .eq("close_id", closeId)
      .order("position", { ascending: true }),
    "Não foi possível carregar as linhas do fecho.",
  );
  const lastAllocation = lineRows.reduce((acc, r, i) => (r.kind === "allocation" ? i : acc), -1);
  const lines: CloseLine[] = lineRows.map((r, i) => {
    const kind = String(r.kind) as CloseLine["kind"];
    const label = String(r.label);
    const key =
      kind === "income"
        ? `income:${r.member_id}:${r.category_id}`
        : kind === "transfer"
          ? `transfer:${r.from_account_id ?? r.member_id}`
          : i === lastAllocation
            ? "remainder"
            : label === EVENTS_LABEL
              ? "events"
              : `goal:${r.goal_id}`;
    return {
      key,
      kind,
      label,
      memberId: (r.member_id as string | null) ?? undefined,
      categoryId: (r.category_id as string | null) ?? undefined,
      fromAccountId: (r.from_account_id as string | null) ?? undefined,
      toAccountId: (r.to_account_id as string | null) ?? undefined,
      goalId: (r.goal_id as string | null) ?? undefined,
      ruleCents: r.rule_amount == null ? null : toCents(r.rule_amount),
      finalCents: toCents(r.final_amount),
    };
  });
  const totalIncomeCents = lines.filter((l) => l.kind === "income").reduce((s, l) => s + l.finalCents, 0);
  return { lines, totalIncomeCents, distributedCents: totalIncomeCents, deficitCents: 0, goalDeadlineUpdates: [] };
}
