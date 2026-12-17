import { NextRequest, NextResponse } from "next/server";
import { ensureFamilyMember, getAccessibleAccountIds, getAccountMembershipMap } from "@/lib/api-auth";
import {
  addMonths,
  analysisSeries,
  incomeLoadEnd,
  isSpendingRow,
  keepUpToMonthEnd,
  monthOf,
  spendingRowsOf,
  summarizeMonth,
  toCents,
  type DashboardAccountKey,
  type DashboardTxRow,
} from "@/lib/dashboard-month";
import { isYear, monthlySpendSeries, summarizeYear, yearLoadRange, yearMonths, type FixedAt } from "@/lib/dashboard-period";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { applyGoalQuery, dashboardGoalsQuery } from "@/lib/goal-queries";
import { toErrorResponse, toPublicError } from "@/lib/http/errors";
import { filterHumanMembers } from "@/lib/member-kind";
import { eventsForMonth } from "@/lib/month-events";
import { listEvents } from "@/server/monthly-close/rules";
import type { CloseAccountRule } from "@/lib/monthly-close";
import { fixedForMonth, type RuleVersion } from "@/lib/rule-versions";
import { daysInMonth, effectiveAnchorDay, nextOccurrenceDate, todayInTimeZone } from "@/lib/recurrence";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { supabaseServer } from "@/lib/supabase-server";
import { stripSystemTags } from "@/lib/transaction-export";
import { effectiveTransactionMeta, TX_META_SELECT } from "@/lib/tx-meta";

/**
 * T708: the visual dashboard of one month.
 *
 * GET /api/dashboard?familyId=…[&month=YYYY-MM-01][&scope=<accountId>|all]
 *   → { period: "month", month, scope, defaultScope, accounts, summary, pendingRecurring, savings,
 *       lastSixMonths, analysis (last 12 months), + what the "create transaction" wizard needs }.
 * GET /api/dashboard?familyId=…&period=year[&year=YYYY][&scope=…]
 *   → the same for the calendar year: summary of the year (fixed = sum of the 12 monthly fixed
 *     amounts), months (the 12 months of the year), analysis (the 12 months), pendingRecurring: null;
 *     no lastSixMonths.
 *
 * Fixed amounts are versioned by month (SQL 33): each month uses the version in force that month
 * (lastSixMonths[].fixedCents / months[].fixedCents can differ month to month). accounts[].fixedCents
 * and hasRule are the ones in force in the month shown (year view: the current month of the current
 * year, December of a past year).
 * GET /api/dashboard?familyId=…&analysis=year → { analysis } per calendar year (all history).
 *
 * Only the user's accessible, NON-archived accounts count (goals, recurring, rows). Account balances
 * are never part of the response.
 */

const PAGE_SIZE = 1000;
const SHARED_COLOR = "#0F8B7E";
// Rui, Jéssica (spec colours), then a fallback palette for any other personal account.
const PERSONAL_COLORS: Array<{ match: RegExp; color: string }> = [
  { match: /^rui\b/i, color: "#3D6BE0" },
  { match: /^j[ée]ssica\b/i, color: "#E08418" },
];
const EXTRA_COLORS = ["#5B5FD6", "#C0398A", "#B26A00", "#E2553A", "#7A8597"];
const GOAL_COLORS = ["#0F8B7E", "#3D6BE0", "#5B5FD6", "#B26A00", "#C0398A", "#E2553A", "#7A8597", "#E08418", "#2F7D32", "#8E5AC8"];

type Row = Record<string, unknown>;
type QueryResult = { data: unknown; error: { message: string; code?: string | null } | null };

const str = (value: unknown) => (value === null || value === undefined ? null : String(value));
const isMonth = (value: string | null): value is string => Boolean(value && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(value));

