// T405: thin wrapper. All the logic lives in SQL 22 (public.materialize_recurring_v1): idempotent,
// unique (recurring_id, recurring_occurrence_date), schedule advanced in the same transaction.
// Keep this function only while pg_cron is not scheduled (see supabase/sql/22b_schedule_materialize_recurring.sql);
// once the cron job exists, delete this folder and disable the function in the Supabase dashboard.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.2";

const url = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// T110: o runner só corre para chamadores que enviem o segredo em `x-cron-secret`.
// Falha fechada: sem CRON_SECRET configurado, nenhum pedido é aceite.
const encoder = new TextEncoder();

// Comparação em tempo constante (XOR acumulado sobre os bytes; sem curto-circuito).
const timingSafeEqual = (a: string, b: string) => {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const length = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < length; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
};

const isCronAuthorized = (req: Request) => {
  const expected = Deno.env.get("CRON_SECRET");
  if (!expected) return false;
  const provided = req.headers.get("x-cron-secret");
  if (provided === null) return false;
  return timingSafeEqual(provided, expected);
};

serve(async (req) => {
  if (!isCronAuthorized(req)) return new Response("Unauthorized", { status: 401 });

  const supabase = createClient(url, serviceKey);
  // p_today null => the SQL uses today in Europe/Lisbon; p_family_id null => every family.
  const { data, error } = await supabase.rpc("materialize_recurring_v1", { p_today: null, p_family_id: null });
  if (error) return new Response(error.message, { status: 500 });

  return new Response("Inserted occurrences " + Number(data ?? 0), { status: 200 });
});
