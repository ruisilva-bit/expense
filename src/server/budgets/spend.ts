import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";

type RpcResult = { data: unknown; error: { code?: string | null; message?: string } | null };
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult>;

export type CategorySpend = { category_id: string; spent: number };

export class BudgetSpendError extends Error {
  /** True when category_spend_v1 is not installed yet (SQL 25 not applied). */
  readonly missing: boolean;
  readonly cause: unknown;

  constructor(message: string, missing: boolean, cause: unknown) {
    super(message);
    this.name = "BudgetSpendError";
    this.missing = missing;
    this.cause = cause;
  }
}

/**
 * Spend per expense category (SQL 25, category_spend_v1) over `accountIds` (the accounts the user may
 * see). `from`/`to` are inclusive dates; null = unbounded. Aggregation happens in SQL (no 1000-row cap).
 */
export async function getCategorySpend(input: {
  familyId: string;
  from: string | null;
  to: string | null;
  accountIds: string[];
}): Promise<CategorySpend[]> {
  if (!input.accountIds.length) return [];
  const rpc: Rpc = (fn, args) => (supabaseAdmin() as unknown as { rpc: Rpc }).rpc(fn, args);
  const { data, error } = await rpc("category_spend_v1", {
    p_family_id: input.familyId,
    p_from: input.from,
    p_to: input.to,
    p_account_ids: input.accountIds,
  });
  if (error) {
    const lower = (error.message ?? "").toLowerCase();
    const missing = error.code === "PGRST202" || (lower.includes("category_spend_v1") && lower.includes("schema cache"));
    throw new BudgetSpendError("Não foi possível calcular o gasto por categoria.", missing, error);
  }
  return ((data ?? []) as Array<{ category_id: string | null; spent: number | string | null }>)
    .filter((row): row is { category_id: string; spent: number | string | null } => Boolean(row.category_id))
    .map((row) => ({ category_id: row.category_id, spent: Number(row.spent ?? 0) || 0 }));
}
