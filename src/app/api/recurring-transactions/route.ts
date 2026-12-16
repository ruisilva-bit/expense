import { NextRequest, NextResponse } from "next/server";
import {
  asNumber,
  ensureAccountAccess,
  ensureAccountsActive,
  ensureFamilyMember,
  getAccessibleAccountIds,
  getAccountMembershipMap,
  getAccount,
  getCategory,
  getRequestUser,
  todayIsoDate,
} from "@/lib/api-auth";
import {
  effectiveMemberIds,
  stripMemberTag,
  withMemberIdsTag,
} from "@/lib/member-tags";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { toErrorResponse, toPublicError } from "@/lib/http/errors";
import { parseJsonBody } from "@/lib/validation/parse";
import { deleteRecurringSchema, postRecurringSchema, updateRecurringSchema } from "@/lib/validation/recurring";
import { materializeRecurringForFamily } from "@/server/recurring/materialize";
import { loadDefaultMember } from "@/server/transactions/default-member-load";
import { anchorDayOf, normalizeFrequency } from "@/lib/recurrence";

type RecurringRow = {
  id: string;
  family_id: string;
  bank_account_id: string;
  assigned_to: string | null;
  amount: number | string | null;
  category_id: string | null;
  frequency: string | null;
  next_execution_date: string | null;
  /** SQL 22 (T404): day of month the monthly/yearly dates are anchored to; NULL until backfilled. */
  anchor_day?: number | null;
  description: string | null;
  created_at: string | null;
  created_by: string | null;
};
type FamilyMemberRow = { id: string; name: string | null; user_id?: string | null };
type CategoryRow = { id: string; name: string | null; color?: string | null };
type QueryError = { message: string } | null;
type CategoryQueryResult = { data: CategoryRow[] | null; error: QueryError };



const normalizeRow = (row: RecurringRow) => ({
  id: row.id,
  family_id: row.family_id,
  bank_account_id: row.bank_account_id,
  assigned_to: row.assigned_to,
  amount: asNumber(row.amount),
  category_id: row.category_id,
  frequency: normalizeFrequency(row.frequency),
  next_execution_date: row.next_execution_date ?? todayIsoDate(),
  description: row.description,
  created_at: row.created_at,
});

async function memberBelongsToFamily(memberId: string, familyId: string) {
  const admin = supabaseAdmin();
  const member = await admin
    .from("family_members")
    .select("id")
    .eq("id", memberId)
    .eq("family_id", familyId)
    .maybeSingle();
  if (member.error) return { ok: false as const, error: toPublicError(member.error) };
  if (!member.data) return { ok: false as const, error: "O membro não pertence a esta família." };
  return { ok: true as const };
}

