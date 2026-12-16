import "server-only";
import { applyGoalQuery, goalsByIdQuery, rulesGoalsQuery } from "@/lib/goal-queries";
import { goalAccountId, type GoalAccountRef } from "@/lib/goal-scope";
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

export type CloseRules = {
  accounts: { accountId: string; name: string; ownerMemberId: string | null; fixedAmount: number | null }[];
  goals: { goalId: string; name: string; isAnnual: boolean; deadline: string | null; fixedAmount: number | null }[];
  remainderGoalId: string | null;
  eventsGoalId: string | null;
};

/** Rules shown on the settings screen: all non-archived accounts and the goals of the shared account. */
export async function getRules(familyId: string): Promise<CloseRules> {
  const db = supabaseAdmin();
  const [accounts, accountRules, goalRules, settings] = await Promise.all([
    rows(
      db.from("bank_accounts").select("id,name,owner_member_id").eq("family_id", familyId).is("archived_at", null),
      "Não foi possível carregar as contas.",
    ),
    rows(db.from("monthly_close_account_rules").select("bank_account_id,fixed_amount").eq("family_id", familyId), "Não foi possível carregar as regras."),
    rows(db.from("monthly_close_goal_rules").select("goal_id,fixed_amount").eq("family_id", familyId), "Não foi possível carregar as regras."),
    rows(db.from("monthly_close_settings").select("remainder_goal_id,events_goal_id").eq("family_id", familyId), "Não foi possível carregar as definições."),
  ]);
  const shared = accounts.find((a) => a.owner_member_id == null);
  // goals has no family_id: the shared account (of this family) scopes them.
  const goals = shared
    ? await rows(applyGoalQuery(db.from("goals"), rulesGoalsQuery(String(shared.id))), "Não foi possível carregar as poupanças.")
    : [];
  const accRule = new Map(accountRules.map((r) => [String(r.bank_account_id), euros(r.fixed_amount)]));
  const goalRule = new Map(goalRules.map((r) => [String(r.goal_id), euros(r.fixed_amount)]));
  return {
    accounts: accounts.map((a) => ({
      accountId: String(a.id),
      name: String(a.name),
      ownerMemberId: (a.owner_member_id as string | null) ?? null,
      fixedAmount: accRule.get(String(a.id)) ?? null,
    })),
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

/** Replaces the rules of the family. Every id must belong to the family (accounts not archived). */
export async function putRules(familyId: string, input: RulesPutInput): Promise<void> {
  const db = supabaseAdmin();
  const accountIds = input.accounts.map((a) => a.accountId);
  const goalIds = [...new Set([...input.goals.map((g) => g.goalId), input.remainderGoalId, ...(input.eventsGoalId ? [input.eventsGoalId] : [])])];

  if (accountIds.length > 0) {
    const found = await rows(
      db.from("bank_accounts").select("id").eq("family_id", familyId).is("archived_at", null).in("id", accountIds),
      "Não foi possível validar as contas.",
    );
    if (found.length !== new Set(accountIds).size) throw new MonthlyCloseError(400, "Conta bancária não encontrada ou arquivada.");
  }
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
  await syncRules(db, "monthly_close_account_rules", "bank_account_id", familyId,
    input.accounts.map((a) => ({ id: a.accountId, fixed_amount: a.fixedAmount })),
    "Não foi possível guardar as regras das contas.");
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
