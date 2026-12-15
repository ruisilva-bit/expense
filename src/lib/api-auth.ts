import type { User } from "@supabase/supabase-js";
import { resolveStoredMemberKind } from "@/lib/member-kind-resolve";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { supabaseServer } from "@/lib/supabase-server";
import { toPublicError } from "@/lib/http/errors";
import { todayInTimeZone } from "@/lib/recurrence";

type FamilyMembershipRow = { id: string; role: "owner" | "member" | null; kind?: "human" | "system" | null };
type AccountRow = { id: string; family_id: string; name: string; balance: number | string | null };
type CategoryRow = { id: string; family_id: string; name: string; type: string | null; affects_loan: boolean | null };
type AccountMemberRoleRow = { account_id: string; user_id: string | null; role: "owner" | "member" | null };
type LoanRow = {
  id: string;
  family_id: string | null;
  name: string | null;
  remaining_amount: number | string | null;
  total_amount: number | string | null;
};
type VerifiedAccountAccessContext = {
  membership?: FamilyMembershipRow | null;
  familyAccountIds?: string[] | null;
};

// Kind comes from family_members.kind (no Auth lookup). Null is treated as "human" and logged.
function membershipKindOf(membership: FamilyMembershipRow, familyId: string, userId: string) {
  const { kind, missing } = resolveStoredMemberKind(membership.kind);
  if (missing) {
    console.warn(`family_members.kind is null; treating as "human" (family ${familyId}, user ${userId}).`);
  }
  return kind;
}

export async function getRequestUser(request: Request): Promise<{
  user: User | null;
  error: string | null;
}> {
  const admin = supabaseAdmin();
  const header = request.headers.get("authorization");

  if (header?.toLowerCase().startsWith("bearer ")) {
    const token = header.slice(7).trim();
    if (!token) return { user: null, error: "Falta o token de autenticação." };
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return { user: null, error: toPublicError(error, "Token inválido.") };
    return { user: data.user, error: null };
  }

  try {
    const supabase = await supabaseServer();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error || !user) return { user: null, error: "Sessão não iniciada." };
    return { user, error: null };
  } catch {
    return { user: null, error: "Sessão não iniciada." };
  }
}

export async function getFamilyMembership(familyId: string, userId: string) {
  const admin = supabaseAdmin();
  const res = await admin
    .from("family_members")
    .select("id,role,kind")
    .eq("family_id", familyId)
    .eq("user_id", userId)
    .maybeSingle();

  if (res.error) return { data: null, error: toPublicError(res.error) };
  return {
    data: (res.data as FamilyMembershipRow | null) ?? null,
    error: null,
  };
}

export async function ensureFamilyMember(familyId: string, userId: string) {
  const membership = await getFamilyMembership(familyId, userId);
  if (membership.error) return { ok: false as const, status: 400, error: membership.error };
  if (!membership.data) return { ok: false as const, status: 403, error: "Acesso negado." };
  return { ok: true as const, membership: membership.data };
}

export async function ensureFamilyOwner(familyId: string, userId: string) {
  const membership = await ensureFamilyMember(familyId, userId);
  if (!membership.ok) return membership;
  if (membership.membership.role !== "owner") {
    return { ok: false as const, status: 403, error: "Só os proprietários podem executar esta ação." };
  }
  return membership;
}

export async function getAccount(accountId: string) {
  const admin = supabaseAdmin();
  const res = await admin.from("bank_accounts").select("id,family_id,name,balance").eq("id", accountId).maybeSingle();
  if (res.error) return { data: null, error: toPublicError(res.error) };
  return { data: (res.data as AccountRow | null) ?? null, error: null };
}

export async function getCategory(categoryId: string) {
  const admin = supabaseAdmin();
  const res = await admin
    .from("categories")
    .select("id,family_id,name,type,affects_loan")
    .eq("id", categoryId)
    .maybeSingle();
  if (res.error) return { data: null, error: toPublicError(res.error) };
  return { data: (res.data as CategoryRow | null) ?? null, error: null };
}

export async function getLoan(loanId: string) {
  const admin = supabaseAdmin();
  const res = await admin
    .from("loans")
    .select("id,family_id,name,remaining_amount,total_amount")
    .eq("id", loanId)
    .maybeSingle();
  if (res.error) return { data: null, error: toPublicError(res.error) };
  return { data: (res.data as LoanRow | null) ?? null, error: null };
}

/**
 * Visibility/ownership rows of `account_members` (account_id = bank_accounts.id since SQL 23).
 * An account without rows is visible to every family member.
 */
export async function getAccountMembershipMap(accountIds: string[]) {
  const uniqueAccountIds = Array.from(new Set(accountIds.filter(Boolean)));
  if (!uniqueAccountIds.length) {
    return {
      map: new Map<string, Array<{ user_id: string; role: "owner" | "member" }>>(),
      error: null,
    };
  }

  const admin = supabaseAdmin();
  const res = await admin
    .from("account_members")
    .select("account_id,user_id,role")
    .in("account_id", uniqueAccountIds);

  if (res.error) {
    return {
      map: new Map<string, Array<{ user_id: string; role: "owner" | "member" }>>(),
      error: toPublicError(res.error),
    };
  }

  const map = new Map<string, Array<{ user_id: string; role: "owner" | "member" }>>();
  ((res.data ?? []) as AccountMemberRoleRow[]).forEach((row) => {
    if (!row.account_id || !row.user_id) return;
    const bucket = map.get(row.account_id) ?? [];
    bucket.push({ user_id: row.user_id, role: row.role === "owner" ? "owner" : "member" });
    map.set(row.account_id, bucket);
  });

  return {
    map,
    error: null,
  };
}