export async function GET(request: NextRequest) {
  const familyId = (request.nextUrl.searchParams.get("familyId") ?? "").trim();
  if (!familyId) {
    return NextResponse.json({ error: "O identificador da família é obrigatório." }, { status: 400 });
  }

  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const access = await getAccessibleAccountIds(familyId, user.id);
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }
  const accessibleAccountIds = access.accountIds;
  if (!accessibleAccountIds.length) {
    return NextResponse.json({
      recurring: [],
      members: [],
      accounts: [],
      categories: [],
    });
  }

  const admin = supabaseAdmin();
  const recurringRes = await admin
    .from("recurring_transactions")
    .select("*")
    .eq("family_id", familyId)
    .in("bank_account_id", accessibleAccountIds)
    .order("next_execution_date", { ascending: true });

  if (recurringRes.error) {
    return toErrorResponse(recurringRes.error, { status: 400 });
  }

  // GET is read-only: materialization and duplicate cleanup only happen via POST action "recalculate".
  const categoriesRes = (await admin
    .from("categories")
    .select("id,name,color")
    .eq("family_id", familyId)) as CategoryQueryResult;

  const [membersRes, accountsRes] = await Promise.all([
    admin.from("family_members").select("id,name,user_id").eq("family_id", familyId),
    admin.from("bank_accounts").select("id,name").eq("family_id", familyId).in("id", accessibleAccountIds),
  ]);

  if (membersRes.error) return toErrorResponse(membersRes.error, { status: 400 });
  if (accountsRes.error) return toErrorResponse(accountsRes.error, { status: 400 });
  if (categoriesRes.error) return toErrorResponse(categoriesRes.error, { status: 400 });

  const familyMembers = (membersRes.data ?? []) as FamilyMemberRow[];
  const membersById = new Map(familyMembers.map((member) => [member.id, member.name]));
  const memberByUserId = new Map(
    familyMembers
      .filter((member) => Boolean(member.user_id))
      .map((member) => [member.user_id as string, member.id])
  );
  const accountsById = new Map((accountsRes.data ?? []).map((account) => [account.id, account.name]));
  const categoriesById = new Map((categoriesRes.data ?? []).map((category) => [category.id, category.name]));
  const accountMembership = await getAccountMembershipMap((accountsRes.data ?? []).map((account) => account.id as string));
  if (accountMembership.error) return NextResponse.json({ error: accountMembership.error }, { status: 400 });
  const realUserIds = Array.from(memberByUserId.keys());
  const accountsWithMeta = (accountsRes.data ?? []).map((account) => {
    const rows = accountMembership.map.get(account.id as string) ?? [];
    const visibleUserIds = rows.length
      ? Array.from(new Set(rows.map((row) => row.user_id).filter(Boolean)))
      : realUserIds;
    const memberIds = visibleUserIds
      .map((userId) => memberByUserId.get(userId))
      .filter((value): value is string => Boolean(value));
    return {
      id: account.id,
      name: account.name ?? "Conta",
      is_shared: memberIds.length > 1,
      member_ids: memberIds,
    };
  });

  const recurring = ((recurringRes.data ?? []) as RecurringRow[]).map((row) => {
    const normalized = normalizeRow(row);
    const memberIds = effectiveMemberIds(normalized.assigned_to, normalized.description);
    const memberNames = memberIds
      .map((memberId) => membersById.get(memberId))
      .filter((value): value is string => Boolean(value));
    return {
      ...normalized,
      member_name:
        memberNames.length > 1
          ? `Todos os membros (${memberNames.length})`
          : memberNames.length === 1
            ? memberNames[0]
            : null,
      account_name: accountsById.get(normalized.bank_account_id) ?? "Conta",
      category_name: normalized.category_id ? categoriesById.get(normalized.category_id) ?? "Categoria" : null,
      description: stripMemberTag(normalized.description),
    };
  });

  return NextResponse.json({
    recurring,
    members: familyMembers.map((member) => ({ id: member.id, name: member.name ?? "Membro" })),
    accounts: accountsWithMeta,
    categories: ((categoriesRes.data ?? []) as CategoryRow[]).map((category) => ({
      id: category.id,
      name: category.name ?? "Categoria",
      color: category.color ?? null,
    })),
  });
}

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, postRecurringSchema);
  if (!parsed.ok) return parsed.response;
  const payload = parsed.data;
  const familyId = payload.familyId;

  if (payload.action === "recalculate") {
    const membership = await ensureFamilyMember(familyId, user.id);
    if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

    const access = await getAccessibleAccountIds(familyId, user.id);
    if (access.error || !access.accountIds) {
      return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
    }
    if (!access.accountIds.length) {
      return NextResponse.json({ success: true, inserted_occurrences: 0, errors: [] as string[] });
    }

    const result = await materializeRecurringForFamily(familyId);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

    return NextResponse.json({
      success: true,
      inserted_occurrences: result.inserted,
      errors: [] as string[],
    });
  }

  const bankAccountId = payload.bank_account_id;
  const assignedTo = payload.assigned_to ?? "";
  const memberIds = Array.from(new Set(payload.member_ids ?? []));
  const amount = payload.amount;
  const categoryId = payload.category_id ?? "";
  const frequency = normalizeFrequency(payload.frequency);
  const nextExecutionDate = payload.next_execution_date ?? todayIsoDate();
  const description = payload.description ?? null;

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const accountAccess = await ensureAccountAccess(familyId, user.id, bankAccountId);
  if (!accountAccess.ok) {
    return NextResponse.json({ error: accountAccess.error }, { status: accountAccess.status });
  }

  const active = await ensureAccountsActive([bankAccountId]);
  if (!active.ok) return NextResponse.json({ error: active.error }, { status: active.status });

  const account = await getAccount(bankAccountId);
  if (account.error || !account.data) {
    return NextResponse.json({ error: account.error ?? "Conta bancária não encontrada." }, { status: 404 });
  }
  if (account.data.family_id !== familyId) {
    return NextResponse.json({ error: "A conta bancária não pertence a esta família." }, { status: 400 });
  }

  if (assignedTo) {
    const memberCheck = await memberBelongsToFamily(assignedTo, familyId);
    if (!memberCheck.ok) return NextResponse.json({ error: memberCheck.error }, { status: 400 });
  }
  for (const memberId of memberIds) {
    const memberCheck = await memberBelongsToFamily(memberId, familyId);
    if (!memberCheck.ok) return NextResponse.json({ error: memberCheck.error }, { status: 400 });
  }
  let effectiveAssignedTo = assignedTo || memberIds[0] || null;
  if (!effectiveAssignedTo) {
    // No member sent (the screen no longer asks): the account's owner, else the person registering.
    const fallback = await loadDefaultMember(familyId, bankAccountId, membership.membership);
    if (!fallback.ok) return toErrorResponse(fallback.cause, { status: 400, publicMessage: fallback.error });
    effectiveAssignedTo = fallback.memberId;
  }
  if (!effectiveAssignedTo) {
    return NextResponse.json({ error: "A despesa recorrente exige pelo menos um membro atribuído." }, { status: 400 });
  }
  const descriptionWithMembers = withMemberIdsTag(
    description,
    memberIds.length ? memberIds : effectiveAssignedTo ? [effectiveAssignedTo] : []
  );

  if (categoryId) {
    const category = await getCategory(categoryId);
    if (category.error || !category.data) {
      return NextResponse.json({ error: category.error ?? "Categoria não encontrada." }, { status: 404 });
    }
    if (category.data.family_id !== familyId) {
      return NextResponse.json({ error: "A categoria não pertence a esta família." }, { status: 400 });
    }
  }

  const admin = supabaseAdmin();
  const insert = await admin
    .from("recurring_transactions")
    .insert({
      family_id: familyId,
      bank_account_id: bankAccountId,
      assigned_to: effectiveAssignedTo,
      amount,
      category_id: categoryId || null,
      frequency,
      next_execution_date: nextExecutionDate,
      // T404 (SQL 22): monthly/yearly dates stay anchored to the first occurrence's day.
      anchor_day: anchorDayOf(nextExecutionDate),
      description: descriptionWithMembers,
      created_by: user.id,
    })
    .select("*")
    .single();

  if (insert.error || !insert.data) {
    return toErrorResponse(insert.error, { status: 400, publicMessage: "Não foi possível criar a transação recorrente." });
  }

  // T405: due occurrences (start date today or in the past) come from the SQL executor.
  const backfill = await materializeRecurringForFamily(familyId);
  if (!backfill.ok) return NextResponse.json({ error: backfill.error }, { status: 400 });

  const refreshed = await admin.from("recurring_transactions").select("*").eq("id", (insert.data as RecurringRow).id).single();
  const recurringRow = (refreshed.data ?? insert.data) as RecurringRow;

  return NextResponse.json(
    { recurring: normalizeRow(recurringRow), backfilled_occurrences: backfill.inserted },
    { status: 201 }
  );
}

