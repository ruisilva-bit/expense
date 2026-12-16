import "server-only";
import { applyGoalQuery, goalsByIdQuery, rulesGoalsQuery } from "@/lib/goal-queries";
import { goalAccountId, type GoalAccountRef } from "@/lib/goal-scope";
import { monthOf } from "@/lib/dashboard-month";
import { todayInTimeZone } from "@/lib/recurrence";
import {
  applyRuleChange,
  applyRuleDelete,
  fixedForMonth,
  historyOf,
  RuleChangeError,
  type RuleChange,
  type RuleChangeResult,
  type RuleVersion,
} from "@/lib/rule-versions";
import { supabaseAdmin } from "@/lib/supabase-admin";
import type { RulesPutInput } from "@/lib/validation/monthly-close";
import { MonthlyCloseError, throwDbError } from "./errors";

type Row = Record<string, unknown>;
type Res = { data: unknown; error: { code?: string | null; message?: string } | null };

const euros = (v: unknown) => Number(v ?? 0);

async function rows(query: PromiseLike<Res>, fallback: string): Promise<Row[]> {
  const res = await query;
  if (res.error) throwDbError(res.error, fallback);
  return (res.data ?? []) as Row[];
}

async function check(query: PromiseLike<Res>, fallback: string) {
  const res = await query;
  if (res.error) throwDbError(res.error, fallback);
}

const VERSIONS_TABLE = "monthly_close_account_rule_versions";

/** Every version of the fixed amounts of the family's accounts (SQL 33), in cents. */
export async function loadRuleVersions(familyId: string): Promise<RuleVersion[]> {
  const data = await rows(
    supabaseAdmin().from(VERSIONS_TABLE).select("bank_account_id,effective_from,fixed_amount").eq("family_id", familyId),
    "Não foi possível carregar os valores fixos das contas.",
  );
  return data.map((r) => ({
    accountId: String(r.bank_account_id),
    effectiveFrom: String(r.effective_from).slice(0, 10),
    amountCents: Math.round(euros(r.fixed_amount) * 100),
  }));
}

export type CloseRules = {
  /** The month whose fixed amounts are shown (YYYY-MM-01). */
  month: string;
  accounts: {
    accountId: string;
    name: string;
    ownerMemberId: string | null;
    /** In force in `month` (euros); null = no rule that month. */
    fixedAmount: number | null;
    /** Every change, oldest first (euros). */
    history: { effectiveFrom: string; fixedAmount: number }[];
  }[];
  goals: { goalId: string; name: string; isAnnual: boolean; deadline: string | null; fixedAmount: number | null }[];
  remainderGoalId: string | null;
  eventsGoalId: string | null;
};

/** Rules shown on the settings screen: all non-archived accounts and the goals of the shared account. */
export async function getRules(familyId: string, month: string = monthOf(todayInTimeZone())): Promise<CloseRules> {
  const db = supabaseAdmin();
  const [accounts, versions, goalRules, settings] = await Promise.all([
    rows(
      db.from("bank_accounts").select("id,name,owner_member_id").eq("family_id", familyId).is("archived_at", null),
      "Não foi possível carregar as contas.",
    ),
    loadRuleVersions(familyId),
    rows(db.from("monthly_close_goal_rules").select("goal_id,fixed_amount").eq("family_id", familyId), "Não foi possível carregar as regras."),
    rows(db.from("monthly_close_settings").select("remainder_goal_id,events_goal_id").eq("family_id", familyId), "Não foi possível carregar as definições."),
  ]);
  const shared = accounts.find((a) => a.owner_member_id == null);
  // goals has no family_id: the shared account (of this family) scopes them.
  const goals = shared
    ? await rows(applyGoalQuery(db.from("goals"), rulesGoalsQuery(String(shared.id))), "Não foi possível carregar as poupanças.")
    : [];
  const goalRule = new Map(goalRules.map((r) => [String(r.goal_id), euros(r.fixed_amount)]));
  return {
    month,
    accounts: accounts.map((a) => {
      const id = String(a.id);
      const cents = fixedForMonth(versions, id, month);
      return {
        accountId: id,
        name: String(a.name),
        ownerMemberId: (a.owner_member_id as string | null) ?? null,
        fixedAmount: cents === null ? null : cents / 100,
        history: historyOf(versions, id).map((v) => ({ effectiveFrom: v.effectiveFrom, fixedAmount: v.amountCents / 100 })),
      };
    }),
    goals: goals.map((g) => ({
      goalId: String(g.id),
      name: String(g.name),
      isAnnual: g.is_annual === true,
      deadline: g.deadline ? String(g.deadline).slice(0, 10) : null,
      fixedAmount: goalRule.get(String(g.id)) ?? null,
    })),
    remainderGoalId: (settings[0]?.remainder_goal_id as string | null) ?? null,
    eventsGoalId: (settings[0]?.events_goal_id as string | null) ?? null,
  };
}

