import { NextRequest, NextResponse } from "next/server";
import { ensureFamilyMember, getAccessibleAccountIds, getAccountMembershipMap } from "@/lib/api-auth";
import { stripGoalTags } from "@/lib/goal-moves";
import { effectiveTransactionMeta, metaPresentFilter, TX_META_SELECT, type TransactionMetaSource } from "@/lib/tx-meta";
import { filterHumanMembers } from "@/lib/member-kind";
import { matchesMemberFilter, stripMemberTag } from "@/lib/member-tags";
import { daysInMonth, effectiveAnchorDay, nextOccurrenceDate, todayInTimeZone } from "@/lib/recurrence";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { supabaseServer } from "@/lib/supabase-server";
import {
  BALANCE_TIMELINE_REUSE_LIMIT,
  buildBalanceAfterMapFromRows,
  buildTransferLookupMap,
  canReusePrefetchedBalanceTimeline,
  collectTransferIds,
  type BalanceTimelineRow,
  type TransferLookupRow,
} from "@/lib/transaction-balance";
import { classifyDashboardRow, rowBasedDashboardTotals, type DashboardMonthTotals } from "@/lib/dashboard-totals";
import type { FinancialTotals } from "@/lib/financial-totals";
import { toErrorResponse, toPublicError } from "@/lib/http/errors";
import { getCategorySpend, type CategorySpend } from "@/server/budgets/spend";
import { getDashboardTotals, type DashboardTotalsOutcome } from "@/server/dashboard/totals";

const LOAN_TAG_STRIP_REGEX = /\s*\[loan:[0-9a-fA-F-]{36}\]\s*/g;
const TRANSFER_TAG_STRIP_REGEX = /\s*\[transfer:[0-9a-fA-F-]{36}(?::(?:source|dest))?\]\s*/g;
const RECURRING_TAG_STRIP_REGEX = /\s*\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]\s*/g;

const stripLoanTag = (description: string | null | undefined) => {
  if (!description) return null;
  const stripped = description.replace(LOAN_TAG_STRIP_REGEX, " ").trim();
  return stripped || null;
};

const stripTransferTag = (description: string | null | undefined) => {
  if (!description) return null;
  const stripped = description.replace(TRANSFER_TAG_STRIP_REGEX, " ").trim();
  return stripped || null;
};

const stripRecurringTag = (description: string | null | undefined) => {
  if (!description) return null;
  const stripped = description.replace(RECURRING_TAG_STRIP_REGEX, " ").trim();
  return stripped || null;
};

const stripSystemTags = (description: string | null | undefined) =>
  stripMemberTag(stripLoanTag(stripTransferTag(stripRecurringTag(stripGoalTags(description)))));

type CategoryRow = {
  id: string;
  name: string | null;
  type: string | null;
  affects_loan: boolean | null;
  color?: string | null;
};
type AccountRow = { id: string; name: string | null; balance: number | string | null };
type FamilyMemberRow = { id: string; name: string | null; user_id: string | null };
type LoanRow = {
  id: string;
  name: string | null;
  remaining_amount: number | string | null;
  account_id?: string | null;
  bank_account_id?: string | null;
};
type TxnRow = TransactionMetaSource & {
  id: string;
  amount: number | string | null;
  type: string | null;
  date: string | null;
  description: string | null;
  assigned_to: string | null;
  category_id: string | null;
  bank_account_id: string | null;
};
type GoalRow = {
  current_amount: number | string | null;
  bank_account_id?: string | null;
  account_id?: string | null;
};
type QueryError = { message: string } | null;
type CategoryQueryResult = { data: CategoryRow[] | null; error: QueryError };
type LoanQueryResult = { data: LoanRow[] | null; error: QueryError };
type RecurringRow = {
  id: string;
  bank_account_id: string;
  assigned_to: string | null;
  amount: number | string | null;
  category_id: string | null;
  frequency: string | null;
  next_execution_date: string | null;
  anchor_day?: number | null;
  description?: string | null;
};

