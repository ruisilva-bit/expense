import { NextRequest, NextResponse } from "next/server";
import {
  asNumber,
  ensureFamilyMember,
  getAccountMembershipMap,
  getAccessibleAccountIds,
  getRequestUser,
} from "@/lib/api-auth";
import {
  effectiveMemberIds,
  matchesMemberFilter,
  stripMemberTag,
} from "@/lib/member-tags";
import {
  extractGoalMove,
  extractGoalTag,
  stripGoalTags,
} from "@/lib/goal-moves";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { createTransaction, CreateTransactionError } from "@/server/transactions/create";
import { deleteTransaction, DeleteTransactionError } from "@/server/transactions/delete";
import { updateTransaction, UpdateTransactionError } from "@/server/transactions/update";
import {
  BALANCE_TIMELINE_REUSE_LIMIT,
  buildBalanceAfterMapFromRows,
  buildTransferLookupMap,
  collectTransferIds,
  inferTransferSideFromDescription,
  transferSideFromType,
  type BalanceTimelineRow,
  type TransferLookupRow,
} from "@/lib/transaction-balance";
import { toErrorResponse } from "@/lib/http/errors";
import { parseJsonBody } from "@/lib/validation/parse";
import {
  createTransactionSchema,
  deleteTransactionSchema,
  updateTransactionSchema,
} from "@/lib/validation/transactions";

type TxnType = "income" | "expense" | "transfer";

type TransactionRow = {
  id: string;
  family_id: string;
  bank_account_id: string;
  assigned_to: string | null;
  amount: number | string | null;
  type: string | null;
  category_id: string | null;
  description: string | null;
  date: string | null;
  created_at: string | null;
};
type CategoryLookupRow = {
  id: string;
  name: string | null;
  type: string | null;
  affects_loan: boolean | null;
  color?: string | null;
};
type QueryError = { message: string } | null;
type CategoryQueryResult = { data: CategoryLookupRow[] | null; error: QueryError };
type LoanQueryResult = {
  data: Array<{ id: string; name: string | null; remaining_amount?: number | string | null; account_id?: string | null; bank_account_id?: string | null }> | null;
  error: QueryError;
};
type MemberRow = { id: string; name: string | null; user_id?: string | null };

const isMissingColorColumnError = (message: string) => {
  const lower = message.toLowerCase();
  const mentionsColorColumn = lower.includes("color") && (lower.includes("column") || lower.includes("schema cache"));
  const missingSignal = lower.includes("does not exist") || lower.includes("could not find");
  return mentionsColorColumn && missingSignal;
};

const isMissingLoanBankAccountColumnError = (message: string) => {
  const lower = message.toLowerCase();
  return lower.includes("bank_account_id") && lower.includes("does not exist");
};

const LOAN_TAG_REGEX = /\[loan:([0-9a-fA-F-]{36})\]/;
const LOAN_TAG_STRIP_REGEX = /\s*\[loan:[0-9a-fA-F-]{36}\]\s*/g;
const TRANSFER_TAG_REGEX = /\[transfer:([0-9a-fA-F-]{36})(?::(source|dest))?\]/;
const TRANSFER_TAG_STRIP_REGEX = /\s*\[transfer:[0-9a-fA-F-]{36}(?::(?:source|dest))?\]\s*/g;
const RECURRING_TAG_STRIP_REGEX = /\s*\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]\s*/g;

const normalizeType = (value: unknown): TxnType => {
  if (value === "income") return "income";
  if (value === "transfer" || value === "transfer_in" || value === "transfer_out") return "transfer";
  return "expense";
};

const parseCsvList = (value: string | null) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const extractLoanId = (description: string | null | undefined) => {
  if (!description) return null;
  const match = description.match(LOAN_TAG_REGEX);
  return match?.[1] ?? null;
};

const extractTransferTag = (description: string | null | undefined) => {
  if (!description) return null;
  const match = description.match(TRANSFER_TAG_REGEX);
  if (!match?.[1]) return null;
  const side = match[2] === "source" || match[2] === "dest" ? match[2] : null;
  return { id: match[1], side };
};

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
    .select("id,bank_account_id,amount,type,description,date,created_at")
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