async function getUserFromAuthHeader(request: Request) {
  const admin = supabaseAdmin();
  const header = request.headers.get("authorization");
  if (!header || !header.toLowerCase().startsWith("bearer ")) {
    try {
      const supabase = await supabaseServer();
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();
      if (error || !user) return { user: null, error: "Falta o token de autenticação." };
      return { user, error: null };
    } catch {
      return { user: null, error: "Falta o token de autenticação." };
    }
  }

  const token = header.slice(7).trim();
  if (!token) return { user: null, error: "Falta o token de autenticação." };

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return { user: null, error: toPublicError(error, "Token inválido.") };
  return { user: data.user, error: null };
}

export type DashboardAccount = CloseAccountRule & { hasRule: boolean; color: string };

/** Shared account(s) first, then personal ones (Rui, Jéssica, others by name), each with its colour. */
function orderAccounts(accounts: Array<Omit<DashboardAccount, "color">>): DashboardAccount[] {
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "pt-PT");
  const shared = accounts.filter((a) => a.ownerMemberId === null).sort(byName);
  const personal = accounts
    .filter((a) => a.ownerMemberId !== null)
    .map((a) => ({ a, rank: PERSONAL_COLORS.findIndex((p) => p.match.test(a.name.trim())) }))
    .sort((x, y) => (x.rank < 0 ? 99 : x.rank) - (y.rank < 0 ? 99 : y.rank) || byName(x.a, y.a));
  let extra = 0;
  return [
    ...shared.map((a, i) => ({ ...a, color: i === 0 ? SHARED_COLOR : EXTRA_COLORS[extra++ % EXTRA_COLORS.length] })),
    ...personal.map(({ a, rank }) => ({
      ...a,
      color: rank >= 0 ? PERSONAL_COLORS[rank].color : EXTRA_COLORS[extra++ % EXTRA_COLORS.length],
    })),
  ];
}

