import { NextResponse } from "next/server";
import { getRequestUser } from "@/lib/api-auth";
import { parseJsonBody } from "@/lib/validation/parse";
import { uuidSchema } from "@/lib/validation/common";
import { voidBodySchema } from "@/lib/validation/monthly-close";
import { voidClose } from "@/server/monthly-close/confirm";
import { closeErrorResponse } from "@/server/monthly-close/errors";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });
  }
  const parsed = await parseJsonBody(request, voidBodySchema);
  if (!parsed.ok) return parsed.response;

  try {
    await voidClose({ userId: user.id, familyId: parsed.data.familyId }, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return closeErrorResponse(error);
  }
}
