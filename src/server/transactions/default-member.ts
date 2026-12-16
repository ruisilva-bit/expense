/**
 * Default member of a transaction created without members (the screen no longer asks for them).
 * Pure: no "server-only", unit tested. The loader is in create.ts.
 *
 * - Personal account (owner_member_id set, human) → its owner.
 * - Shared account → the requesting user's member when human; otherwise (system user "Agent") the
 *   first human family owner by created_at, else the first human member.
 */
export type DefaultMemberCandidate = {
  id: string;
  role?: "owner" | "member" | null;
  kind?: "human" | "system" | null;
  created_at?: string | null;
};

const isHuman = (m: { kind?: string | null }) => m.kind !== "system";

export function resolveDefaultMember(input: {
  accountOwnerMemberId: string | null;
  requester: { id: string; kind?: "human" | "system" | null } | null;
  members: DefaultMemberCandidate[];
}): string | null {
  const { accountOwnerMemberId, requester, members } = input;
  if (accountOwnerMemberId) {
    const owner = members.find((m) => m.id === accountOwnerMemberId);
    if (owner && isHuman(owner)) return owner.id;
  }
  if (requester && isHuman(requester)) return requester.id;
  const humans = members
    .filter(isHuman)
    .slice()
    .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id.localeCompare(b.id));
  return (humans.find((m) => m.role === "owner") ?? humans[0])?.id ?? null;
}

/** True for an income/expense that names no member (assigned_to and member_ids empty). */
export function needsDefaultMember(input: { type: string; assigned_to?: string | null; member_ids?: string[] | null }): boolean {
  if (input.type !== "income" && input.type !== "expense") return false;
  if (input.assigned_to) return false;
  return !(input.member_ids ?? []).some((id) => String(id).trim() !== "");
}
