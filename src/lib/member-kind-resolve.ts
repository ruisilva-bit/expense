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