async function accountVersions(familyId: string, accountId: string): Promise<RuleVersion[]> {
  const found = await rows(
    supabaseAdmin().from("bank_accounts").select("id").eq("family_id", familyId).is("archived_at", null).eq("id", accountId),
    "Não foi possível validar a conta.",
  );
  if (found.length === 0) throw new MonthlyCloseError(400, "Conta bancária não encontrada ou arquivada.");
  return (await loadRuleVersions(familyId)).filter((v) => v.accountId === accountId);
}

/**
 * Writes a change of versions: upserts first, then deletes (no transaction: a failure leaves the old
 * history or a superset of it). Then mirrors the value in force this month in monthly_close_account_rules
 * (no longer read; kept so that a rollback of SQL 33 leaves the current value).
 */
async function writeVersions(familyId: string, accountId: string, change: RuleChangeResult) {
  const db = supabaseAdmin();
  const fallback = "Não foi possível guardar o valor fixo da conta.";
  if (change.upserts.length > 0) {
    await check(
      db.from(VERSIONS_TABLE).upsert(
        change.upserts.map((v) => ({
          bank_account_id: accountId,
          family_id: familyId,
          effective_from: v.effectiveFrom,
          fixed_amount: v.amountCents / 100,
        })),
        { onConflict: "bank_account_id,effective_from" },
      ),
      fallback,
    );
  }
  if (change.deletes.length > 0) {
    await check(
      db.from(VERSIONS_TABLE).delete().eq("family_id", familyId).eq("bank_account_id", accountId)
        .in("effective_from", change.deletes.map((v) => v.effectiveFrom)),
      fallback,
    );
  }
  const current = fixedForMonth(change.next, accountId, monthOf(todayInTimeZone()));
  await check(
    current === null
      ? db.from("monthly_close_account_rules").delete().eq("family_id", familyId).eq("bank_account_id", accountId)
      : db.from("monthly_close_account_rules").upsert(
          { bank_account_id: accountId, family_id: familyId, fixed_amount: current / 100 },
          { onConflict: "bank_account_id" },
        ),
    fallback,
  );
}

const toHistory = (change: RuleChangeResult) => change.next.map((v) => ({ effectiveFrom: v.effectiveFrom, fixedAmount: v.amountCents / 100 }));

function ruleError(error: unknown): never {
  if (error instanceof RuleChangeError) throw new MonthlyCloseError(400, error.message);
  throw error;
}

/** Changes the fixed amount of an account from a month on (or only in that month). Returns the new history. */
export async function changeAccountFixed(familyId: string, input: RuleChange) {
  const versions = await accountVersions(familyId, input.accountId);
  let change: RuleChangeResult;
  try {
    change = applyRuleChange(versions, input);
  } catch (error) {
    ruleError(error);
  }
  await writeVersions(familyId, input.accountId, change);
  return toHistory(change);
}

/** Deletes one version of the fixed amount of an account (never the last one). Returns the new history. */
export async function deleteAccountFixed(familyId: string, input: { accountId: string; effectiveFrom: string }) {
  const versions = await accountVersions(familyId, input.accountId);
  let change: RuleChangeResult;
  try {
    change = applyRuleDelete(versions, input.accountId, input.effectiveFrom);
  } catch (error) {
    ruleError(error);
  }
  await writeVersions(familyId, input.accountId, change);
  return toHistory(change);
}

/**
 * Replaces the fixed goals and the destinations of the family. The account fixed amounts are versioned by
 * month and change with changeAccountFixed / deleteAccountFixed (the schema refuses them here).
 */
