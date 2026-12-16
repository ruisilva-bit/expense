import { NextRequest, NextResponse } from "next/server";
import {
  ensureFamilyMember,
  ensureFamilyOwner,
  getAccessibleAccountIds,
  getCategory,
  getRequestUser,
} from "@/lib/api-auth";
import { monthRange } from "@/lib/budget-month";
import { toErrorResponse } from "@/lib/http/errors";
import { todayInTimeZone } from "@/lib/recurrence";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { budgetsQuerySchema, deleteBudgetSchema, upsertBudgetSchema } from "@/lib/validation/budgets";
import { parseJsonBody, parseQuery } from "@/lib/validation/parse";
import { BudgetSpendError, getCategorySpend } from "@/server/budgets/spend";

const NOT_INSTALLED_MESSAGE = "Os orçamentos ainda não estão instalados. Nenhum valor foi alterado.";

type DbError = { code?: string | null; message?: string } | null;

/** SQL 25 not applied yet: the table is unknown to Postgres (42P01) or to the PostgREST schema cache. */
const isMissingTable = (error: DbError) =>
  error?.code === "42P01" ||
  error?.code === "PGRST205" ||
  (error?.message ?? "").toLowerCase().includes("category_budgets");

type BudgetRow = { id: string; category_id: string; monthly_amount: number | string };

export async function GET(request: NextRequest) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = parseQuery(request.nextUrl, budgetsQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { familyId } = parsed.data;
  const range = monthRange(parsed.data.month ?? todayInTimeZone());

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const access = await getAccessibleAccountIds(familyId, user.id, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }

  const budgetsRes = await supabaseAdmin()
    .from("category_budgets")
    .select("id,category_id,monthly_amount")
    .eq("family_id", familyId);
  if (budgetsRes.error) {
    if (isMissingTable(budgetsRes.error)) {
      return toErrorResponse(budgetsRes.error, { status: 503, publicMessage: NOT_INSTALLED_MESSAGE });
    }
    return toErrorResponse(budgetsRes.error, { status: 400 });
  }

  let spend;
  try {
    // Only the accounts this user may see (same visibility as the transactions listing).
    spend = await getCategorySpend({ familyId, from: range.from, to: range.to, accountIds: access.accountIds });
  } catch (error) {
    if (error instanceof BudgetSpendError) {
      return toErrorResponse(error.cause, {
        status: error.missing ? 503 : 400,
        publicMessage: error.missing ? NOT_INSTALLED_MESSAGE : error.message,
      });
    }
    return toErrorResponse(error, { status: 500 });
  }

  return NextResponse.json({
    month: range.month,
    from: range.from,
    to: range.to,
    can_edit: membership.membership.role === "owner",
    budgets: ((budgetsRes.data ?? []) as BudgetRow[]).map((row) => ({
      id: row.id,
      category_id: row.category_id,
      monthly_amount: Number(row.monthly_amount),
    })),
    spend,
  });
}

export async function PUT(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, upsertBudgetSchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, category_id: categoryId, monthly_amount: monthlyAmount } = parsed.data;

  // Only family owners edit budgets (MASTER_PLAN §8 default); members read.
  const owner = await ensureFamilyOwner(familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });

  const category = await getCategory(categoryId);
  if (category.error) return NextResponse.json({ error: category.error }, { status: 400 });
  if (!category.data) return NextResponse.json({ error: "Categoria não encontrada." }, { status: 404 });
  if (category.data.family_id !== familyId) {
    return NextResponse.json({ error: "A categoria não pertence à família selecionada." }, { status: 403 });
  }
  if ((category.data.type ?? "expense") !== "expense") {
    return NextResponse.json({ error: "Só as categorias de despesa podem ter orçamento." }, { status: 400 });
  }

  const res = await supabaseAdmin()
    .from("category_budgets")
    .upsert({ family_id: familyId, category_id: categoryId, monthly_amount: monthlyAmount }, { onConflict: "category_id" })
    .select("id,category_id,monthly_amount")
    .single();
  if (res.error) {
    if (isMissingTable(res.error)) {
      return toErrorResponse(res.error, { status: 503, publicMessage: NOT_INSTALLED_MESSAGE });
    }
    return toErrorResponse(res.error, { status: 400, publicMessage: "Não foi possível guardar o orçamento." });
  }
  const row = res.data as BudgetRow;
  return NextResponse.json({
    budget: { id: row.id, category_id: row.category_id, monthly_amount: Number(row.monthly_amount) },
  });
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, deleteBudgetSchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, category_id: categoryId } = parsed.data;

  const owner = await ensureFamilyOwner(familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });

  // Scoped by family: a category of another family is never touched.
  const res = await supabaseAdmin()
    .from("category_budgets")
    .delete()
    .eq("family_id", familyId)
    .eq("category_id", categoryId);
  if (res.error) {
    if (isMissingTable(res.error)) {
      return toErrorResponse(res.error, { status: 503, publicMessage: NOT_INSTALLED_MESSAGE });
    }
    return toErrorResponse(res.error, { status: 400, publicMessage: "Não foi possível remover o orçamento." });
  }
  return NextResponse.json({ success: true });
}