const parseCsvList = (value: string | null) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

async function computeBalanceAfterMap(input: {
  familyId: string;
  accountCurrentBalance: Map<string, number>;
  accountIds: string[];
  sinceDate?: string | null;
}) {
  const { familyId, accountCurrentBalance, accountIds, sinceDate } = input;
  const map = new Map<string, number>();
  if (!accountIds.length) return map;

  const admin = supabaseAdmin();
  let timelineQuery = admin
    .from("transactions")
    .select(`id,bank_account_id,amount,type,description,date,created_at,${TX_META_SELECT}`)
    .eq("family_id", familyId)
    .in("bank_account_id", accountIds);

  if (sinceDate) timelineQuery = timelineQuery.gte("date", sinceDate);

  const timelineRes = await timelineQuery
    .order("date", { ascending: false })
    .order("created_at", { ascending: false });

  if (timelineRes.error) return map;

  const timelineRows = (timelineRes.data ?? []) as BalanceTimelineRow[];
  const transferIds = collectTransferIds(timelineRows);

  let transferById = new Map<string, { sourceAccountId: string; destAccountId: string }>();
  if (transferIds.length) {
    const transferRes = await admin
      .from("transfers")
      .select("id,source_account_id,dest_account_id")
      .in("id", transferIds);
    if (!transferRes.error) {
      transferById = buildTransferLookupMap((transferRes.data ?? []) as TransferLookupRow[]);
    }
  }

  return buildBalanceAfterMapFromRows({
    accountCurrentBalance,
    accountIds,
    rows: timelineRows,
    transferById,
  });
}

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

