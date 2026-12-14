// Cron-invoked function to materialize due recurring_transactions
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.2";

const url = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GOAL_TAG_REGEX = /\[goal:([0-9a-fA-F-]{36})\]/;
const LOAN_TAG_REGEX = /\[loan:([0-9a-fA-F-]{36})\]/;
const RECURRING_TAG_REGEX = /\s*\[recurring:([0-9a-fA-F-]{36}):(\d{4}-\d{2}-\d{2})\]\s*$/;

const asNumber = (value: unknown, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

// removido em T405 — cópia temporária de src/lib/recurrence.ts (T404; o Deno não importa src/).
// Mesmas regras do SQL 22 (recurrence_next_occurrence_v1): datas mensais/anuais ancoradas a
// anchor_day (31 jan → 28/29 fev → 31 mar; 29 fev anual → 28 fev), diário/semanal somam dias.
const normalizeFrequency = (value: string | null | undefined) => {
  const raw = (value ?? "").trim().toLowerCase();
  if (!raw) return { interval: 1, unit: "month" as const };

  const match =
    raw.match(/^every:(\d+):(day|days|week|weeks|month|months|year|years)$/) ??
    raw.match(/^every\s+(\d+)\s+(day|days|week|weeks|month|months|year|years)$/);
  if (match) {
    const interval = Math.max(1, Number(match[1] ?? 1));
    const unitRaw = match[2] ?? "month";
    return { interval, unit: (unitRaw.endsWith("s") ? unitRaw.slice(0, -1) : unitRaw) as "day" | "week" | "month" | "year" };
  }

  if (raw === "daily") return { interval: 1, unit: "day" as const };
  if (raw === "weekly") return { interval: 1, unit: "week" as const };
  if (raw === "monthly") return { interval: 1, unit: "month" as const };
  if (raw === "quarterly") return { interval: 3, unit: "month" as const };
  if (raw === "yearly") return { interval: 1, unit: "year" as const };

  return { interval: 1, unit: "month" as const };
};

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const nextOccurrenceDate = (current: string, frequency: string | null | undefined, anchorDay: number) => {
  const { interval, unit } = normalizeFrequency(frequency);
  const [year, month, day] = current.split("-").map(Number);
  if (unit === "day" || unit === "week") {
    const next = new Date(Date.UTC(year, month - 1, day + (unit === "week" ? interval * 7 : interval)));
    return next.toISOString().slice(0, 10);
  }
  const total = year * 12 + (month - 1) + (unit === "year" ? interval * 12 : interval);
  const nextYear = Math.floor(total / 12);
  const nextMonth = total - nextYear * 12 + 1;
  const nextDay = Math.min(Math.min(31, Math.max(1, anchorDay)), daysInMonth(nextYear, nextMonth));
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
};

const effectiveAnchorDay = (anchorDay: number | null | undefined, nextExecutionDate: string) =>
  Number.isInteger(anchorDay) && (anchorDay as number) >= 1 && (anchorDay as number) <= 31
    ? (anchorDay as number)
    : Number(nextExecutionDate.slice(8, 10));

// "Hoje" em Europe/Lisbon (como o SQL 22 e src/lib/recurrence.ts).
const todayInLisbon = () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};

const withRecurringTag = (description: string | null | undefined, recurringId: string, occurrenceDate: string) => {
  const clean = (description ?? "").replace(RECURRING_TAG_REGEX, "").trim();
  const tag = `[recurring:${recurringId}:${occurrenceDate}]`;
  return clean ? `${clean} ${tag}` : tag;
};

// T402: SQL 21 metadata columns written together with the tags (dual write). Inline copy of
// metaColumnsFromDescription / buildTransactionMeta (src/server/transactions/meta.ts; Deno cannot
// import it): recurring_id/recurring_occurrence_date from the data, goal/transfer/loan columns from
// the tags the rule's description already carries (first match wins, strict UUID as SQL 21).
const META_UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const META_GOAL_TAG = new RegExp(`\\[goal:(${META_UUID})\\]`);
const META_GOAL_MOVE_TAG = /\[goal-move:(allocate|release|spend)\]/;
const META_TRANSFER_TAG = new RegExp(`\\[transfer:(${META_UUID})(?::(source|dest))?\\]`);
const META_LOAN_TAG = new RegExp(`\\[loan:(${META_UUID})\\]`);