async function loadRows(input: {
  familyId: string;
  accountIds: string[];
  from: string | null;
  to: string;
  categoryById: Map<string, { name: string; color: string | null }>;
  memberNameById: Map<string, string>;
}): Promise<DashboardTxRow[]> {
  if (!input.accountIds.length) return [];
  const admin = supabaseAdmin();
  const raw = await fetchAllPages<Row>(async (page) => {
    let query = admin
      .from("transactions")
      .select(`id,amount,type,date,reference_month,bank_account_id,assigned_to,category_id,description,paid_from_savings,${TX_META_SELECT}`)
      .eq("family_id", input.familyId)
      .in("bank_account_id", input.accountIds)
      .lte("date", input.to);
    if (input.from) query = query.gte("date", input.from);
    const res = (await query
      .order("date", { ascending: true })
      .order("id", { ascending: true })
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)) as QueryResult;
    if (res.error) throw res.error;
    return { items: (res.data ?? []) as Row[], pageSize: PAGE_SIZE };
  });
  return raw.map((r) => {
    const categoryId = str(r.category_id);
    const category = categoryId ? input.categoryById.get(categoryId) : undefined;
    const assignedTo = str(r.assigned_to);
    return {
      id: String(r.id),
      amount: r.amount as number | string | null,
      type: str(r.type),
      date: r.date ? String(r.date).slice(0, 10) : null,
      reference_month: r.reference_month ? String(r.reference_month).slice(0, 10) : null,
      bank_account_id: str(r.bank_account_id),
      assigned_to: assignedTo,
      member_name: assignedTo ? (input.memberNameById.get(assignedTo) ?? null) : null,
      category_id: categoryId,
      category_name: category?.name ?? null,
      category_color: category?.color ?? null,
      description: str(r.description),
      goal_id: str(r.goal_id),
      goal_move_type: str(r.goal_move_type),
      transfer_id: str(r.transfer_id),
      transfer_side: str(r.transfer_side),
      loan_id: str(r.loan_id),
      recurring_id: str(r.recurring_id),
      recurring_occurrence_date: str(r.recurring_occurrence_date),
      paid_from_savings: r.paid_from_savings === true,
    };
  });
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const familyId = params.get("familyId");
  if (!familyId) {
    return NextResponse.json({ error: "O identificador da família é obrigatório." }, { status: 400 });
  }
  const today = todayInTimeZone();
  const monthParam = params.get("month");
  const month = isMonth(monthParam) ? monthParam : monthOf(today);
  const analysisMode = params.get("analysis") === "year" ? "year" : null;
  const period = params.get("period") === "year" ? "year" : "month";
  const yearParam = params.get("year");
  if (period === "year" && yearParam !== null && !isYear(yearParam)) {
    return NextResponse.json({ error: "Ano inválido (use AAAA)." }, { status: 400 });
  }
  const year = yearParam ?? today.slice(0, 4);

  const { user, error: userError } = await getUserFromAuthHeader(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }
  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) {
    return NextResponse.json({ error: membership.error }, { status: membership.status });
  }
  const access = await getAccessibleAccountIds(familyId, user.id, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }
  const accessibleAccountIds = access.accountIds;

  const admin = supabaseAdmin();
  const accountsQuery = accessibleAccountIds.length
    ? admin
        .from("bank_accounts")
        .select("id,name,owner_member_id")
        .eq("family_id", familyId)
        .in("id", accessibleAccountIds)
        .is("archived_at", null)
    : Promise.resolve({ data: [], error: null });

  const [membersRes, accountsRes, rulesRes, categoriesRes] = (await Promise.all([
    admin.from("family_members").select("id,name,user_id").eq("family_id", familyId),
    accountsQuery,
    admin.from("monthly_close_account_rule_versions").select("bank_account_id,effective_from,fixed_amount").eq("family_id", familyId),
    admin.from("categories").select("id,name,type,affects_loan,color").eq("family_id", familyId),
  ])) as QueryResult[];
  for (const res of [membersRes, accountsRes, rulesRes, categoriesRes]) {
    if (res.error) return toErrorResponse(res.error, { status: 400 });
  }

  const members = await filterHumanMembers(
    ((membersRes.data ?? []) as Row[]).map((m) => ({ id: String(m.id), name: str(m.name), user_id: str(m.user_id) }))
  );
  const memberNameById = new Map(members.map((m) => [m.id, m.name ?? "Membro"]));
  const categories = ((categoriesRes.data ?? []) as Row[]).map((c) => ({
    id: String(c.id),
    name: str(c.name) ?? "Sem categoria",
    type: str(c.type),
    affects_loan: c.affects_loan === true,
    color: str(c.color),
  }));
  const categoryById = new Map(categories.map((c) => [c.id, { name: c.name, color: c.color }]));

  const versions: RuleVersion[] = ((rulesRes.data ?? []) as Row[]).map((r) => ({
    accountId: String(r.bank_account_id),
    effectiveFrom: String(r.effective_from).slice(0, 10),
    amountCents: toCents(r.fixed_amount) ?? 0,
  }));
  const fixedAt: FixedAt = (accountId, m) => fixedForMonth(versions, accountId, m) ?? 0;
  // The month whose fixed amounts describe the accounts (hero, ring, per-account availability).
  const referenceMonth = period === "year" ? (year === today.slice(0, 4) ? monthOf(today) : `${year}-12-01`) : month;
  const accounts = orderAccounts(
    ((accountsRes.data ?? []) as Row[]).map((a) => {
      const cents = fixedForMonth(versions, String(a.id), referenceMonth);
      return {
        accountId: String(a.id),
        ownerMemberId: str(a.owner_member_id),
        name: str(a.name) ?? "Conta",
        fixedCents: cents ?? 0,
        hasRule: cents !== null,
      };
    })
  );
  const activeIds = accounts.map((a) => a.accountId);
  const monthEnd = `${month.slice(0, 7)}-${String(daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)))).padStart(2, "0")}`;

  // Year analysis: every row of the active accounts, grouped by calendar year.
  if (analysisMode === "year") {
    try {
      const rows = await loadRows({ familyId, accountIds: activeIds, from: null, to: `${today.slice(0, 4)}-12-31`, categoryById, memberNameById });
      const years = new Set<string>();
      for (const r of rows) if (r.date) years.add(r.date.slice(0, 4));
      years.add(today.slice(0, 4));
      const periods = Array.from(years).sort();
      return NextResponse.json({ analysis: { granularity: "year", points: analysisSeries(rows, accounts, periods, "year") } });
    } catch (error) {
      return toErrorResponse(error, { status: 400 });
    }
  }

  const defaultScope: DashboardAccountKey = accounts.find((a) => a.ownerMemberId === null)?.accountId ?? "all";
  const scopeParam = params.get("scope");
  const scope: DashboardAccountKey =
    scopeParam === "all" ? "all" : scopeParam && activeIds.includes(scopeParam) ? scopeParam : defaultScope;
  const scopeIds = scope === "all" ? activeIds : [scope];

  // Month: 12 months for the analysis (+1 month before: incomes dated late in the month belong to the
  // next one; +1 month after: a close of this month confirmed late dates its incomes next month).
  // Year: the 12 months of the year with the same margins. Only incomes are kept past the period end;
  // incomeMonthOf places them.
  const firstMonth = period === "year" ? `${year}-01-01` : addMonths(month, -11);
  const range =
    period === "year"
      ? yearLoadRange(year)
      : { from: addMonths(firstMonth, -1), to: incomeLoadEnd(month), periodEnd: monthEnd };
  let rows: DashboardTxRow[];
  try {
    const loaded = await loadRows({ familyId, accountIds: activeIds, from: range.from, to: range.to, categoryById, memberNameById });
    rows = keepUpToMonthEnd(loaded, range.periodEnd);
  } catch (error) {
    return toErrorResponse(error, { status: 400 });
  }

  // goals has no family_id column: they are scoped by their account (the active accessible accounts).
  let monthEvents: ReturnType<typeof eventsForMonth> | null = null;
  if (period === "month") {
    try {
      monthEvents = eventsForMonth(await listEvents(familyId), month, today);
    } catch (error) {
      return toErrorResponse(error, { status: 400 });
    }
  }

  const [goalsRes, recurringRes, loansRes] = (await Promise.all([
    activeIds.length
      ? applyGoalQuery(admin.from("goals"), dashboardGoalsQuery(activeIds))
      : Promise.resolve({ data: [], error: null }),
    scopeIds.length && period === "month"
      ? admin
          .from("recurring_transactions")
          .select("id,bank_account_id,amount,category_id,frequency,next_execution_date,anchor_day,description")
          .eq("family_id", familyId)
          .in("bank_account_id", scopeIds)
      : Promise.resolve({ data: [], error: null }),
    admin.from("loans").select("id,name,remaining_amount,account_id,bank_account_id").eq("family_id", familyId),
  ])) as QueryResult[];
  for (const res of [goalsRes, recurringRes, loansRes]) {
    if (res.error) return toErrorResponse(res.error, { status: 400 });
  }

  const summary = period === "year" ? summarizeYear(rows, accounts, year, scope, fixedAt) : summarizeMonth(rows, accounts, month, scope);

  // Recurring: paid = occurrences already materialised this month; pending = the rules' next
  // occurrences that still fall inside the month.
  const recurringPaid = spendingRowsOf(rows, accounts, month, scope).filter((r) => effectiveTransactionMeta(r).recurringId);
  const pendingItems: Array<{ id: string; name: string; date: string; cents: number; accountId: string }> = [];
  for (const rule of (recurringRes.data ?? []) as Row[]) {
    const categoryId = str(rule.category_id);
    if (categoryId && categories.find((c) => c.id === categoryId)?.type === "income") continue;
    const cents = toCents(rule.amount);
    if (!cents || cents < 0) continue;
    const next = str(rule.next_execution_date)?.slice(0, 10);
    if (!next) continue;
    const anchorDay = effectiveAnchorDay({ anchor_day: rule.anchor_day as number | null, next_execution_date: next });
    const name = stripSystemTags(str(rule.description)) || (categoryId ? (categoryById.get(categoryId)?.name ?? "Recorrente") : "Recorrente");
    let date = next;
    for (let safety = 0; date <= monthEnd && safety < 500; safety += 1) {
      if (date >= month) pendingItems.push({ id: `${String(rule.id)}:${date}`, name, date, cents, accountId: String(rule.bank_account_id) });
      date = nextOccurrenceDate(date, rule.frequency, anchorDay);
    }
  }
  pendingItems.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, "pt-PT"));

  // Savings: goals of the active accessible accounts (family-wide, not per tab).
  const activeSet = new Set(activeIds);
  const goals = ((goalsRes.data ?? []) as Row[])
    .filter((g) => {
      const accountId = str(g.bank_account_id) ?? str(g.account_id);
      return accountId !== null && activeSet.has(accountId);
    })
    .map((g) => ({
      id: String(g.id),
      name: str(g.name) ?? "Poupança",
      cents: toCents(g.current_amount) ?? 0,
      accountId: (str(g.bank_account_id) ?? str(g.account_id)) as string,
    }))
    .filter((g) => g.cents > 0)
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, "pt-PT"))
    .map((g, i) => ({ ...g, color: GOAL_COLORS[i % GOAL_COLORS.length] }));

  const periods = period === "year" ? yearMonths(year) : Array.from({ length: 12 }, (_, i) => addMonths(firstMonth, i));
  const evolution =
    period === "year"
      ? { months: monthlySpendSeries(rows, accounts, periods, scope, fixedAt) }
      : { lastSixMonths: monthlySpendSeries(rows, accounts, periods.slice(-6), scope, fixedAt) };

  // What the "create transaction" wizard needs (active accounts only).
  const accountMembership = await getAccountMembershipMap(activeIds);
  if (accountMembership.error) {
    return NextResponse.json({ error: accountMembership.error }, { status: 400 });
  }
  const memberByUserId = new Map(members.filter((m) => m.user_id).map((m) => [m.user_id as string, m.id]));
  const realUserIds = Array.from(memberByUserId.keys());
  const wizardAccounts = accounts.map((account) => {
    const membershipRows = accountMembership.map.get(account.accountId) ?? [];
    const visibleUserIds = membershipRows.length
      ? Array.from(new Set(membershipRows.map((row) => row.user_id).filter(Boolean)))
      : realUserIds;
    const memberIds = visibleUserIds.map((userId) => memberByUserId.get(userId)).filter((v): v is string => Boolean(v));
    return { id: account.accountId, name: account.name, is_shared: memberIds.length > 1, member_ids: memberIds };
  });
  const loans = ((loansRes.data ?? []) as Row[])
    .filter((loan) => {
      const accountId = str(loan.bank_account_id) ?? str(loan.account_id);
      return accountId !== null && activeSet.has(accountId);
    })
    .map((loan) => ({ id: String(loan.id), name: str(loan.name) ?? "Empréstimo", remaining_amount: Number(loan.remaining_amount ?? 0) }));
  // Ordering hint for the wizard's category picker: spending per category over the loaded 12 months.
  const categoryUsage: Record<string, number> = {};
  for (const r of rows) {
    if (r.category_id && isSpendingRow(r)) categoryUsage[r.category_id] = (categoryUsage[r.category_id] ?? 0) + (toCents(r.amount) ?? 0) / 100;
  }

  return NextResponse.json({
    familyId,
    period,
    ...(period === "year" ? { year } : {}),
    month: period === "year" ? `${year}-01-01` : month,
    today,
    scope,
    defaultScope,
    accounts,
    summary,
    // Year view: the recurring card is about the current month only, so it is not sent.
    pendingRecurring:
      period === "year"
        ? null
        : {
            paidCount: recurringPaid.length,
            totalCents: pendingItems.reduce((sum, item) => sum + item.cents, 0),
            items: pendingItems,
          },
    // The family's annual events of the month shown (year view: null; the card is hidden).
    monthEvents: monthEvents?.events ?? null,
    monthEventsTotalCents: monthEvents?.totalCents ?? null,
    savings: { totalCents: goals.reduce((sum, g) => sum + g.cents, 0), goals },
    ...evolution,
    analysis: { granularity: "month", points: analysisSeries(rows, accounts, periods, "month") },
    members: members.map((m) => ({ id: m.id, name: m.name ?? "Membro", user_id: m.user_id })),
    wizardAccounts,
    categories,
    loans,
    category_usage: categoryUsage,
  });
}
