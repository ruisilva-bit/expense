import "server-only";
import type { CloseAccountRule, CloseEvent, CloseGoal, CloseIncomeInput, ClosePlan, ClosePlanInput } from "@/lib/monthly-close";
import { storedLinesToCloseLines, type StoredCloseLine } from "@/lib/close-view";
import { applyGoalQuery, closeGoalsQuery } from "@/lib/goal-queries";
import { fixedForMonth } from "@/lib/rule-versions";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { MonthlyCloseError, throwDbError } from "./errors";
import { loadRuleVersions } from "./rules";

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

/** Accounts (non-archived, with a fixed amount in force in `month`, SQL 33) + goals of the shared account + events + settings + previous incomes. */
export async function loadCloseInput(familyId: string, month: string): Promise<LoadedCloseInput> {
  const db = supabaseAdmin();

  const [accountRows, versions, settingsRows, eventRows, closeRows] = await Promise.all([
    rows(
      db.from("bank_accounts").select("id,name,owner_member_id").eq("family_id", familyId).is("archived_at", null).order("id"),
      "Não foi possível carregar as contas.",
    ),
    loadRuleVersions(familyId),
    rows(
      db.from("monthly_close_settings").select("remainder_goal_id,events_goal_id,meal_allowance_rules").eq("family_id", familyId),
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

  // The fixed amount of each account in force in `month` (a later change does not touch past months).
  const fixedByAccount = new Map<string, number>();
  for (const a of accountRows) {
    const cents = fixedForMonth(versions, String(a.id), month);
    if (cents !== null) fixedByAccount.set(String(a.id), cents);
  }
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
      // goals has no family_id: the shared account (already checked to be of the family) scopes them.
      rows(applyGoalQuery(db.from("goals"), closeGoalsQuery(shared.accountId)), "Não foi possível carregar as poupanças."),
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
      annualSince: g.annual_since ? String(g.annual_since).slice(0, 10) : null,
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
    mealAllowanceRules: (settings.meal_allowance_rules ?? []) as NonNullable<ClosePlanInput["mealAllowanceRules"]>,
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
        .in("kind", ["income", "card_credit"])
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

/** Lines of a confirmed close, as a read-only plan (cents). Keys are the ones stored with each line. */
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
      .select("position,key,kind,member_id,category_id,from_account_id,to_account_id,goal_id,label,rule_amount,final_amount")
      .eq("close_id", closeId)
      .order("position", { ascending: true }),
    "Não foi possível carregar as linhas do fecho.",
  );
  const lines = storedLinesToCloseLines(lineRows as unknown as StoredCloseLine[]);
  const totalIncomeCents = lines.filter((l) => l.kind === "income" || l.kind === "card_credit").reduce((s, l) => s + l.finalCents, 0);
  return { lines, totalIncomeCents, distributedCents: totalIncomeCents, deficitCents: 0, goalDeadlineUpdates: [] };
}