export async function putRules(familyId: string, input: RulesPutInput): Promise<void> {
  const db = supabaseAdmin();
  const goalIds = [...new Set([...input.goals.map((g) => g.goalId), input.remainderGoalId, ...(input.eventsGoalId ? [input.eventsGoalId] : [])])];

  // goals has no family_id: each goal's account (bank_account_id, legacy account_id) must be of the family.
  const foundGoals = await rows(applyGoalQuery(db.from("goals"), goalsByIdQuery(goalIds)), "Não foi possível validar as poupanças.");
  const goalAccounts = [...new Set(foundGoals.map((g) => goalAccountId(g as GoalAccountRef)).filter((id): id is string => id !== null))];
  const familyAccounts = goalAccounts.length
    ? await rows(
        db.from("bank_accounts").select("id").eq("family_id", familyId).in("id", goalAccounts),
        "Não foi possível validar as poupanças.",
      )
    : [];
  const familyAccountIds = new Set(familyAccounts.map((a) => String(a.id)));
  const validGoals = foundGoals.filter((g) => {
    const accountId = goalAccountId(g as GoalAccountRef);
    return accountId !== null && familyAccountIds.has(accountId);
  });
  if (validGoals.length !== goalIds.length) throw new MonthlyCloseError(400, "Poupança não encontrada.");

  // Order matters (no transaction): upsert the new rows, delete only the stale ones, settings last.
  // A failure leaves the old rules or a superset of them, never an empty set.
  await syncRules(db, "monthly_close_goal_rules", "goal_id", familyId,
    input.goals.map((g) => ({ id: g.goalId, fixed_amount: g.fixedAmount })),
    "Não foi possível guardar as regras das poupanças.");

  await check(
    db.from("monthly_close_settings").upsert(
      {
        family_id: familyId,
        remainder_goal_id: input.remainderGoalId,
        events_goal_id: input.eventsGoalId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "family_id" },
    ),
    "Não foi possível guardar as definições.",
  );
}

async function syncRules(
  db: ReturnType<typeof supabaseAdmin>,
  table: string,
  pk: string,
  familyId: string,
  items: { id: string; fixed_amount: number }[],
  fallback: string,
) {
  if (items.length > 0) {
    await check(
      db.from(table).upsert(
        items.map((i) => ({ [pk]: i.id, family_id: familyId, fixed_amount: i.fixed_amount })),
        { onConflict: pk },
      ),
      fallback,
    );
  }
  const stale = await rows(db.from(table).select(pk).eq("family_id", familyId), fallback);
  const keep = new Set(items.map((i) => i.id));
  const drop = stale.map((r) => String(r[pk])).filter((id) => !keep.has(id));
  if (drop.length > 0) {
    await check(db.from(table).delete().eq("family_id", familyId).in(pk, drop), fallback);
  }
}

export type CloseEventRow = { id: string; name: string; month: number; day: number | null; amount: number };

const toEvent = (r: Row): CloseEventRow => ({
  id: String(r.id),
  name: String(r.name),
  month: Number(r.month),
  day: r.day == null ? null : Number(r.day),
  amount: euros(r.amount),
});

export async function listEvents(familyId: string): Promise<CloseEventRow[]> {
  const data = await rows(
    supabaseAdmin()
      .from("monthly_close_events")
      .select("id,name,month,day,amount")
      .eq("family_id", familyId)
      .order("month", { ascending: true })
      .order("day", { ascending: true }),
    "Não foi possível carregar os eventos.",
  );
  return data.map(toEvent);
}

export async function createEvent(
  familyId: string,
  e: { name: string; month: number; day?: number | null; amount: number },
): Promise<CloseEventRow> {
  const res = await supabaseAdmin()
    .from("monthly_close_events")
    .insert({ family_id: familyId, name: e.name, month: e.month, day: e.day ?? null, amount: e.amount })
    .select("id,name,month,day,amount")
    .single();
  if (res.error) throwDbError(res.error, "Não foi possível guardar o evento.");
  return toEvent(res.data as Row);
}

export async function updateEvent(
  familyId: string,
  id: string,
  e: { name: string; month: number; day?: number | null; amount: number },
): Promise<CloseEventRow> {
  const res = await supabaseAdmin()
    .from("monthly_close_events")
    .update({ name: e.name, month: e.month, day: e.day ?? null, amount: e.amount })
    .eq("id", id)
    .eq("family_id", familyId)
    .select("id,name,month,day,amount")
    .maybeSingle();
  if (res.error) throwDbError(res.error, "Não foi possível guardar o evento.");
  if (!res.data) throw new MonthlyCloseError(404, "Evento não encontrado.");
  return toEvent(res.data as Row);
}

export async function deleteEvent(familyId: string, id: string): Promise<void> {
  const res = await supabaseAdmin()
    .from("monthly_close_events")
    .delete()
    .eq("id", id)
    .eq("family_id", familyId)
    .select("id");
  if (res.error) throwDbError(res.error, "Não foi possível remover o evento.");
  if (!res.data || res.data.length === 0) throw new MonthlyCloseError(404, "Evento não encontrado.");
}
