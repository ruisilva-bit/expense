import { NextRequest, NextResponse } from "next/server";
import {
  ensureAccountAccess,
  ensureAccountOwner,
  ensureFamilyMember,
  getAccount,
  getAccountMembershipMap,
  getAccessibleAccountIds,
  getRequestUser,
} from "@/lib/api-auth";
import { activeAccounts } from "@/lib/account-filter";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { toErrorResponse, toPublicError } from "@/lib/http/errors";
import { INVALID_JSON_MESSAGE, parseJsonBody, parseWithSchema, type ParseResult } from "@/lib/validation/parse";
import {
  BALANCE_NOT_MANAGED_MESSAGE,
  createAccountSchema,
  deleteAccountSchema,
  hasBalanceField,
  updateAccountSchema,
} from "@/lib/validation/accounts";
import type { z } from "zod";

type FamilyUserRow = { id: string; user_id: string | null; role: "owner" | "member" | null; name: string | null };
// Balances are not exposed nor managed by the API (the DB keeps maintaining them internally).
type AccountPayload = { id: string; name: string; visible_user_ids: string[]; owner_user_ids: string[] };
type AccountUpdateRow = { id: string; family_id: string; name: string };

/** Like parseJsonBody, but a `balance` field gets its own clear 400 (balances are not managed by the app). */
async function parseAccountBody<T extends z.ZodType>(request: Request, schema: T): Promise<ParseResult<z.infer<T>>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: Response.json({ error: INVALID_JSON_MESSAGE, fields: [] }, { status: 400 }) };
  }
  if (hasBalanceField(raw)) {
    return {
      ok: false,
      response: Response.json(
        { error: BALANCE_NOT_MANAGED_MESSAGE, fields: [{ path: "balance", message: BALANCE_NOT_MANAGED_MESSAGE }] },
        { status: 400 }
      ),
    };
  }
  return parseWithSchema(schema, raw);
}

export async function GET(request: NextRequest) {
  const familyId = request.nextUrl.searchParams.get("familyId");
  if (!familyId) {
    return NextResponse.json({ error: "O identificador da família é obrigatório." }, { status: 400 });
  }

  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) {
    return NextResponse.json({ error: membership.error }, { status: membership.status });
  }

  const admin = supabaseAdmin();
  const [accountsRes, familyUsersRes] = await Promise.all([
    admin
      .from("bank_accounts")
      .select("id,name,archived_at")
      .eq("family_id", familyId)
      .order("created_at", { ascending: true }),
    admin.from("family_members").select("id,user_id,role,name").eq("family_id", familyId),
  ]);

  if (accountsRes.error) {
    return toErrorResponse(accountsRes.error, { status: 400 });
  }
  if (familyUsersRes.error) {
    return toErrorResponse(familyUsersRes.error, { status: 400 });
  }

  const includeArchived = request.nextUrl.searchParams.get("includeArchived") === "1";
  const allRows = (accountsRes.data ?? []) as Array<{
    id: string;
    name: string;
    archived_at: string | null;
  }>;
  const accountRows = includeArchived ? allRows : activeAccounts(allRows);
  const accountIds = accountRows.map((account) => account.id);

  const access = await getAccessibleAccountIds(familyId, user.id);
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }
  const allowedSet = new Set(access.accountIds);

  const accountMembership = await getAccountMembershipMap(accountIds);
  if (accountMembership.error) {
    return NextResponse.json({ error: accountMembership.error }, { status: 400 });
  }

  const familyUsers = ((familyUsersRes.data ?? []) as FamilyUserRow[])
    .filter((row) => Boolean(row.user_id))
    .map((row) => ({
      id: row.id,
      user_id: row.user_id as string,
      role: row.role ?? "member",
      name: row.name ?? "Member",
    }));
  const allRealUserIds = familyUsers.map((member) => member.user_id);
  const familyOwnerIds = familyUsers.filter((member) => member.role === "owner").map((member) => member.user_id);

  const accounts: AccountPayload[] = accountRows
    .filter((account) => allowedSet.has(account.id))
    .map((account) => {
      const rows = accountMembership.map.get(account.id) ?? [];
      const visibleUserIds = rows.length
        ? Array.from(new Set(rows.map((row) => row.user_id).filter(Boolean)))
        : allRealUserIds;
      const ownerUserIds = rows.filter((row) => row.role === "owner").map((row) => row.user_id);
      const dedupedOwnerIds = Array.from(
        new Set((ownerUserIds.length ? ownerUserIds : familyOwnerIds).filter((value): value is string => Boolean(value)))
      );
      const fallbackOwnerIds = visibleUserIds.includes(user.id) ? [user.id] : visibleUserIds.slice(0, 1);
      return {
        id: account.id,
        name: account.name,
        visible_user_ids: visibleUserIds,
        owner_user_ids: dedupedOwnerIds.length ? dedupedOwnerIds : fallbackOwnerIds,
      };
    });

  return NextResponse.json({ accounts, family_users: familyUsers });
}

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const parsed = await parseAccountBody(request, createAccountSchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, name } = parsed.data;

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) {
    return NextResponse.json({ error: membership.error }, { status: membership.status });
  }

  const admin = supabaseAdmin();
  const insert = await admin
    .from("bank_accounts")
    .insert({ family_id: familyId, name })
    .select("id,name,family_id")
    .single();

  if (insert.error || !insert.data) {
    return toErrorResponse(insert.error, { status: 400, publicMessage: "Não foi possível criar a conta." });
  }
  const createdAccount = insert.data as AccountUpdateRow;

  const ownerInsert = await admin.from("account_members").insert({
    account_id: createdAccount.id,
    user_id: user.id,
    role: "owner",
  });
  if (ownerInsert.error) {
    await admin.from("bank_accounts").delete().eq("id", createdAccount.id);
    return NextResponse.json(
      { error: `Conta criada, mas falhou a configuração da visibilidade do proprietário: ${toPublicError(ownerInsert.error)}` },
      { status: 400 }
    );
  }

  return NextResponse.json({ account: createdAccount }, { status: 201 });
}

