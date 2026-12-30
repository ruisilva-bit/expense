import type { RpcCaller } from "@/server/finance/rpc-errors";
import { NextRequest, NextResponse } from "next/server";
import { ensureAccountAccess, ensureFamilyMember, getRequestUser } from "@/lib/api-auth";
import { normalizeIdempotencyKey } from "@/lib/goal-movement-idempotency";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { parseJsonBody, parseQuery } from "@/lib/validation/parse";
import { cardHistorySchema, cardRepaymentSchema } from "@/lib/validation/goal-card";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { toErrorResponse } from "@/lib/http/errors";

async function authorize(request: Request, familyId: string, goalId: string) {
  const { user, error } = await getRequestUser(request);
  if (!user) return { response: NextResponse.json({ error: error ?? "Sessão não iniciada." }, { status: 401 }) };
  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return { response: NextResponse.json({ error: membership.error }, { status: membership.status }) };
  const { data: goal, error: dbError } = await supabaseAdmin().from("goals")
    .select("id,bank_account_id").eq("id", goalId).maybeSingle();
  if (dbError) return { response: toErrorResponse(dbError) };
  if (!goal?.bank_account_id) return { response: NextResponse.json({ error: "Poupança não encontrada." }, { status: 404 }) };
  const access = await ensureAccountAccess(familyId, user.id, String(goal.bank_account_id));
  if (!access.ok) return { response: NextResponse.json({ error: access.error }, { status: access.status }) };
  return { user };
}

export async function GET(request: NextRequest) {
  const parsed = parseQuery(request.nextUrl, cardHistorySchema);
  if (!parsed.ok) return parsed.response;
  const auth = await authorize(request, parsed.data.familyId, parsed.data.goalId);
  if (auth.response) return auth.response;
  try {
    const movements = await fetchAllPages(async (page) => {
      const pageSize = 500;
      const { data, error } = await supabaseAdmin().from("goal_card_movements")
        .select("id,goal_id,kind,amount,movement_date,description,close_id,reverses_id,created_at")
        .eq("goal_id", parsed.data.goalId).order("created_at", { ascending: false }).order("id", { ascending: false })
        .range((page - 1) * pageSize, page * pageSize - 1);
      if (error) throw error;
      return { items: data ?? [], pageSize };
    });
    return NextResponse.json({ movements });
  } catch (error) { return toErrorResponse(error); }
}

const messages: Record<string, string> = {
  idempotency_conflict: "Esta chave de operação já foi usada com dados diferentes.",
  insufficient_card_pending: "O montante excede o valor do cartão por receber.",
  insufficient_goal_available: "O goal já não tem disponível suficiente para anular esta devolução.",
  repayment_already_voided: "Esta devolução já foi anulada.",
  card_account_unavailable: "A conta do cartão tem de ser uma conta conjunta ativa.",
  repayment_not_found: "Devolução não encontrada.",
  goal_not_found: "Poupança não encontrada.",
  invalid_repayment: "Os dados da devolução são inválidos.",
  account_access_denied: "Não tem acesso à conta desta poupança.",
  not_family_member: "Não pertence a esta família.",
};

// POST records a repayment; reversesId records a full reversal, keeping both journal entries.
export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, cardRepaymentSchema);
  if (!parsed.ok) return parsed.response;
  const operationId = normalizeIdempotencyKey(request.headers.get("Idempotency-Key"));
  if (!operationId) return NextResponse.json({ error: "É necessária uma chave Idempotency-Key UUID v4 para movimentos financeiros." }, { status: 400 });
  const input = parsed.data;
  const auth = await authorize(request, input.familyId, input.goalId);
  if (auth.response) return auth.response;
  const { data, error } = await (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc("apply_goal_card_repayment_v1", {
    p_user_id: auth.user!.id, p_family_id: input.familyId, p_goal_id: input.goalId,
    p_operation_id: operationId, p_amount_cents: Math.round(input.amount * 100),
    p_date: input.date, p_description: input.description ?? null, p_reverses_id: input.reversesId ?? null,
  });
  if (error) {
    const status = ({ HF400: 400, HF403: 403, HF404: 404, HF409: 409 } as Record<string, number>)[error.code ?? ""];
    if (status) return NextResponse.json({ error: messages[error.message ?? ""] ?? "Não foi possível registar a devolução.", code: error.message ?? "card_repayment_failed" }, { status });
    return toErrorResponse(error, { status: 503, publicMessage: "Não foi possível confirmar a devolução. Tente novamente com a mesma chave de operação." });
  }
  return NextResponse.json(data);
}
