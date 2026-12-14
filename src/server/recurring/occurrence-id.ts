/**
 * Deterministic id of a materialized recurring occurrence (moved here from the recurring route in
 * T404 so it can be tested against SQL 22). recurring_occurrence_id_v1 in
 * supabase/sql/22_materialize_recurring_v1.sql computes the SAME uuid: SHA-256 of
 * "<recurringId>:<YYYY-MM-DD>:<bankAccountId>", first 32 hex digits, version nibble 5, RFC 4122 variant.
 *
 * Pure (no "server-only") so it can be unit tested.
 */
import { createHash } from "node:crypto";

export function recurringOccurrenceId(recurringId: string, occurrenceDate: string, bankAccountId: string) {
  const base = createHash("sha256")
    .update(`${recurringId}:${occurrenceDate}:${bankAccountId}`)
    .digest("hex")
    .slice(0, 32)
    .split("");

  base[12] = "5";
  const variantNibble = Number.parseInt(base[16] ?? "0", 16);
  base[16] = ((variantNibble & 0x3) | 0x8).toString(16);

  const hex = base.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