export async function GET(request: NextRequest) {
  const familyId = request.nextUrl.searchParams.get("familyId");
  if (!familyId) {
    return NextResponse.json({ error: "O identificador da família é obrigatório." }, { status: 400 });
  }

  const dateFrom = request.nextUrl.searchParams.get("dateFrom");
  const dateTo = request.nextUrl.searchParams.get("dateTo");
  const accountIds = parseCsvList(request.nextUrl.searchParams.get("accountIds"));
  const memberIds = parseCsvList(request.nextUrl.searchParams.get("memberIds"));

  const { user, error: userError } = await getUserFromAuthHeader(request);
  if (!user) {
    return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });
  }

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) {
    return NextResponse.json({ error: membership.error }, { status: membership.status });
  }

  const admin = supabaseAdmin();
  const access = await getAccessibleAccountIds(familyId, user.id, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }
  const accessibleAccountIds = access.accountIds;
  const accessibleSet = new Set(accessibleAccountIds);

  if (accountIds.length && accountIds.some((accountId) => !accessibleSet.has(accountId))) {
    return NextResponse.json({ error: "Uma ou mais contas selecionadas não estão acessíveis." }, { status: 403 });
  }

  if (!accessibleAccountIds.length) {
    const membersRes = await admin.from("family_members").select("id,name,user_id").eq("family_id", familyId);
    const categoriesRes = (await admin
      .from("categories")
      .select("id,name,type,affects_loan,color")
      .eq("family_id", familyId)) as CategoryQueryResult;

    if (membersRes.error) return toErrorResponse(membersRes.error, { status: 400 });
    if (categoriesRes.error) return toErrorResponse(categoriesRes.error, { status: 400 });

    const visibleMembers = await filterHumanMembers((membersRes.data ?? []) as FamilyMemberRow[]);

    return NextResponse.json({
      members: visibleMembers.map((member) => ({
        id: member.id,
        name: member.name ?? "Member",
      })),
      accounts: [],
      categories: (categoriesRes.data ?? []).map((category) => ({
        ...category,
        color: (category as { color?: string | null }).color ?? null,
      })),
      loans: [],
      txns: [],
      category_usage: {},
      budgets: [],
      category_spend_month: [],
      recurring_month_paid: 0,
      recurring_month_to_pay: 0,
    });
  }

  // T407: loans.bank_account_id (SQL 23b) and categories.color (SQL 10) exist; no column fallbacks.
  const loansPromise = admin
    .from("loans")
    .select("id,name,remaining_amount,account_id,bank_account_id")
    .eq("family_id", familyId) as unknown as Promise<LoanQueryResult>;
  const categoriesPromise = admin
    .from("categories")
    .select("id,name,type,affects_loan,color")
    .eq("family_id", familyId) as unknown as Promise<CategoryQueryResult>;

  // The rows feed the "recent transactions" list, the charts and the balance timeline: explicitly capped
  // at BALANCE_TIMELINE_REUSE_LIMIT (1000, newest first). The period TOTALS do not use them since T604
  // (dashboard_totals_v1 below), except as a fallback while SQL 26 is not applied.
  let txnsQuery = admin
    .from("transactions")
    .select(`id,amount,type,date,description,assigned_to,category_id,bank_account_id,created_at,${TX_META_SELECT}`)
    .eq("family_id", familyId)
    .in("bank_account_id", accessibleAccountIds)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(BALANCE_TIMELINE_REUSE_LIMIT);

  if (dateFrom) txnsQuery = txnsQuery.gte("date", dateFrom);
  if (dateTo) txnsQuery = txnsQuery.lte("date", dateTo);
  if (accountIds.length) txnsQuery = txnsQuery.in("bank_account_id", accountIds);

  // T602: usage per category is aggregated in SQL (category_spend_v1, no 1000-row cap) instead of
  // fetching every expense row. A failure (e.g. SQL 25 not applied yet) must not break the dashboard.
  const allTimeSpendPromise: Promise<CategorySpend[]> = getCategorySpend({
    familyId,
    from: null,
    to: null,
    accountIds: accessibleAccountIds,
  }).catch((error) => {
    console.error({ context: "dashboard category usage", error });
    return [];
  });

  // T604: period totals aggregated in SQL (no 1000-row truncation, F-11) on the accounts in scope.
  const scopedAccountIds = accountIds.length ? accountIds : accessibleAccountIds;
  const totalsPromise: Promise<DashboardTotalsOutcome> = getDashboardTotals(
    { familyId },
    { from: dateFrom || null, to: dateTo || null, accountIds: scopedAccountIds, memberIds }
  ).catch((error: unknown) => ({
    kind: "error" as const,
    status: 500,
    message: "Não foi possível calcular os totais do painel.",
    cause: error,
  }));

  const [membersRes, accountsRes, loansRes, categoriesRes, txnsRes, allTimeSpend, totalsOutcome] = await Promise.all([
    admin.from("family_members").select("id,name,user_id").eq("family_id", familyId),
    admin.from("bank_accounts").select("id,name,balance").eq("family_id", familyId).in("id", accessibleAccountIds),
    loansPromise,
    categoriesPromise,
    txnsQuery,
    allTimeSpendPromise,
    totalsPromise,
  ]);


  if (membersRes.error) return toErrorResponse(membersRes.error, { status: 400 });
  if (accountsRes.error) return toErrorResponse(accountsRes.error, { status: 400 });
  if (categoriesRes.error) return toErrorResponse(categoriesRes.error, { status: 400 });
  if (loansRes.error) return toErrorResponse(loansRes.error, { status: 400 });
  if (txnsRes.error) return toErrorResponse(txnsRes.error, { status: 400 });
  if (totalsOutcome.kind === "error") {
    return toErrorResponse(totalsOutcome.cause, { status: totalsOutcome.status, publicMessage: totalsOutcome.message });
  }

  const categories = (categoriesRes.data ?? []) as CategoryRow[];
  const familyMembers = await filterHumanMembers((membersRes.data ?? []) as FamilyMemberRow[]);
  const accounts = (accountsRes.data ?? []) as AccountRow[];
  const accountMembership = await getAccountMembershipMap(accounts.map((account) => account.id));
  if (accountMembership.error) {
    return NextResponse.json({ error: accountMembership.error }, { status: 400 });
  }
  const memberByUserId = new Map(
    familyMembers
      .filter((member) => Boolean(member.user_id))
      .map((member) => [member.user_id as string, member.id])
  );
  const realUserIds = Array.from(memberByUserId.keys());
  const accountsWithMeta = accounts.map((account) => {
    const membershipRows = accountMembership.map.get(account.id) ?? [];
    const visibleUserIds = membershipRows.length
      ? Array.from(new Set(membershipRows.map((row) => row.user_id).filter(Boolean)))
      : realUserIds;
    const memberIds = visibleUserIds
      .map((userId) => memberByUserId.get(userId))
      .filter((value): value is string => Boolean(value));
    return {
      id: account.id,
      name: account.name ?? "Account",
      balance: Number(account.balance ?? 0),
      is_shared: memberIds.length > 1,
      member_ids: memberIds,
    };
  });
  const loans = ((loansRes.data ?? []) as LoanRow[]).filter(
    (loan) => {
      // bank_account_id first; legacy account_id only as a read fallback (not back-filled loans).
      const accountId = loan.bank_account_id || loan.account_id || null;
      if (!accountId) return false;
      return accessibleSet.has(accountId);
    }
  );
  const categoryById = new Map<string, { name: string; color: string | null }>(
    categories.map((category) => [
      category.id,
      {
        name: category.name ?? "Uncategorized",
        color: category.color ?? null,
      },
    ])
  );
  const accountById = new Map(accounts.map((account) => [account.id, account.name ?? "Account"]));
  const loanById = new Map(loans.map((loan) => [loan.id, loan.name ?? "Loan"]));

  const rawTxns = ((txnsRes.data ?? []) as TxnRow[]).filter((txn) =>
    matchesMemberFilter(txn.assigned_to, txn.description, memberIds)
  );
  // T404: the projected month is the current month in Europe/Lisbon (same "today" as SQL 22).
  const today = todayInTimeZone();
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = `${today.slice(0, 7)}-${String(daysInMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)))).padStart(2, "0")}`;

  const recurringPaidQuery = admin
    .from("transactions")
    .select("amount,assigned_to,description")
    .eq("family_id", familyId)
    .in("bank_account_id", scopedAccountIds)
    .eq("type", "expense")
    .gte("date", monthStart)
    .lte("date", monthEnd)
    // T403: recurring_id column (+ the legacy tag while the fallback flag is on).
    .or(metaPresentFilter("recurring"));

  const recurringScheduleQuery = admin
    .from("recurring_transactions")
    // T404: anchor_day (SQL 22) keeps the monthly projection on the rule's original day.
    .select("id,bank_account_id,assigned_to,amount,category_id,frequency,next_execution_date,anchor_day,description")
    .eq("family_id", familyId)
    .in("bank_account_id", scopedAccountIds);

  const [recurringPaidRes, recurringScheduleRes] = await Promise.all([recurringPaidQuery, recurringScheduleQuery]);
  if (recurringPaidRes.error) return toErrorResponse(recurringPaidRes.error, { status: 400 });
  if (recurringScheduleRes.error) return toErrorResponse(recurringScheduleRes.error, { status: 400 });

  const recurringMonthPaid = (recurringPaidRes.data ?? []).reduce((sum, row) => {
    const recurringRow = row as { amount?: number | string | null; assigned_to?: string | null; description?: string | null };
    if (!matchesMemberFilter(recurringRow.assigned_to ?? null, recurringRow.description ?? null, memberIds)) {
      return sum;
    }
    const value = Number((row as { amount?: number | string | null }).amount ?? 0);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);

  const categoryTypeById = new Map<string, string | null>(
    categories.map((category) => [category.id, (category.type ?? "").toLowerCase() || null])
  );
  const recurringMonthToPay = ((recurringScheduleRes.data ?? []) as RecurringRow[]).reduce((sum, recurring) => {
    if (!matchesMemberFilter(recurring.assigned_to, (recurring as { description?: string | null }).description ?? null, memberIds)) return sum;
    const categoryType = recurring.category_id ? categoryTypeById.get(recurring.category_id) : null;
    if (categoryType === "income") return sum;

    const amount = Number(recurring.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) return sum;
    let occurrenceDate = recurring.next_execution_date ?? monthStart;
    const anchorDay = effectiveAnchorDay({ anchor_day: recurring.anchor_day, next_execution_date: occurrenceDate });
    let accumulator = 0;
    let safety = 0;

    while (occurrenceDate <= monthEnd && safety < 500) {
      safety += 1;
      if (occurrenceDate >= monthStart) accumulator += amount;
      occurrenceDate = nextOccurrenceDate(occurrenceDate, recurring.frequency, anchorDay);
    }

    return sum + accumulator;
  }, 0);

  const transferIds = collectTransferIds(rawTxns);

  let transferById = new Map<string, { sourceAccountId: string; destAccountId: string }>();
  if (transferIds.length) {
    const transferRes = await admin
      .from("transfers")
      .select("id,source_account_id,dest_account_id")
      .in("id", transferIds);
    if (transferRes.error) {
      return toErrorResponse(transferRes.error, { status: 400 });
    }
    transferById = buildTransferLookupMap((transferRes.data ?? []) as TransferLookupRow[]);
  }

  const txns = rawTxns.map((txn) => {
    const meta = effectiveTransactionMeta(txn);
    const loanId = meta.loanId;
    const goalMove = meta.goalMove;
    // T604: the same classification dashboard_totals_v1 reproduces in SQL (src/lib/dashboard-totals.ts).
    const classification = classifyDashboardRow(txn, transferById);
    const normalizedType = classification.type;
    return {
      id: txn.id,
      bank_account_id: txn.bank_account_id,
      amount: txn.amount,
      type: normalizedType,
      transfer_side: classification.transfer_side,
      goal_move_type: classification.goal_move_type,
      date: txn.date,
      description: stripSystemTags(txn.description as string | null | undefined),
      assigned_to: txn.assigned_to,
      category: {
        id: txn.category_id,
        name:
          goalMove?.moveType === "allocate"
            ? "Reserva para poupança"
            : goalMove?.moveType === "release"
              ? "Libertação da poupança"
              : categoryById.get(txn.category_id as string)?.name
                ?? (goalMove?.moveType === "spend"
                  ? "Despesa da poupança"
                  : normalizedType === "transfer"
                    ? "Transfer"
                    : "Uncategorized"),
        color: categoryById.get(txn.category_id as string)?.color ?? null,
      },
      bank_account: { name: accountById.get(txn.bank_account_id as string) ?? "Account" },
      loan: loanId ? { id: loanId, name: loanById.get(loanId) ?? "Loan" } : null,
    };
  });

  // T604: SQL totals when SQL 26 is applied; until then the pre-T604 row-based totals (capped rows).
  const totalsSource: "sql" | "rows" = totalsOutcome.kind === "ok" ? "sql" : "rows";
  const totals: FinancialTotals =
    totalsOutcome.kind === "ok"
      ? {
          income: totalsOutcome.totals.income,
          spent: totalsOutcome.totals.spent,
          accountTransferOut: totalsOutcome.totals.accountTransferOut,
          accountTransferIn: totalsOutcome.totals.accountTransferIn,
          goalTransferOut: totalsOutcome.totals.goalTransferOut,
          goalTransferIn: totalsOutcome.totals.goalTransferIn,
        }
      : rowBasedDashboardTotals(rawTxns, { transferById, memberIds });
  const totalsByMonth: DashboardMonthTotals[] | null = totalsOutcome.kind === "ok" ? totalsOutcome.totals.byMonth : null;

  const goalsRes = await admin.from("goals").select("current_amount,bank_account_id,account_id");
  if (goalsRes.error) {
    return toErrorResponse(goalsRes.error, { status: 400 });
  }
  const reservedGoalAmount = ((goalsRes.data ?? []) as Array<GoalRow>).reduce((sum, goal) => {
    const accountId = goal.bank_account_id ?? goal.account_id ?? null;
    if (!accountId || !scopedAccountIds.includes(accountId)) return sum;
    return sum + Number(goal.current_amount ?? 0);
  }, 0);

  const recentTxnsForBalance = txns.slice(0, 10);
  const oldestRecentTxnDate = recentTxnsForBalance.reduce<string | null>((oldest, txn) => {
    if (!txn.date) return oldest;
    if (!oldest) return txn.date;
    return txn.date < oldest ? txn.date : oldest;
  }, null);
  const recentBalanceAccountIds = Array.from(
    new Set(
      recentTxnsForBalance
        .map((txn) => txn.bank_account_id)
        .filter((accountId): accountId is string => Boolean(accountId))
    )
  );
  const accountCurrentBalance = new Map(accountsWithMeta.map((account) => [account.id, Number(account.balance ?? 0)]));
  const canReuseTimeline =
    Boolean(oldestRecentTxnDate) &&
    recentBalanceAccountIds.length > 0 &&
    canReusePrefetchedBalanceTimeline({
      hasUpperDateBound: Boolean(dateTo),
      fetchedRowCount: (txnsRes.data ?? []).length,
      fetchLimit: BALANCE_TIMELINE_REUSE_LIMIT,
    });

  const balanceAfterById = canReuseTimeline
    ? buildBalanceAfterMapFromRows({
        accountCurrentBalance,
        accountIds: recentBalanceAccountIds,
        rows: ((txnsRes.data ?? []) as BalanceTimelineRow[]).filter(
          (row) =>
            recentBalanceAccountIds.includes(row.bank_account_id) &&
            Boolean(row.date) &&
            (row.date as string) >= (oldestRecentTxnDate as string)
        ),
        transferById,
      })
    : await computeBalanceAfterMap({
        familyId,
        accountCurrentBalance,
        accountIds: recentBalanceAccountIds,
        sinceDate: oldestRecentTxnDate,
      });

  const txnsWithBalance = txns.map((txn) => ({
    ...txn,
    balance_after: balanceAfterById.get(txn.id) ?? null,
  }));

  // Ordering hint for the category picker: total spent per category (was a row count before T602).
  const categoryUsage = allTimeSpend.reduce(
    (acc, row) => {
      acc[row.category_id] = row.spent;
      return acc;
    },
    {} as Record<string, number>
  );

  // T603: budgets + spend of the current month on the scoped accounts, for the dashboard widget.
  let budgets: Array<{ id: string; category_id: string; monthly_amount: number }> = [];
  let categorySpendMonth: CategorySpend[] = [];
  try {
    const [budgetsRes, spendMonth] = await Promise.all([
      admin.from("category_budgets").select("id,category_id,monthly_amount").eq("family_id", familyId),
      getCategorySpend({ familyId, from: monthStart, to: monthEnd, accountIds: scopedAccountIds }),
    ]);
    if (budgetsRes.error) throw budgetsRes.error;
    budgets = ((budgetsRes.data ?? []) as Array<{ id: string; category_id: string; monthly_amount: number | string }>).map(
      (row) => ({ id: row.id, category_id: row.category_id, monthly_amount: Number(row.monthly_amount) })
    );
    categorySpendMonth = spendMonth;
  } catch (error) {
    console.error({ context: "dashboard budgets", error });
  }

  return NextResponse.json({
    members: familyMembers.map((member) => ({
      id: member.id,
      name: member.name ?? "Member",
      user_id: member.user_id ?? null,
    })),
    accounts: accountsWithMeta,
    categories: categories.map((category) => ({
      ...category,
      color: category.color ?? null,
    })),
    loans,
    txns: txnsWithBalance,
    category_usage: categoryUsage,
    budgets,
    category_spend_month: categorySpendMonth,
    recurring_month_paid: recurringMonthPaid,
    recurring_month_to_pay: recurringMonthToPay,
    reserved_goal_amount: reservedGoalAmount,
    totals,
    totals_by_month: totalsByMonth,
    totals_source: totalsSource,
  });
}