export async function PATCH(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, updateRecurringSchema);
  if (!parsed.ok) return parsed.response;
  const payload = parsed.data;
  const recurringId = payload.recurringId;

  const admin = supabaseAdmin();
  const existingRes = await admin.from("recurring_transactions").select("*").eq("id", recurringId).maybeSingle();
  if (existingRes.error || !existingRes.data) {
    return toErrorResponse(existingRes.error, { status: 404, publicMessage: "Transação recorrente não encontrada." });
  }

  const existing = existingRes.data as RecurringRow;
  const membership = await ensureFamilyMember(existing.family_id, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const access = await getAccessibleAccountIds(existing.family_id, user.id);
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }
  const accessibleSet = new Set(access.accountIds);
  if (!accessibleSet.has(existing.bank_account_id)) {
    return NextResponse.json({ error: "Não tem acesso a esta conta." }, { status: 403 });
  }

  const nextAccountId = payload.bank_account_id || existing.bank_account_id;
  if (nextAccountId !== existing.bank_account_id) {
    const active = await ensureAccountsActive([nextAccountId]);
    if (!active.ok) return NextResponse.json({ error: active.error }, { status: active.status });
    const account = await getAccount(nextAccountId);
    if (account.error || !account.data) {
      return NextResponse.json({ error: account.error ?? "Conta bancária não encontrada." }, { status: 404 });
    }
    if (account.data.family_id !== existing.family_id) {
      return NextResponse.json({ error: "A conta bancária não pertence a esta família." }, { status: 400 });
    }
    if (!accessibleSet.has(nextAccountId)) {
      return NextResponse.json({ error: "Não tem acesso a esta conta." }, { status: 403 });
    }
  }

  const nextAssignedTo =
    payload.assigned_to !== undefined ? payload.assigned_to : existing.assigned_to;
  const requestedMemberIds =
    payload.member_ids !== undefined ? Array.from(new Set(payload.member_ids)) : null;
  const existingMemberIds = effectiveMemberIds(existing.assigned_to, existing.description);
  const nextMemberIds =
    requestedMemberIds
      ?? (payload.assigned_to !== undefined ? (nextAssignedTo ? [nextAssignedTo] : []) : existingMemberIds);
  const nextAssignedMember = nextAssignedTo || nextMemberIds[0] || null;
  if (!nextAssignedMember) {
    return NextResponse.json({ error: "A despesa recorrente exige pelo menos um membro atribuído." }, { status: 400 });
  }
  if (nextAssignedTo) {
    const memberCheck = await memberBelongsToFamily(nextAssignedTo, existing.family_id);
    if (!memberCheck.ok) return NextResponse.json({ error: memberCheck.error }, { status: 400 });
  }
  for (const memberId of nextMemberIds) {
    const memberCheck = await memberBelongsToFamily(memberId, existing.family_id);
    if (!memberCheck.ok) return NextResponse.json({ error: memberCheck.error }, { status: 400 });
  }

  const nextCategoryId =
    payload.category_id !== undefined ? payload.category_id : existing.category_id;
  if (nextCategoryId) {
    const category = await getCategory(nextCategoryId);
    if (category.error || !category.data) {
      return NextResponse.json({ error: category.error ?? "Categoria não encontrada." }, { status: 404 });
    }
    if (category.data.family_id !== existing.family_id) {
      return NextResponse.json({ error: "A categoria não pertence a esta família." }, { status: 400 });
    }
  }

  const updatePayload: Record<string, unknown> = {
    bank_account_id: nextAccountId,
    assigned_to: nextAssignedMember,
    category_id: nextCategoryId,
  };
  if (payload.amount !== undefined) updatePayload.amount = payload.amount;
  if (payload.frequency !== undefined) updatePayload.frequency = normalizeFrequency(payload.frequency);
  if (payload.next_execution_date !== undefined) {
    updatePayload.next_execution_date = payload.next_execution_date;
    // T404: a new start date is a new anchor (31 → 28/29 Feb → 31 Mar from here on).
    updatePayload.anchor_day = anchorDayOf(payload.next_execution_date);
  }
  const baseDescription =
    payload.description !== undefined ? payload.description : stripMemberTag(existing.description);
  updatePayload.description = withMemberIdsTag(
    baseDescription,
    nextMemberIds.length ? nextMemberIds : nextAssignedMember ? [nextAssignedMember] : []
  );

  const update = await admin
    .from("recurring_transactions")
    .update(updatePayload)
    .eq("id", recurringId)
    .select("*")
    .single();

  if (update.error || !update.data) {
    return toErrorResponse(update.error, { status: 400, publicMessage: "Não foi possível atualizar a transação recorrente." });
  }

  return NextResponse.json({ recurring: normalizeRow(update.data as RecurringRow) });
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, deleteRecurringSchema);
  if (!parsed.ok) return parsed.response;
  const { recurringId } = parsed.data;

  const admin = supabaseAdmin();
  const existingRes = await admin
    .from("recurring_transactions")
    .select("id,family_id")
    .eq("id", recurringId)
    .maybeSingle();
  if (existingRes.error || !existingRes.data) {
    return toErrorResponse(existingRes.error, { status: 404, publicMessage: "Transação recorrente não encontrada." });
  }

  const membership = await ensureFamilyMember(existingRes.data.family_id as string, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const access = await getAccessibleAccountIds(existingRes.data.family_id as string, user.id);
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }

  const accountLookup = await admin
    .from("recurring_transactions")
    .select("bank_account_id")
    .eq("id", recurringId)
    .maybeSingle();
  if (accountLookup.error || !accountLookup.data) {
    return toErrorResponse(accountLookup.error, { status: 404, publicMessage: "Transação recorrente não encontrada." });
  }
  if (!access.accountIds.includes((accountLookup.data.bank_account_id as string) ?? "")) {
    return NextResponse.json({ error: "Não tem acesso a esta conta." }, { status: 403 });
  }

  const del = await admin.from("recurring_transactions").delete().eq("id", recurringId);
  if (del.error) return toErrorResponse(del.error, { status: 400 });

  return NextResponse.json({ success: true });
}
