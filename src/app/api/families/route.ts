import { NextResponse } from "next/server";
import { ensureFamilyOwner, getRequestUser } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { toErrorResponse, toPublicError } from "@/lib/http/errors";
import { parseJsonBody } from "@/lib/validation/parse";
import { createFamilySchema, deleteFamilySchema, updateFamilySchema } from "@/lib/validation/families";

type FamilyRow = { id: string; name: string; created_at?: string | null };
type MemberRow = { family_id: string; role: "owner" | "member" | null };

export async function GET(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const admin = supabaseAdmin();
  const membersRes = await admin
    .from("family_members")
    .select("family_id,role")
    .eq("user_id", user.id);

  if (membersRes.error) {
    return toErrorResponse(membersRes.error, { status: 400 });
  }

  const memberships = ((membersRes.data ?? []) as MemberRow[]).filter((row) => row.family_id);
  if (!memberships.length) {
    return NextResponse.json({ families: [] });
  }

  // If duplicated membership rows exist (legacy migrations), keep strongest role.
  const membershipByFamily = new Map<string, "owner" | "member">();
  for (const membership of memberships) {
    const current = membershipByFamily.get(membership.family_id);
    if (current === "owner") continue;
    if (membership.role === "owner") {
      membershipByFamily.set(membership.family_id, "owner");
      continue;
    }
    membershipByFamily.set(membership.family_id, "member");
  }

  const uniqueFamilyIds = Array.from(membershipByFamily.keys());
  const familiesRes = await admin
    .from("families")
    .select("id,name,created_at")
    .in("id", uniqueFamilyIds)
    .order("created_at", { ascending: false });

  if (familiesRes.error) {
    return toErrorResponse(familiesRes.error, { status: 400 });
  }

  const byId = new Map(
    ((familiesRes.data ?? []) as FamilyRow[]).map((family) => [family.id, family])
  );

  const families = uniqueFamilyIds
    .map((familyId) => {
      const family = byId.get(familyId);
      if (!family) return null;
      return {
        id: family.id,
        name: family.name,
        role: membershipByFamily.get(familyId) ?? "member",
      };
    })
    .filter(Boolean);

  return NextResponse.json({ families });
}

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const parsed = await parseJsonBody(request, createFamilySchema);
  if (!parsed.ok) return parsed.response;
  const { name } = parsed.data;

  const admin = supabaseAdmin();
  const familyInsert = await admin.from("families").insert({ name }).select("id,name").single();
  if (familyInsert.error || !familyInsert.data) {
    return toErrorResponse(familyInsert.error, { status: 400, publicMessage: "Não foi possível criar a família." });
  }

  const memberInsert = await admin.from("family_members").insert({
    family_id: familyInsert.data.id,
    user_id: user.id,
    name: user.email ?? "You",
    role: "owner",
  });

  if (memberInsert.error) {
    return NextResponse.json(
      {
        family: {
          id: familyInsert.data.id,
          name: familyInsert.data.name,
          role: "owner",
        },
        warning: `Família criada, mas falhou a configuração da adesão: ${toPublicError(memberInsert.error)}`,
      },
      { status: 201 }
    );
  }

  return NextResponse.json(
    {
      family: {
        id: familyInsert.data.id,
        name: familyInsert.data.name,
        role: "owner",
      },
    },
    { status: 201 }
  );
}

export async function PATCH(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const parsed = await parseJsonBody(request, updateFamilySchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, name } = parsed.data;

  const ownerCheck = await ensureFamilyOwner(familyId, user.id);
  if (!ownerCheck.ok) {
    return NextResponse.json({ error: ownerCheck.error }, { status: ownerCheck.status });
  }

  const admin = supabaseAdmin();
  const update = await admin
    .from("families")
    .update({ name })
    .eq("id", familyId)
    .select("id,name")
    .maybeSingle();

  if (update.error || !update.data) {
    return toErrorResponse(update.error, { status: 400, publicMessage: "Não foi possível atualizar a família." });
  }

  return NextResponse.json({ family: update.data });
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const parsed = await parseJsonBody(request, deleteFamilySchema);
  if (!parsed.ok) return parsed.response;
  const { familyId } = parsed.data;

  const ownerCheck = await ensureFamilyOwner(familyId, user.id);
  if (!ownerCheck.ok) {
    return NextResponse.json({ error: ownerCheck.error }, { status: ownerCheck.status });
  }

  const admin = supabaseAdmin();
  const del = await admin.from("families").delete().eq("id", familyId);
  if (del.error) {
    return toErrorResponse(del.error, { status: 400 });
  }

  return NextResponse.json({ success: true });
}
