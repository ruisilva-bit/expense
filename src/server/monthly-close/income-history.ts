import "server-only";
import { getAccessibleAccountIds, type ensureFamilyMember } from "@/lib/api-auth";
import type { DashboardTxRow } from "@/lib/dashboard-month";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { buildIncomeHistory, type IncomeHistory } from "@/lib/income-history";
import { filterHumanMembers } from "@/lib/member-kind";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { TX_META_SELECT } from "@/lib/tx-meta";
import { MonthlyCloseError, throwDbError } from "./errors";

type Row = Record<string, unknown>;
type Res = { data: unknown; error: { code?: string | null; message?: string } | null };
type Membership = Extract<Awaited<ReturnType<typeof ensureFamilyMember>>, { ok: true }>["membership"];

const PAGE_SIZE = 1000;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/**
 * Income history of the family up to `month` (12 months + every year).
 * Rows: the incomes of every account the user can access, archived ones included (archiving an
 * account does not erase what someone earned). People: the human owners of personal accounts first.
 */
export async function loadIncomeHistory(
  familyId: string,
  userId: string,
  membership: Membership,
  month: string,
): Promise<IncomeHistory> {
  const access = await getAccessibleAccountIds(familyId, userId, { membership });
  if (access.error || !access.accountIds) {
    throw new MonthlyCloseError(400, access.error ?? "Não foi possível carregar o acesso às contas.");
  }
  const accountIds = access.accountIds;
  const db = supabaseAdmin();

  const [membersRes, accountsRes, categoriesRes] = (await Promise.all([
    db.from("family_members").select("id,name,user_id,created_at").eq("family_id", familyId).order("created_at", { ascending: true }),
    db.from("bank_accounts").select("id,name,owner_member_id,archived_at").eq("family_id", familyId).not("owner_member_id", "is", null),
    db.from("categories").select("id,name").eq("family_id", familyId),
  ])) as Res[];
  if (membersRes.error) throwDbError(membersRes.error, "Não foi possível carregar os membros.");
  if (accountsRes.error) throwDbError(accountsRes.error, "Não foi possível carregar as contas.");
  if (categoriesRes.error) throwDbError(categoriesRes.error, "Não foi possível carregar as categorias.");

  const members = await filterHumanMembers(
    ((membersRes.data ?? []) as Row[]).map((m) => ({ id: String(m.id), name: str(m.name), user_id: str(m.user_id) })),
  );
  const nameById = new Map(members.map((m) => [m.id, m.name ?? "Membro"]));
  const categoryName = new Map(((categoriesRes.data ?? []) as Row[]).map((c) => [String(c.id), str(c.name)]));

  // People: owners of active personal accounts, by account name; then owners of archived ones.
  const ownerAccounts = ((accountsRes.data ?? []) as Row[])
    .map((a) => ({ owner: String(a.owner_member_id), name: str(a.name) ?? "", archived: a.archived_at != null }))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, "pt-PT"));
  const people: { memberId: string; name: string }[] = [];
  for (const a of ownerAccounts) {
    if (!nameById.has(a.owner) || people.some((p) => p.memberId === a.owner)) continue;
    people.push({ memberId: a.owner, name: nameById.get(a.owner) as string });
  }

  let rows: DashboardTxRow[] = [];
  if (accountIds.length) {
    const raw = await fetchAllPages<Row>(async (page) => {
      const res = (await db
        .from("transactions")
        .select(`id,amount,type,date,reference_month,bank_account_id,assigned_to,category_id,description,${TX_META_SELECT}`)
        .eq("family_id", familyId)
        .in("bank_account_id", accountIds)
        .ilike("type", "income")
        .order("date", { ascending: true })
        .order("id", { ascending: true })
        .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)) as Res;
      if (res.error) throwDbError(res.error, "Não foi possível carregar os rendimentos.");
      return { items: (res.data ?? []) as Row[], pageSize: PAGE_SIZE };
    });
    rows = raw.map((r) => {
      const assignedTo = str(r.assigned_to);
      const categoryId = str(r.category_id);
      return {
        id: String(r.id),
        amount: r.amount as number | string | null,
        type: str(r.type),
        date: r.date ? String(r.date).slice(0, 10) : null,
        reference_month: r.reference_month ? String(r.reference_month).slice(0, 10) : null,
        bank_account_id: str(r.bank_account_id),
        assigned_to: assignedTo,
        member_name: assignedTo ? (nameById.get(assignedTo) ?? null) : null,
        category_id: categoryId,
        category_name: categoryId ? (categoryName.get(categoryId) ?? null) : null,
        category_color: null,
        description: str(r.description),
        goal_id: str(r.goal_id),
        goal_move_type: str(r.goal_move_type),
        transfer_id: str(r.transfer_id),
        transfer_side: str(r.transfer_side),
        loan_id: str(r.loan_id),
        recurring_id: str(r.recurring_id),
        recurring_occurrence_date: str(r.recurring_occurrence_date),
      };
    });
  }

  return buildIncomeHistory(rows, people, month);
}
