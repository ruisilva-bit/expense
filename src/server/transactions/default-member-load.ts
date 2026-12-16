import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { resolveDefaultMember, type DefaultMemberCandidate } from "./default-member";

export type DefaultMemberLoad =
  | { ok: true; memberId: string | null }
  | { ok: false; error: string; cause: unknown };

/**
 * Member to assign when a request names none (see default-member.ts): the account's owner, else the
 * requesting human, else the family's first human owner by created_at.
 */
export async function loadDefaultMember(
  familyId: string,
  accountId: string,
  requester: { id: string; kind?: "human" | "system" | null },
): Promise<DefaultMemberLoad> {
  const admin = supabaseAdmin();
  const [accountRes, membersRes] = await Promise.all([
    admin.from("bank_accounts").select("owner_member_id").eq("id", accountId).eq("family_id", familyId).maybeSingle(),
    admin.from("family_members").select("id,role,kind,created_at").eq("family_id", familyId),
  ]);
  if (accountRes.error) return { ok: false, error: "Não foi possível carregar a conta.", cause: accountRes.error };
  if (membersRes.error) return { ok: false, error: "Não foi possível carregar os membros.", cause: membersRes.error };
  const owner = (accountRes.data as { owner_member_id?: string | null } | null)?.owner_member_id ?? null;
  return {
    ok: true,
    memberId: resolveDefaultMember({
      accountOwnerMemberId: owner,
      requester,
      members: (membersRes.data ?? []) as DefaultMemberCandidate[],
    }),
  };
}