export async function GET(request: NextRequest) {
  const familyId = (request.nextUrl.searchParams.get("familyId") ?? "").trim();
  if (!familyId) {
    return NextResponse.json({ error: "familyId is required." }, { status: 400 });
  }

  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Not signed in." }, { status: 401 });

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) {
    return NextResponse.json({ error: membership.error }, { status: membership.status });
  }

  const page = Math.max(1, Number(request.nextUrl.searchParams.get("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(request.nextUrl.searchParams.get("pageSize") ?? 50)));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const accountId = request.nextUrl.searchParams.get("accountId");
  const categoryId = request.nextUrl.searchParams.get("categoryId");
  const memberIds = Array.from(
    new Set([
      ...parseCsvList(request.nextUrl.searchParams.get("memberIds")),
      ...(request.nextUrl.searchParams.get("memberId") ? [request.nextUrl.searchParams.get("memberId") as string] : []),
    ])
  );
  const dateFrom = request.nextUrl.searchParams.get("dateFrom");
  const dateTo = request.nextUrl.searchParams.get("dateTo");

  const access = await getAccessibleAccountIds(familyId, user.id, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Failed to load account access." }, { status: 400 });
  }
  const accessibleAccountIds = access.accountIds;
  const accessibleSet = new Set(accessibleAccountIds);
  if (accountId && !accessibleSet.has(accountId)) {
    return NextResponse.json({ error: "You do not have access to this account." }, { status: 403 });
  }
  if (!accessibleAccountIds.length) {
    return NextResponse.json({
      transactions: [],
      page,
      pageSize,
      members: [],
      accounts: [],
      categories: [],
      loans: [],
    });
  }

  const admin = supabaseAdmin();
  let query = admin
    .from("transactions")
    .select("id,family_id,bank_account_id,assigned_to,amount,type,category_id,description,date,created_at")
    .eq("family_id", familyId)
    .in("bank_account_id", accessibleAccountIds)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false });

  if (accountId) query = query.eq("bank_account_id", accountId);
  if (categoryId) query = query.eq("category_id", categoryId);
  if (dateFrom) query = query.gte("date", dateFrom);
  if (dateTo) query = query.lte("date", dateTo);
  if (!memberIds.length) {
    query = query.range(from, to);
  } else {
    query = query.limit(BALANCE_TIMELINE_REUSE_LIMIT);
  }

  const loansPromise = (async () => {
    let includeBankAccountId = true;
    let loansRes = (await admin
      .from("loans")
      .select("id,name,remaining_amount,account_id,bank_account_id")
      .eq("family_id", familyId)) as LoanQueryResult;

    if (loansRes.error && isMissingLoanBankAccountColumnError(loansRes.error.message)) {
      includeBankAccountId = false;
      loansRes = (await admin
        .from("loans")
        .select("id,name,remaining_amount,account_id")
        .eq("family_id", familyId)) as LoanQueryResult;
    }

    return { includeBankAccountId, loansRes };
  })();

  const categoriesPromise = (async () => {
    let categoriesRes = (await admin
      .from("categories")
      .select("id,name,type,affects_loan,color")
      .eq("family_id", familyId)) as CategoryQueryResult;
    let includeColor = true;
    if (categoriesRes.error && isMissingColorColumnError(categoriesRes.error.message)) {
      includeColor = false;
      categoriesRes = (await admin
        .from("categories")
        .select("id,name,type,affects_loan")
        .eq("family_id", familyId)) as CategoryQueryResult;
    }

    return { categoriesRes, includeColor };
  })();

  const [txRes, accountsRes, membersRes, loansBundle, categoriesBundle] = await Promise.all([
    query,
    admin.from("bank_accounts").select("id,name,balance").eq("family_id", familyId).in("id", accessibleAccountIds),
    admin.from("family_members").select("id,name,user_id").eq("family_id", familyId).neq("kind", "system"),
    loansPromise,
    categoriesPromise,
  ]);

  if (txRes.error) {
    return toErrorResponse(txRes.error, { status: 400 });
  }

  const { categoriesRes, includeColor } = categoriesBundle;

  if (accountsRes.error) return toErrorResponse(accountsRes.error, { status: 400 });
  if (categoriesRes.error) return toErrorResponse(categoriesRes.error, { status: 400 });
  if (membersRes.error) return toErrorResponse(membersRes.error, { status: 400 });
  if (loansBundle.loansRes.error) return toErrorResponse(loansBundle.loansRes.error, { status: 400 });

  const familyMembers = (membersRes.data ?? []) as MemberRow[];
  const memberById = new Map(
    familyMembers.map((member) => [member.id as string, member.name ?? "Member"])
  );
  const memberByUserId = new Map(
    familyMembers
      .filter((member) => Boolean(member.user_id))
      .map((member) => [member.user_id as string, member.id])
  );
  const realUserIds = Array.from(memberByUserId.keys());
  const accountMembership = await getAccountMembershipMap(
    (accountsRes.data ?? []).map((account) => account.id as string)
  );
  if (accountMembership.error) {
    return NextResponse.json({ error: accountMembership.error }, { status: 400 });
  }
  const accountsWithMeta = (accountsRes.data ?? []).map((account) => {
    const rows = accountMembership.map.get(account.id as string) ?? [];
    const visibleUserIds = rows.length
      ? Array.from(new Set(rows.map((row) => row.user_id).filter(Boolean)))
      : realUserIds;
    const memberIds = visibleUserIds
      .map((userId) => memberByUserId.get(userId))
      .filter((value): value is string => Boolean(value));
    return {
      id: account.id as string,
      name: (account.name as string | null) ?? "Account",
      is_shared: memberIds.length > 1,
      member_ids: memberIds,
    };
  });

  const accountById = new Map(
    (accountsRes.data ?? []).map((account) => [account.id as string, (account.name as string | null) ?? "Account"])
  );
  const categoryById = new Map<string, CategoryLookupRow>(
    ((categoriesRes.data ?? []) as CategoryLookupRow[]).map((category) => [category.id, category])
  );
  const loanById = new Map(
    (loansBundle.loansRes.data ?? [])
      .filter((loan) => {
        const accountRef = (loan as { account_id?: string | null; bank_account_id?: string | null }).account_id
          ?? (loansBundle.includeBankAccountId
            ? (loan as { account_id?: string | null; bank_account_id?: string | null }).bank_account_id
            : null)
          ?? null;
        return accountRef ? accessibleSet.has(accountRef) : false;
      })
      .map((loan) => [loan.id as string, (loan.name as string | null) ?? "Loan"])
  );

  const allRawTransactions = (txRes.data ?? []) as TransactionRow[];
  const memberFilteredTransactions = allRawTransactions.filter((txn) =>
    matchesMemberFilter(txn.assigned_to, txn.description, memberIds)
  );
  const rawTransactions = memberIds.length
    ? memberFilteredTransactions.slice(from, to + 1)
    : memberFilteredTransactions;
  const transferIds = collectTransferIds(rawTransactions);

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

  const transactions = rawTransactions.map((txn) => {
    const goalMove = extractGoalMove(txn.description);
    const normalizedType = goalMove && goalMove.moveType !== "spend" ? "transfer" : normalizeType(txn.type);
    const category = txn.category_id ? categoryById.get(txn.category_id) : null;
    const linkedLoanId = extractLoanId(txn.description);
    const transferTag = extractTransferTag(txn.description);
    let transferSide = transferSideFromType(txn.type) ?? transferTag?.side ?? null;
    if (!transferSide && transferTag?.id) {
      const transfer = transferById.get(transferTag.id);
      if (transfer) {
        if (txn.bank_account_id === transfer.sourceAccountId) transferSide = "source";
        if (txn.bank_account_id === transfer.destAccountId) transferSide = "dest";
      }
    }
    if (!transferSide) {
      transferSide = inferTransferSideFromDescription(txn.description);
    }
    const transactionMemberIds = effectiveMemberIds(txn.assigned_to, txn.description);
    const memberNameList = transactionMemberIds
      .map((memberId) => memberById.get(memberId))
      .filter((value): value is string => Boolean(value));
    const memberLabel =
      memberNameList.length > 1
        ? `All members (${memberNameList.length})`
        : memberNameList.length === 1
          ? memberNameList[0]
          : "Unassigned";
    const goalCategoryName =
      goalMove?.moveType === "allocate"
        ? "Reserva para goal"
        : goalMove?.moveType === "release"
          ? "Libertar do goal"
          : goalMove?.moveType === "spend"
            ? category?.name ?? "Despesa do goal"
            : category?.name ?? null;
    return {
      ...txn,
      type: normalizedType,
      description: stripSystemTags(txn.description),
      member_ids: transactionMemberIds,
      member_label: memberLabel,
      amount: asNumber(txn.amount),
      transfer_side: goalMove && goalMove.moveType !== "spend" ? null : transferSide,
      goal_move_type: goalMove?.moveType ?? null,
      goal_id: extractGoalTag(txn.description),
      category: goalCategoryName || category
        ? {
            id: category?.id ?? null,
            name: goalCategoryName ?? category?.name,
            type: category?.type ?? normalizedType,
            affects_loan: Boolean(category?.affects_loan),
            color: includeColor ? (category as { color?: string | null } | null)?.color ?? null : null,
          }
        : null,
      bank_account: { id: txn.bank_account_id, name: accountById.get(txn.bank_account_id) ?? "Account" },
      member:
        memberNameList.length === 1
          ? { id: transactionMemberIds[0], name: memberNameList[0] }
          : memberNameList.length > 1
            ? { id: "all", name: memberLabel }
            : null,
      loan: linkedLoanId ? { id: linkedLoanId, name: loanById.get(linkedLoanId) ?? "Loan" } : null,
    };
  });

  const oldestVisibleTxnDate = transactions.reduce<string | null>((oldest, transaction) => {
    if (!transaction.date) return oldest;
    if (!oldest) return transaction.date;
    return transaction.date < oldest ? transaction.date : oldest;
  }, null);
  const accountCurrentBalance = new Map(
    ((accountsRes.data ?? []) as Array<{ id: string; balance: number | string | null }>).map((account) => [
      account.id,
      asNumber(account.balance),
    ])
  );
  const balanceAfterById = await computeBalanceAfterMap({
    familyId,
    accountCurrentBalance,
    accountIds: Array.from(new Set(transactions.map((txn) => txn.bank_account_id).filter(Boolean))),
    sinceDate: oldestVisibleTxnDate,
  });

  const transactionsWithBalance = transactions.map((transaction) => ({
    ...transaction,
    balance_after: balanceAfterById.get(transaction.id) ?? null,
  }));

  return NextResponse.json({
    transactions: transactionsWithBalance,
    page,
    pageSize,
    members: familyMembers.map((member) => ({ id: member.id, name: member.name ?? "Member" })),
    accounts: accountsWithMeta,
    categories: ((categoriesRes.data ?? []) as CategoryLookupRow[]).map((category) => ({
      id: category.id,
      name: category.name,
      type: category.type,
      affects_loan: category.affects_loan,
      color: includeColor ? (category as { color?: string | null }).color ?? null : null,
    })),
    loans: Array.from(loanById.entries()).map(([id, name]) => ({ id, name })),
  });
}

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Not signed in." }, { status: 401 });

  const parsed = await parseJsonBody(request, createTransactionSchema);
  if (!parsed.ok) return parsed.response;

  try {
    // Atomic (SQL 17): validation, inserts and balance/loan deltas in one DB transaction.
    const created = await createTransaction(parsed.data, { userId: user.id, familyId: parsed.data.familyId });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof CreateTransactionError) {
      if (error.cause) return toErrorResponse(error.cause, { status: error.status, publicMessage: error.message });
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return toErrorResponse(error, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Not signed in." }, { status: 401 });

  const parsed = await parseJsonBody(request, updateTransactionSchema);
  if (!parsed.ok) return parsed.response;

  try {
    // Atomic (SQL 19): balance / loan / goal moves and the row updates in one DB transaction.
    const updated = await updateTransaction(parsed.data.transactionId, parsed.data, { userId: user.id });
    return NextResponse.json(updated);
  } catch (error) {
    if (error instanceof UpdateTransactionError) {
      if (error.cause) return toErrorResponse(error.cause, { status: error.status, publicMessage: error.message });
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return toErrorResponse(error, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Not signed in." }, { status: 401 });

  const parsed = await parseJsonBody(request, deleteTransactionSchema);
  if (!parsed.ok) return parsed.response;

  try {
    // Atomic (SQL 18): balance / loan / goal reversals and the deletes in one DB transaction.
    await deleteTransaction(parsed.data.transactionId, { userId: user.id });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof DeleteTransactionError) {
      if (error.cause) return toErrorResponse(error.cause, { status: error.status, publicMessage: error.message });
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return toErrorResponse(error, { status: 500 });
  }
}
