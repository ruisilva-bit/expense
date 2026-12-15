import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { toPublicError } from "@/lib/http/errors";

type RpcCaller = (fn: string, args: Record<string, unknown>) => PromiseLike<{
  data: unknown;
  error: { message?: string } | null;
}>;

export type MaterializeResult = { ok: true; inserted: number } | { ok: false; error: string };

/**
 * T405: the only executor of recurring occurrences is SQL 22 `materialize_recurring_v1`
 * (idempotent, unique (recurring_id, recurring_occurrence_date)). Returns how many occurrences it created.
 * `today` is optional; the SQL defaults to today in Europe/Lisbon.
 */
export async function materializeRecurringForFamily(familyId: string, today?: string): Promise<MaterializeResult> {
  const rpc: RpcCaller = (fn, args) => (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);
  const { data, error } = await rpc("materialize_recurring_v1", {
    p_today: today ?? null,
    p_family_id: familyId,
  });
  if (error) return { ok: false, error: toPublicError(error, "Não foi possível gerar as transações recorrentes.") };
  const inserted = Number(data);
  return { ok: true, inserted: Number.isFinite(inserted) ? inserted : 0 };
}
