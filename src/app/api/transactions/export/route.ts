import { NextRequest, NextResponse } from "next/server";
import { ensureFamilyMember, getAccessibleAccountIds, getRequestUser } from "@/lib/api-auth";
import { toErrorResponse } from "@/lib/http/errors";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { TX_META_SELECT } from "@/lib/tx-meta";
import { parseQuery } from "@/lib/validation/parse";
import { exportTransactionsQuerySchema } from "@/lib/validation/export";
import { buildTransactionsCsv, exportFilename, type ExportTransaction } from "@/lib/transaction-export";

const PAGE_SIZE = 1000;
const MAX_EXPORT_ROWS = 20_000;

export async function GET(request: NextRequest) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = parseQuery(request.nextUrl, exportTransactionsQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, from, to, account_id: accountId } = parsed.data;

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  // Same visibility as the transactions listing: only accounts the user can see.
  const access = await getAccessibleAccountIds(familyId, user.id, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }
  const accessibleAccountIds = access.accountIds;
  if (accountId && !accessibleAccountIds.includes(accountId)) {
    return NextResponse.json({ error: "Não tem acesso a esta conta." }, { status: 403 });
  }
  const scopedAccountIds = accountId ? [accountId] : accessibleAccountIds;

  const admin = supabaseAdmin();
  const [accountsRes, categoriesRes, membersRes] = await Promise.all([
    scopedAccountIds.length
      ? admin.from("bank_accounts").select("id,name").eq("family_id", familyId).in("id", scopedAccountIds)
      : Promise.resolve({ data: [], error: null }),
    admin.from("categories").select("id,name").eq("family_id", familyId),
    admin.from("family_members").select("id,name").eq("family_id", familyId).neq("kind", "system"),
  ]);
  if (accountsRes.error) return toErrorResponse(accountsRes.error, { status: 400 });
  if (categoriesRes.error) return toErrorResponse(categoriesRes.error, { status: 400 });
  if (membersRes.error) return toErrorResponse(membersRes.error, { status: 400 });

  // Internal pagination in blocks of 1000; stops at the cap (one extra row detects an overflow).
  const rows: ExportTransaction[] = [];
  if (scopedAccountIds.length) {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const res = await admin
        .from("transactions")
        .select(`id,bank_account_id,assigned_to,amount,type,category_id,description,date,created_at,${TX_META_SELECT}`)
        .eq("family_id", familyId)
        .in("bank_account_id", scopedAccountIds)
        .gte("date", from)
        .lte("date", to)
        .order("date", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1);
      if (res.error) return toErrorResponse(res.error, { status: 400 });
      const block = (res.data ?? []) as unknown as ExportTransaction[];
      rows.push(...block);
      if (rows.length > MAX_EXPORT_ROWS) {
        return NextResponse.json(
          { error: `O período tem mais de ${MAX_EXPORT_ROWS.toLocaleString("pt-PT")} movimentos. Reduza o período e tente novamente.` },
          { status: 400 },
        );
      }
      if (block.length < PAGE_SIZE) break;
    }
  }

  const nameMap = (data: unknown, fallback: string) =>
    new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((row) => [row.id, row.name ?? fallback]));
  const accountNames = nameMap(accountsRes.data, "Conta");
  const categoryNames = nameMap(categoriesRes.data, "Sem categoria");
  const memberNames = nameMap(membersRes.data, "Membro");

  const csv = buildTransactionsCsv(rows, {
    accountName: (id) => accountNames.get(id),
    categoryName: (id) => categoryNames.get(id),
    memberName: (id) => memberNames.get(id),
  });

  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFilename(from, to)}"`,
      "Cache-Control": "no-store",
    },
  });
}