export async function PATCH(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const parsed = await parseAccountBody(request, updateAccountSchema);
  if (!parsed.ok) return parsed.response;
  const { accountId, name, visible_user_ids: visibleUserIdsRaw, owner_user_ids: ownerUserIdsRaw } = parsed.data;
  const hasVisibilityUpdate = visibleUserIdsRaw !== undefined;
  const hasOwnerUpdate = ownerUserIdsRaw !== undefined;
  const hasAccessUpdate = hasVisibilityUpdate || hasOwnerUpdate;

  const account = await getAccount(accountId);
  if (account.error || !account.data) {
    return NextResponse.json({ error: account.error ?? "Conta não encontrada." }, { status: 404 });
  }

  const membership = await ensureFamilyMember(account.data.family_id, user.id);
  if (!membership.ok) {
    return NextResponse.json({ error: membership.error }, { status: membership.status });
  }

  if (name) {
    const accessCheck = await ensureAccountAccess(account.data.family_id, user.id, accountId);
    if (!accessCheck.ok) {
      return NextResponse.json({ error: accessCheck.error }, { status: accessCheck.status });
    }
  }

  const updatePayload: Record<string, unknown> = {};
  if (name) updatePayload.name = name;

  const admin = supabaseAdmin();
  if (hasAccessUpdate) {
    const ownerCheck = await ensureAccountOwner(account.data.family_id, user.id, accountId);
    if (!ownerCheck.ok) {
      return NextResponse.json({ error: ownerCheck.error }, { status: ownerCheck.status });
    }

    const [familyUsersRes, currentMembersRes] = await Promise.all([
      admin
        .from("family_members")
        .select("user_id")
        .eq("family_id", account.data.family_id)
        .not("user_id", "is", null),
      admin.from("account_members").select("user_id,role").eq("account_id", accountId),
    ]);
    if (familyUsersRes.error) {
      return toErrorResponse(familyUsersRes.error, { status: 400 });
    }
    if (currentMembersRes.error) {
      return toErrorResponse(currentMembersRes.error, { status: 400 });
    }

    const currentVisibleUserIds = Array.from(
      new Set((currentMembersRes.data ?? []).map((row) => row.user_id as string).filter(Boolean))
    );
    const currentOwnerUserIds = Array.from(
      new Set(
        (currentMembersRes.data ?? [])
          .filter((row) => row.role === "owner")
          .map((row) => row.user_id as string)
          .filter(Boolean)
      )
    );

    const visibleUserIds = Array.from(
      new Set(
        (
          hasVisibilityUpdate
            ? (visibleUserIdsRaw ?? []).map((value) => String(value).trim())
            : currentVisibleUserIds
        ).filter(Boolean)
      )
    );
    const ownerUserIds = Array.from(
      new Set(
        (hasOwnerUpdate ? (ownerUserIdsRaw ?? []).map((value) => String(value).trim()) : currentOwnerUserIds).filter(
          Boolean
        )
      )
    );

    const fallbackOwnerId = visibleUserIds.includes(user.id) ? user.id : visibleUserIds[0];
    if (!ownerUserIds.length && fallbackOwnerId) {
      ownerUserIds.push(fallbackOwnerId);
    }

    const validUserIds = new Set((familyUsersRes.data ?? []).map((row) => row.user_id as string));
    if (!visibleUserIds.length) {
      return NextResponse.json({ error: "Selecione pelo menos um utilizador com acesso." }, { status: 400 });
    }
    if (visibleUserIds.some((memberId) => !validUserIds.has(memberId))) {
      return NextResponse.json({ error: "Um ou mais utilizadores selecionados não pertencem a esta família." }, { status: 400 });
    }
    if (ownerUserIds.some((memberId) => !validUserIds.has(memberId))) {
      return NextResponse.json({ error: "Um ou mais proprietários selecionados não pertencem a esta família." }, { status: 400 });
    }
    if (!ownerUserIds.length) {
      return NextResponse.json({ error: "Cada conta tem de ter pelo menos um proprietário." }, { status: 400 });
    }
    if (ownerUserIds.some((memberId) => !visibleUserIds.includes(memberId))) {
      return NextResponse.json({ error: "Todos os proprietários também têm de ter acesso a esta conta." }, { status: 400 });
    }

    const removeRes = await admin.from("account_members").delete().eq("account_id", accountId);
    if (removeRes.error) {
      return toErrorResponse(removeRes.error, { status: 400 });
    }

    const ownerSet = new Set(ownerUserIds);
    const insertRows = visibleUserIds.map((memberId) => ({
      account_id: accountId,
      user_id: memberId,
      role: ownerSet.has(memberId) ? "owner" : "member",
    }));
    const insertRes = await admin.from("account_members").insert(insertRows);
    if (insertRes.error) {
      return toErrorResponse(insertRes.error, { status: 400 });
    }
  }

  let updatedAccount = account.data as AccountUpdateRow;
  if (Object.keys(updatePayload).length) {
    const update = await admin
      .from("bank_accounts")
      .update(updatePayload)
      .eq("id", accountId)
      .select("id,name,family_id")
      .single();

    if (update.error || !update.data) {
      return toErrorResponse(update.error, { status: 400, publicMessage: "Não foi possível atualizar a conta." });
    }
    updatedAccount = update.data as AccountUpdateRow;
  }

  const [familyUsersRes, accountMembersRes] = await Promise.all([
    admin
      .from("family_members")
      .select("user_id")
      .eq("family_id", account.data.family_id)
      .not("user_id", "is", null),
    admin.from("account_members").select("user_id,role").eq("account_id", accountId),
  ]);
  if (familyUsersRes.error) {
    return toErrorResponse(familyUsersRes.error, { status: 400 });
  }
  if (accountMembersRes.error) {
    return toErrorResponse(accountMembersRes.error, { status: 400 });
  }
  const fallbackVisibleIds = Array.from(new Set((familyUsersRes.data ?? []).map((row) => row.user_id as string)));
  const accountRows = (accountMembersRes.data ?? []).filter((row) => Boolean(row.user_id));
  const visibleUserIds = accountRows.length
    ? Array.from(new Set(accountRows.map((row) => row.user_id as string)))
    : fallbackVisibleIds;
  const ownerUserIds = Array.from(
    new Set(accountRows.filter((row) => row.role === "owner").map((row) => row.user_id as string).filter(Boolean))
  );
  const fallbackOwnerIds = fallbackVisibleIds.includes(user.id) ? [user.id] : fallbackVisibleIds.slice(0, 1);

  return NextResponse.json({
    account: {
      id: updatedAccount.id,
      family_id: updatedAccount.family_id,
      name: updatedAccount.name,
      visible_user_ids: visibleUserIds,
      owner_user_ids: ownerUserIds.length ? ownerUserIds : fallbackOwnerIds,
    },
  });
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const parsed = await parseJsonBody(request, deleteAccountSchema);
  if (!parsed.ok) return parsed.response;
  const { accountId } = parsed.data;

  const account = await getAccount(accountId);
  if (account.error || !account.data) {
    return NextResponse.json({ error: account.error ?? "Conta não encontrada." }, { status: 404 });
  }

  const membership = await ensureFamilyMember(account.data.family_id, user.id);
  if (!membership.ok) {
    return NextResponse.json({ error: membership.error }, { status: membership.status });
  }

  const ownerCheck = await ensureAccountOwner(
    account.data.family_id,
    user.id,
    accountId,
    "Só os proprietários da conta a podem eliminar.",
    { allowSystem: false }
  );
  if (!ownerCheck.ok) {
    return NextResponse.json({ error: ownerCheck.error }, { status: ownerCheck.status });
  }

  const admin = supabaseAdmin();
  const del = await admin.from("bank_accounts").delete().eq("id", accountId);
  if (del.error) {
    return toErrorResponse(del.error, { status: 400 });
  }

  return NextResponse.json({ success: true });
}
