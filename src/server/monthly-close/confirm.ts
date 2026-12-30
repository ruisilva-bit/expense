import "server-only";
import { ensureFamilyMember } from "@/lib/api-auth";
import { computeClosePlan, type CloseIncomeInput, type ClosePlan, type CloseLine } from "@/lib/monthly-close";
import { supabaseAdmin } from "@/lib/supabase-admin";
import {
  mapConfirmMonthlyCloseRpcError,
  mapVoidMonthlyCloseRpcError,
  monthlyCloseRpcErrorCode,
  type RpcCaller,
} from "@/server/finance/rpc-errors";
import { MonthlyCloseError, throwDbError } from "./errors";
import { loadCloseInput, type LoadedCloseInput } from "./load";

const rpc: RpcCaller = (fn, args) => (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);

export type IncomeRequest = { memberId: string; categoryId: string; label?: string; amountCents: number };

/**
 * Resolves the requested incomes against the family: the member must belong to the family (human),
 * the category must be an income category of the family. The label comes from the category name.
 */
export async function resolveIncomes(familyId: string, incomes: IncomeRequest[]): Promise<CloseIncomeInput[]> {
  if (incomes.length === 0) return [];
  const db = supabaseAdmin();
  const memberIds = [...new Set(incomes.map((i) => i.memberId))];
  const categoryIds = [...new Set(incomes.map((i) => i.categoryId))];
  const [members, categories] = await Promise.all([
    db.from("family_members").select("id,kind").eq("family_id", familyId).in("id", memberIds),
    db.from("categories").select("id,name,type").eq("family_id", familyId).in("id", categoryIds),
  ]);
  if (members.error) throwDbError(members.error, "Não foi possível carregar os membros.");
  if (categories.error) throwDbError(categories.error, "Não foi possível carregar as categorias.");
  const memberOk = new Map(((members.data ?? []) as { id: string; kind: string | null }[]).map((m) => [m.id, m.kind]));
  const catById = new Map(((categories.data ?? []) as { id: string; name: string; type: string | null }[]).map((c) => [c.id, c]));

  return incomes.map((inc) => {
    if (!memberOk.has(inc.memberId) || memberOk.get(inc.memberId) === "system") {
      throw new MonthlyCloseError(400, "O membro do rendimento não pertence a esta família.");
    }
    const cat = catById.get(inc.categoryId);
    if (!cat) throw new MonthlyCloseError(400, "A categoria do rendimento não pertence a esta família.");
    if (cat.type !== "income") throw new MonthlyCloseError(400, "Só as categorias de rendimento são permitidas.");
    return { memberId: inc.memberId, categoryId: inc.categoryId, label: cat.name, amountCents: inc.amountCents };
  });
}

/** Loads the input and computes the plan (preview). Incomes default to the previous close's. */
export async function previewClose(
  familyId: string,
  month: string,
  incomes?: IncomeRequest[],
  overrides: Record<string, number> = {},
): Promise<{ input: LoadedCloseInput; plan: ClosePlan }> {
  const input = await loadCloseInput(familyId, month);
  const resolved = incomes ? await resolveIncomes(familyId, incomes) : input.previousIncomes;
  const plan = computeClosePlan({
    month: input.month,
    incomes: resolved,
    accounts: input.accounts,
    goals: input.goals,
    events: input.events,
    remainderGoalId: input.remainderGoalId,
    eventsGoalId: input.eventsGoalId,
    overrides,
    mealAllowanceRules: input.mealAllowanceRules,
  });
  return { input, plan };
}

const euros = (cents: number) => cents / 100;

function toRpcLine(line: CloseLine, sharedAccountId: string | undefined) {
  const isAllocation = line.kind === "allocation";
  return {
    key: line.key,
    kind: line.kind,
    label: line.label,
    member_id: line.memberId ?? null,
    category_id: line.categoryId ?? null,
    from_account_id: isAllocation ? (sharedAccountId ?? null) : (line.fromAccountId ?? null),
    to_account_id: line.toAccountId ?? null,
    goal_id: line.goalId ?? null,
    rule_amount: line.ruleCents == null ? null : euros(line.ruleCents),
    final_amount: euros(line.finalCents),
  };
}

/**
 * Confirms the close. The plan is always recalculated here from the incomes and overrides (cents):
 * lines sent by a client are never trusted. Refuses a plan with a deficit.
 */
export async function confirmClose(
  ctx: { userId: string; familyId: string },
  month: string,
  incomes: IncomeRequest[],
  overrides: Record<string, number>,
): Promise<{ closeId: string }> {
  const { userId, familyId } = ctx;
  const membership = await ensureFamilyMember(familyId, userId);
  if (!membership.ok) throw new MonthlyCloseError(membership.status, membership.error);

  const { input, plan } = await previewClose(familyId, month, incomes, overrides);
  if (input.existingClose?.status === "confirmed") {
    throw new MonthlyCloseError(409, "Este mês já foi fechado.", undefined, "close_already_exists");
  }
  if (incomes.length === 0 || plan.totalIncomeCents <= 0) {
    throw new MonthlyCloseError(400, "Indique pelo menos um rendimento superior a zero.");
  }
  if (plan.deficitCents > 0) {
    throw new MonthlyCloseError(400, "Os rendimentos não chegam para as regras definidas.", undefined, "plan_has_deficit");
  }

  const shared = input.accounts.find((a) => a.ownerMemberId === null)?.accountId;
  const { data, error } = await rpc("confirm_monthly_close_v1", {
    p_user_id: userId,
    p_family_id: familyId,
    p_month: month,
    p_lines: plan.lines.map((l) => toRpcLine(l, shared)),
    p_goal_deadlines: plan.goalDeadlineUpdates.map((u) => ({ goal_id: u.goalId, deadline: u.deadline })),
  });
  if (error) {
    const mapped = mapConfirmMonthlyCloseRpcError(error);
    if (mapped.kind === "known") throw new MonthlyCloseError(mapped.status, mapped.message, undefined, monthlyCloseRpcErrorCode(error));
    throw new MonthlyCloseError(mapped.kind === "unexpected" ? 500 : mapped.status, mapped.message, error);
  }
  const closeId = (data as { close_id?: string } | null)?.close_id;
  if (!closeId) {
    throw new MonthlyCloseError(500, "Não foi possível confirmar o fecho mensal.", new Error("Unexpected confirm_monthly_close_v1 result"));
  }
  return { closeId };
}

/** Voids a close (void_monthly_close_v1). */
export async function voidClose(ctx: { userId: string; familyId: string }, closeId: string): Promise<{ closeId: string }> {
  const membership = await ensureFamilyMember(ctx.familyId, ctx.userId);
  if (!membership.ok) throw new MonthlyCloseError(membership.status, membership.error);
  const { error } = await rpc("void_monthly_close_v1", {
    p_user_id: ctx.userId,
    p_family_id: ctx.familyId,
    p_close_id: closeId,
  });
  if (error) {
    const mapped = mapVoidMonthlyCloseRpcError(error);
    if (mapped.kind === "known") throw new MonthlyCloseError(mapped.status, mapped.message, undefined, monthlyCloseRpcErrorCode(error));
    throw new MonthlyCloseError(mapped.kind === "unexpected" ? 500 : mapped.status, mapped.message, error);
  }
  return { closeId };
}
