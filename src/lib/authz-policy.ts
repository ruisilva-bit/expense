export type AccountPolicyInput = {
  /** Family-level role of the user (family_members.role). */
  familyRole: "owner" | "member";
  /** Users that own the account (account_members.role = owner; family owners when the account has no rows). */
  accountOwnerIds: string[];
  /** Users that can see the account. Empty means "no explicit visibility rows": everyone in the family. */
  accountVisibleIds: string[];
  userId: string;
  /** Member kind as used by the app (see member-kind-resolve.ts). */
  kind: "human" | "system" | null;
};

const isAccountOwner = (i: AccountPolicyInput) => Boolean(i.userId) && i.accountOwnerIds.includes(i.userId);

/** Only account owners delete accounts; system users never do. */
export function canDeleteAccount(i: AccountPolicyInput): boolean {
  if (i.kind === "system") return false;
  return isAccountOwner(i);
}

/** Only account owners change balances; system users never do. */
export function canEditAccountBalance(i: AccountPolicyInput): boolean {
  if (i.kind === "system") return false;
  return isAccountOwner(i);
}

/** Renaming needs access to the account (owner, or listed as visible, or no visibility rows at all). */
export function canRenameAccount(i: AccountPolicyInput): boolean {
  if (!i.userId) return false;
  if (isAccountOwner(i)) return true;
  if (!i.accountVisibleIds.length) return true;
  return i.accountVisibleIds.includes(i.userId);
}
