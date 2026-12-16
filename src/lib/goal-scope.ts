export type GoalAccountRef = {
  bank_account_id?: string | null;
  account_id?: string | null;
};

/**
 * Account that anchors a goal. New schema uses `bank_account_id`; legacy rows
 * only have `account_id` (migration 08 keeps legacy account ids as bank account ids).
 */
export function goalAccountId(goal: GoalAccountRef | null | undefined): string | null {
  if (!goal) return null;
  return goal.bank_account_id || goal.account_id || null;
}

/** True only if the goal exists and its account belongs to `familyId`. */
export function goalBelongsToFamily(
  goal: GoalAccountRef | null | undefined,
  accountFamilyId: string | null | undefined,
  familyId: string
): boolean {
  if (!goal || !accountFamilyId || !familyId) return false;
  return accountFamilyId === familyId;
}