export async function getAccountVisibilityMap(accountIds: string[]) {
  const memberships = await getAccountMembershipMap(accountIds);
  if (memberships.error) {
    return {
      map: new Map<string, Set<string>>(),
      error: memberships.error,
    };
  }

  const map = new Map<string, Set<string>>();
  memberships.map.forEach((rows, accountId) => {
    const bucket = map.get(accountId) ?? new Set<string>();
    rows.forEach((row) => {
      bucket.add(row.user_id);
    });
    map.set(accountId, bucket);
  });

  return {
    map,
    error: null,
  };
}

export async function getAccessibleAccountIds(
  familyId: string,
  userId: string,
  verifiedContext?: VerifiedAccountAccessContext
) {
  const membership = verifiedContext?.membership
    ? { data: verifiedContext.membership, error: null }
    : await getFamilyMembership(familyId, userId);

  if (membership.error) {
    return { accountIds: null, error: membership.error };
  }
  if (!membership.data) {
    return { accountIds: [] as string[], error: null };
  }
  const verifiedMembership = membership.data;

  let accountIds = verifiedContext?.familyAccountIds
    ? Array.from(new Set(verifiedContext.familyAccountIds.filter(Boolean)))
    : null;

  if (!accountIds) {
    const admin = supabaseAdmin();
    const accountsRes = await admin.from("bank_accounts").select("id").eq("family_id", familyId);
    if (accountsRes.error) {
      return { accountIds: null, error: toPublicError(accountsRes.error) };
    }
    accountIds = (accountsRes.data ?? []).map((account) => account.id as string).filter(Boolean);
  }

  if (!accountIds.length) {
    return { accountIds: [] as string[], error: null };
  }
  if (membershipKindOf(verifiedMembership, familyId, userId) === "system") {
    return { accountIds, error: null };
  }

  const visibility = await getAccountVisibilityMap(accountIds);
  if (visibility.error) {
    return { accountIds: null, error: visibility.error };
  }

  const allowed = accountIds.filter((accountId) => {
    const bucket = visibility.map.get(accountId);
    if (!bucket || !bucket.size) return true;
    return bucket.has(userId);
  });

  return { accountIds: allowed, error: null };
}

/**
 * Write paths (new transactions, recurring, goals, loans, CSV import, transfer destinations) must not
 * touch an archived account (SQL 27/29). Answers 404 as if the account did not exist.
 * getAccessibleAccountIds deliberately still lists archived accounts: it is the visibility check for
 * reading history (transaction list, export, dashboard totals), which must keep their old movements.
 */
export async function ensureAccountsActive(accountIds: Array<string | null | undefined>) {
  const ids = Array.from(new Set(accountIds.filter((id): id is string => Boolean(id))));
  if (!ids.length) return { ok: true as const };
  const admin = supabaseAdmin();
  const res = await admin.from("bank_accounts").select("id,archived_at").in("id", ids);
  if (res.error) return { ok: false as const, status: 400, error: toPublicError(res.error) };
  const rows = (res.data ?? []) as Array<{ id: string; archived_at: string | null }>;
  if (rows.some((row) => row.archived_at)) {
    return { ok: false as const, status: 404, error: "Conta não encontrada." };
  }
  return { ok: true as const };
}

export async function ensureAccountAccess(familyId: string, userId: string, accountId: string) {
  const access = await getAccessibleAccountIds(familyId, userId);
  if (access.error || !access.accountIds) {
    return { ok: false as const, status: 400, error: access.error ?? "Não foi possível carregar o acesso às contas." };
  }
  if (!access.accountIds.includes(accountId)) {
    return { ok: false as const, status: 403, error: "Não tem acesso a esta conta." };
  }
  return { ok: true as const };
}

export async function ensureAccountOwner(
  familyId: string,
  userId: string,
  accountId: string,
  deniedMessage = "Só os proprietários da conta podem alterar a visibilidade da conta.",
  options: { allowSystem?: boolean } = {}
) {
  const allowSystem = options.allowSystem ?? true;
  const familyMembership = await getFamilyMembership(familyId, userId);
  if (familyMembership.error) {
    return { ok: false as const, status: 400, error: familyMembership.error };
  }
  if (!familyMembership.data) {
    return { ok: false as const, status: 403, error: "Acesso negado." };
  }
  if (membershipKindOf(familyMembership.data, familyId, userId) === "system") {
    if (allowSystem && familyMembership.data.role === "owner") {
      return { ok: true as const };
    }
    return { ok: false as const, status: 403, error: deniedMessage };
  }

  const memberships = await getAccountMembershipMap([accountId]);
  if (memberships.error) {
    return { ok: false as const, status: 400, error: memberships.error };
  }

  const rows = memberships.map.get(accountId) ?? [];
  if (!rows.some((row) => row.role === "owner")) {
    return ensureFamilyOwner(familyId, userId);
  }

  const isOwner = rows.some((row) => row.user_id === userId && row.role === "owner");
  if (!isOwner) {
    return { ok: false as const, status: 403, error: deniedMessage };
  }

  return { ok: true as const };
}

export function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** T404: today's calendar date in Europe/Lisbon (same "today" as SQL 22), not the server's local zone. */
export function todayIsoDate() {
  return todayInTimeZone();
}
