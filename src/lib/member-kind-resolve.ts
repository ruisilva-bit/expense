export type FamilyMemberKind = "human" | "system";

export const MEMBER_KIND_METADATA_KEY = "homefund_member_kind";

/**
 * Decides the member kind from the auth user's `app_metadata` only.
 * `user_metadata` is writable by the user themselves and must never be trusted here.
 */
export function resolveMemberKind(appMetadata: unknown): FamilyMemberKind {
  if (appMetadata && typeof appMetadata === "object") {
    const value = (appMetadata as Record<string, unknown>)[MEMBER_KIND_METADATA_KEY];
    if (value === "system") return "system";
  }
  return "human";
}

/**
 * Reads the kind stored in `family_members.kind`. Anything other than "system" (including null,
 * for rows not yet backfilled by SQL 15) is treated as "human", the restrictive value.
 * `missing` is true when the stored value was null/unknown so callers can log it.
 */
export function resolveStoredMemberKind(value: unknown): { kind: FamilyMemberKind; missing: boolean } {
  if (value === "system") return { kind: "system", missing: false };
  if (value === "human") return { kind: "human", missing: false };
  return { kind: "human", missing: true };
}