const recurringMetaColumns = (taggedDescription: string, recurringId: string, occurrenceDate: string) => {
  const transfer = taggedDescription.match(META_TRANSFER_TAG);
  return {
    goal_id: taggedDescription.match(META_GOAL_TAG)?.[1] ?? null,
    goal_move_type: taggedDescription.match(META_GOAL_MOVE_TAG)?.[1] ?? null,
    transfer_id: transfer?.[1] ?? null,
    transfer_side: transfer?.[2] ?? null,
    loan_id: taggedDescription.match(META_LOAN_TAG)?.[1] ?? null,
    recurring_id: recurringId,
    recurring_occurrence_date: occurrenceDate,
  };
};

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
  const today = todayInLisbon();
  const { data: recurs, error: recursError } = await supabase
    .from("recurring_transactions")
    .select("id,family_id,bank_account_id,assigned_to,amount,category_id,frequency,next_execution_date,anchor_day,description,created_by")
    .lte("next_execution_date", today);
  if (recursError) return new Response(recursError.message, { status: 400 });

  if (!recurs?.length) return new Response("No due recurrences", { status: 200 });

  const accountIds = [...new Set(recurs.map((row) => row.bank_account_id).filter(Boolean))];
  const categoryIds = [...new Set(recurs.map((row) => row.category_id).filter(Boolean))];

  const accountNames = new Map<string, string>();
  if (accountIds.length) {
    const { data: bankAccounts } = await supabase.from("bank_accounts").select("id,name").in("id", accountIds);
    (bankAccounts ?? []).forEach((account) => {
      accountNames.set(account.id, account.name ?? "Account");
    });
  }

  const categories = new Map<string, { name: string; type: string; affects_loan: boolean }>();
  if (categoryIds.length) {
    const { data: categoryRows } = await supabase
      .from("categories")
      .select("id,name,type,affects_loan")
      .in("id", categoryIds);
    (categoryRows ?? []).forEach((category) =>
      categories.set(category.id, {
        name: category.name ?? "Recurring",
        type: category.type ?? "expense",
        affects_loan: Boolean(category.affects_loan),
      })
    );
  }

  let processed = 0;
  const errors: string[] = [];

  for (const r of recurs) {
    await supabase.from("accounts").upsert({
      id: r.bank_account_id,
      name: accountNames.get(r.bank_account_id) ?? "Account",
      type: "personal",
    }, { onConflict: "id", ignoreDuplicates: true });

    const category = r.category_id ? categories.get(r.category_id) : null;
    const type = category?.type === "income" ? "income" : "expense";
    const categoryLabel = category?.name ?? "Recurring";
    const amount = asNumber(r.amount);
    let occurrenceDate = r.next_execution_date;
    const anchorDay = effectiveAnchorDay(r.anchor_day, r.next_execution_date);
    let insertedForRecurring = 0;
    let iteration = 0;

    while (occurrenceDate <= today) {
      iteration += 1;
      if (iteration > 5000) {
        errors.push(`safety:${r.id}:too many occurrences`);
        break;
      }

      const taggedDescription = withRecurringTag(r.description, r.id, occurrenceDate);
      const marker = `[recurring:${r.id}:${occurrenceDate}]`;
      const duplicateQuery = supabase
        .from("transactions")
        .select("id")
        .eq("family_id", r.family_id)
        .eq("bank_account_id", r.bank_account_id)
        .eq("date", occurrenceDate)
        .ilike("description", `%${marker}%`)
        .limit(1);

      const duplicate = await duplicateQuery.maybeSingle();
      if (duplicate.error) {
        errors.push(`dedupe:${r.id}:${duplicate.error.message}`);
        break;
      }

      if (!duplicate.data) {
        const insert = await supabase.from("transactions").insert({
          family_id: r.family_id,
          bank_account_id: r.bank_account_id,
          account_id: r.bank_account_id,
          assigned_to: r.assigned_to,
          amount,
          type,
          category_id: r.category_id,
          category: categoryLabel,
          description: taggedDescription,
          ...recurringMetaColumns(taggedDescription, r.id, occurrenceDate),
          date: occurrenceDate,
          created_by: r.created_by,
          user_id: r.created_by,
        });
        if (insert.error) {
          // SQL 22: unique (recurring_id, recurring_occurrence_date) — another caller already created it.
          if (/duplicate key|unique constraint/i.test(insert.error.message)) {
            occurrenceDate = nextOccurrenceDate(occurrenceDate, r.frequency, anchorDay);
            continue;
          }
          errors.push(`transaction:${r.id}:${insert.error.message}`);
          break;
        }

        // Atomic delta (SQL 16). Requires apply_account_balance_delta_v1 to be applied first.
        const delta = type === "income" ? amount : -amount;
        const balanceRpc = await supabase.rpc("apply_account_balance_delta_v1", {
          p_account_id: r.bank_account_id,
          p_delta: delta,
        });
        if (balanceRpc.error) {
          errors.push(`balance:${r.id}:${balanceRpc.error.message}`);
        }

        const goalMatch = (r.description ?? "").match(GOAL_TAG_REGEX);
        const goalId = goalMatch?.[1] ?? null;
        if (goalId && amount > 0) {
          const goalRes = await supabase.from("goals").select("id,current_amount").eq("id", goalId).maybeSingle();
          if (!goalRes.error && goalRes.data) {
            const currentAmount = asNumber(goalRes.data.current_amount);
            await supabase.from("goals").update({ current_amount: currentAmount + amount }).eq("id", goalId);
          }
        }

        if (type === "expense" && category?.affects_loan && amount > 0) {
          const loanMatch = (r.description ?? "").match(LOAN_TAG_REGEX);
          const loanId = loanMatch?.[1] ?? null;
          if (loanId) {
            const loanRpc = await supabase.rpc("apply_loan_remaining_delta_v1", {
              p_loan_id: loanId,
              p_delta: -amount,
            });
            if (loanRpc.error) {
              errors.push(`loan:${r.id}:${loanRpc.error.message}`);
            }
          }
        }

        insertedForRecurring += 1;
      }

      occurrenceDate = nextOccurrenceDate(occurrenceDate, r.frequency, anchorDay);
    }

    const recurringUpdate = await supabase
      .from("recurring_transactions")
      .update({ next_execution_date: occurrenceDate, anchor_day: anchorDay })
      .eq("id", r.id);
    if (recurringUpdate.error) {
      errors.push(`schedule:${r.id}:${recurringUpdate.error.message}`);
      continue;
    }

    processed += insertedForRecurring;
  }

  if (errors.length) {
    return new Response(`Inserted occurrences ${processed}. Errors: ${errors.join("; ")}`, { status: 207 });
  }

  return new Response("Inserted occurrences " + processed, { status: 200 });
});
