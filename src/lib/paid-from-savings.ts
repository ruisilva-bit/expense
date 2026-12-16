/**
 * SQL 31: `transactions.paid_from_savings` — an ordinary expense paid with savings (e.g. the land or
 * the car maintenance). Metadata only: it never links the row to a goal nor touches balances; the
 * dashboard keeps it out of the monthly fixed budget and shows it in "Pago com poupanças".
 *
 * Rules (POST and PATCH /api/transactions):
 *   - only a normal expense can be marked (`true` on income, transfers or goal movements → 400);
 *   - `false` is always accepted (on rows that cannot be marked it is a no-op);
 *   - an expense whose type changes to income loses the mark.
 * Pure (no I/O): shared by the server and the tests.
 */
import { effectiveTransactionMeta, type TransactionMetaSource } from "./tx-meta";

export const PAID_FROM_SAVINGS_ONLY_EXPENSES = "Só as despesas podem ser marcadas como pagas com poupanças.";

const kindOf = (type: unknown) => {
  const value = String(type ?? "").toLowerCase();
  if (value === "income") return "income";
  if (value === "expense") return "expense";
  return "transfer";
};

/** Whether a row (as stored, or as it will be after a patch) may carry paid_from_savings = true. */
export function canBePaidFromSavings(row: TransactionMetaSource & { type: string | null | undefined }): boolean {
  const meta = effectiveTransactionMeta(row);
  return kindOf(row.type) === "expense" && !meta.goalMoveType && !meta.transferId;
}

export type SavingsFlagPlan =
  | { ok: true; next: boolean; write: boolean }
  | { ok: false; status: 400; error: string };

/**
 * What to do with the flag on an update: `next` is the value the row must end with, `write` whether a
 * follow-up update is needed (it differs from the stored value).
 */
export function planSavingsFlag(
  existing: TransactionMetaSource & { type: string | null; paid_from_savings?: boolean | null },
  input: { type?: string | null; paid_from_savings?: boolean },
): SavingsFlagPlan {
  const current = existing.paid_from_savings === true;
  const eligible = canBePaidFromSavings({ ...existing, type: input.type ?? existing.type });
  if (input.paid_from_savings === true && !eligible) {
    return { ok: false, status: 400, error: PAID_FROM_SAVINGS_ONLY_EXPENSES };
  }
  const next = eligible ? (input.paid_from_savings ?? current) : false;
  return { ok: true, next, write: next !== current };
}
