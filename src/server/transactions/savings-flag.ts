import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";

/**
 * SQL 31: sets transactions.paid_from_savings on one row, scoped by id AND family. Metadata only (no
 * balance, goal or loan effect), so it runs as a follow-up update after create/update_transaction_v1.
 */
export async function setPaidFromSavings(
  transactionId: string,
  familyId: string,
  value: boolean,
): Promise<{ ok: true } | { ok: false; cause: unknown }> {
  const res = await supabaseAdmin()
    .from("transactions")
    .update({ paid_from_savings: value })
    .eq("id", transactionId)
    .eq("family_id", familyId)
    .select("id");
  if (res.error) return { ok: false, cause: res.error };
  if (!res.data?.length) return { ok: false, cause: new Error("transaction not found for paid_from_savings") };
  return { ok: true };
}
