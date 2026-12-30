/**
 * Pure helpers for update_transaction_v1 (SQL 19). No "server-only" so they can be unit tested.
 *
 * Reproduces PATCH /api/transactions as it was before T304 (see UPDATE_BEHAVIOR.md):
 *   - the branch (goal movement → transfer → normal), in the same order;
 *   - the "next" values inherited from the old row (amount, account, members, loan, date…);
 *   - the descriptions and system tags ([members:], [loan:], [transfer:<id>:<side>],
 *     [goal:] [goal-move:]), built here exactly as before; SQL only joins them (single space)
 *     and adds the fallbacks that need names it reads under lock (goal / account names).
 * The `expected` snapshot of the old row lets SQL refuse (HF409) when the row changed between
 * this read and the lock, because everything inherited here came from that read.
 *
 * The *Deltas functions are the reference model of the balance / goal / loan arithmetic that
 * SQL 19 applies under lock (kept in sync with it; used by the tests and the characterization).
 */
import { stripGoalTags, type GoalMoveType } from "../../lib/goal-moves";
import { effectiveTransactionMeta, type TransactionMetaSource } from "../../lib/tx-meta";
import { effectiveMemberIds, stripMemberTag, withMemberIdsTag } from "../../lib/member-tags";
import { stripReservedTags } from "../../lib/reserved-tags";
import type { UpdateTransactionInput } from "../../lib/validation/transactions";
import { mapUpdateTransactionRpcError, toCents, type RpcCaller } from "../finance/rpc-errors";
import { isTransferType } from "./delete-plan";
import {
  formatLoanTag,
  formatTransferTag,
  parseCreateTransactionResult,
  type CreatedTransaction,
  type CreatedTransactionRow,
  type TransferSide,
} from "./payload";

/** Same columns the PATCH has always read and returned. */
export type ExistingTransactionRow = CreatedTransactionRow & TransactionMetaSource;

/** Same response shapes as before: `{ transaction }` or `{ transaction, transactions, transfer_id }`. */
export type UpdatedTransaction = CreatedTransaction;

export type Failure = { ok: false; status: number; error: string };

// ------------------------------------------------------------------ tags (same regexes as the route)

const LOAN_TAG_REGEX = /\[loan:([0-9a-fA-F-]{36})\]/;
const LOAN_TAG_STRIP_REGEX = /\s*\[loan:[0-9a-fA-F-]{36}\]\s*/g;
const TRANSFER_TAG_REGEX = /\[transfer:([0-9a-fA-F-]{36})(?::(source|dest))?\]/;
const TRANSFER_TAG_STRIP_REGEX = /\s*\[transfer:[0-9a-fA-F-]{36}(?::(?:source|dest))?\]\s*/g;
const RECURRING_TAG_STRIP_REGEX = /\s*\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]\s*/g;

const stripWith = (regex: RegExp) => (description: string | null | undefined) => {
  if (!description) return null;
  return description.replace(regex, " ").trim() || null;
};
const stripLoanTag = stripWith(LOAN_TAG_STRIP_REGEX);
const stripTransferTag = stripWith(TRANSFER_TAG_STRIP_REGEX);
const stripRecurringTag = stripWith(RECURRING_TAG_STRIP_REGEX);

/** The visible part of a stored description (all system tags removed), as the route does. */
export const stripSystemTags = (description: string | null | undefined) =>
  stripMemberTag(stripLoanTag(stripTransferTag(stripRecurringTag(stripGoalTags(description)))));

export const extractLoanTagId = (description: string | null | undefined) =>
  description?.match(LOAN_TAG_REGEX)?.[1] ?? null;

export const extractTransferTag = (description: string | null | undefined) => {
  const match = description?.match(TRANSFER_TAG_REGEX);
  if (!match?.[1]) return null;
  const side: TransferSide | null = match[2] === "source" || match[2] === "dest" ? match[2] : null;
  return { id: match[1], side };
};

export type TxnType = "income" | "expense" | "transfer";

/** normalizeType of the route: income, the transfer aliases, everything else is an expense. */
export const normalizeTxnType = (value: unknown): TxnType => {
  if (value === "income") return "income";
  if (isTransferType(value as string | null)) return "transfer";
  return "expense";
};

const asNumber = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

// -------------------------------------------------------------------------------- branch

export type UpdatePlan =
  | { kind: "goal_move"; goalId: string; moveType: GoalMoveType }
  | { kind: "transfer"; taggedTransfer: { id: string; side: TransferSide | null } | null }
  | { kind: "transfer_type_change" }
  | { kind: "normal" };

/** Which branch PATCH takes (goal movement first, then transfer, then normal). */
export function planTransactionUpdate(
  existing: Pick<ExistingTransactionRow, "type" | "description"> & TransactionMetaSource,
  input: Pick<UpdateTransactionInput, "type">,
): UpdatePlan {
  // T403: metadata from the columns first, the tags only as fallback (same rule as SQL 21c).
  const meta = effectiveTransactionMeta(existing);
  const goalMove = meta.goalMove;
  if (goalMove) {
    return { kind: "goal_move", goalId: goalMove.goalId, moveType: goalMove.moveType };
  }
  const existingType = normalizeTxnType(existing.type);
  const nextType = input.type ? normalizeTxnType(input.type) : existingType;
  if (existingType === "transfer" || nextType === "transfer") {
    if (existingType !== "transfer" || nextType !== "transfer") return { kind: "transfer_type_change" };
    return { kind: "transfer", taggedTransfer: meta.transferId ? { id: meta.transferId, side: meta.transferSide } : null };
  }
  return { kind: "normal" };
}

// ------------------------------------------------------------------ shared "next" values

/** Snapshot of the read row; SQL refuses with transaction_changed (409) when it differs. */
export type ExpectedSnapshot = {
  bank_account_id: string | null;
  amount: number | string | null;
  type: string | null;
  description: string | null;
  assigned_to: string | null;
  category_id: string | null;
  date: string | null;
};

export const expectedSnapshot = (existing: ExistingTransactionRow): ExpectedSnapshot => ({
  bank_account_id: existing.bank_account_id ?? null,
  amount: existing.amount ?? null,
  type: existing.type ?? null,
  description: existing.description ?? null,
  assigned_to: existing.assigned_to ?? null,
  category_id: existing.category_id ?? null,
  date: existing.date ?? null,
});

/** Visible description: the new one (already stripped by zod, stripped again) or the old one without tags. */
export const nextVisibleDescription = (existing: ExistingTransactionRow, input: UpdateTransactionInput) =>
  input.description !== undefined ? stripReservedTags(input.description) || null : stripSystemTags(existing.description);

/** |payload.amount| or the old amount (cents, as POST does since T302). */
export const nextAmountOf = (existing: ExistingTransactionRow, input: UpdateTransactionInput) =>
  toCents(input.amount !== undefined ? Math.abs(asNumber(input.amount)) : asNumber(existing.amount));

export type NextMembers = {
  /** Stored in transactions.assigned_to (assigned_to, else the first member). */
  assignedMember: string | null;
  /** Validated in SQL after assignedMember (same set and order as before). */
  memberIds: string[];
  /** Visible description + [members:…] tag. */
  taggedDescription: string | null;
};

export function nextMembersOf(existing: ExistingTransactionRow, input: UpdateTransactionInput): NextMembers {
  const nextAssignedTo = input.assigned_to !== undefined ? input.assigned_to?.trim() || null : existing.assigned_to;
  const requested =
    input.member_ids !== undefined
      ? Array.from(new Set((input.member_ids ?? []).map((value) => String(value).trim()).filter(Boolean)))
      : null;
  const memberIds =
    requested ??
    (input.assigned_to !== undefined
      ? nextAssignedTo
        ? [nextAssignedTo]
        : []
      : effectiveMemberIds(existing.assigned_to, existing.description));
  const assignedMember = nextAssignedTo || memberIds[0] || null;
  const taggedDescription = withMemberIdsTag(
    nextVisibleDescription(existing, input),
    memberIds.length ? memberIds : assignedMember ? [assignedMember] : [],
  );
  return { assignedMember, memberIds, taggedDescription };
}

// -------------------------------------------------------------------------- goal movement

export type GoalMovePatch = {
  kind: "goal_move";
  expected: ExpectedSnapshot & { loan_id?: string | null; goal_id?: string | null; goal_move_type?: string | null };
  category_id?: string | null;
  loan_id?: string | null;
  assigned_to?: string | null;
  member_ids?: string[];
  goal_id: string;
  move_type: GoalMoveType;
  bank_account_id: string;
  amount: number;
  date: string;
  /** Visible description without goal tags; null → SQL uses "Transferência para/do goal: <nome>". */
  description: string | null;
  goal_tags: string;
};

export const formatGoalMoveTags = (goalId: string, moveType: GoalMoveType) => `[goal:${goalId}] [goal-move:${moveType}]`;

export function buildGoalMovePatch(
  existing: ExistingTransactionRow,
  input: UpdateTransactionInput,
  opts: { goalId: string; moveType: GoalMoveType; today: string },
): { ok: true; patch: GoalMovePatch } | Failure {
  if (opts.moveType === "spend" && input.type !== undefined && input.type !== "expense") {
    return { ok: false, status: 400, error: "Uma despesa paga com poupança tem de continuar a ser uma despesa." };
  }
  if (opts.moveType === "spend" && input.bank_account_id && input.bank_account_id !== existing.bank_account_id) {
    return { ok: false, status: 400, error: "A despesa tem de permanecer na conta da própria poupança." };
  }
  const amount = nextAmountOf(existing, input);
  if (!amount) return { ok: false, status: 400, error: "O montante é obrigatório." };
  const bankAccountId = (input.bank_account_id ?? existing.bank_account_id ?? "").trim();
  if (!bankAccountId) return { ok: false, status: 400, error: "A conta bancária é obrigatória." };
  const visible = nextVisibleDescription(existing, input);
  return {
    ok: true,
    patch: {
      kind: "goal_move",
      expected: opts.moveType === "spend" ? { ...expectedSnapshot(existing),
        goal_id: existing.goal_id ?? null, goal_move_type: existing.goal_move_type ?? null, loan_id: existing.loan_id ?? null,
      } : expectedSnapshot(existing),
      ...(opts.moveType === "spend" ? {
        category_id: input.category_id !== undefined ? input.category_id : existing.category_id,
        loan_id: input.loan_id !== undefined ? input.loan_id : effectiveTransactionMeta(existing).loanId,
        assigned_to: nextMembersOf(existing, input).assignedMember,
        member_ids: nextMembersOf(existing, input).memberIds,
      } : {}),
      goal_id: opts.goalId,
      move_type: opts.moveType,
      bank_account_id: bankAccountId,
      amount,
      date: input.date !== undefined ? input.date.slice(0, 10) : (existing.date ?? opts.today),
      description: visible ? stripGoalTags(visible) : null,
      goal_tags: formatGoalMoveTags(opts.goalId, opts.moveType),
    },
  };
}

// -------------------------------------------------------------------------------- transfer

export type TransferAccounts = { id: string; family_id: string; source_account_id: string; dest_account_id: string };

/** Side being edited: the row's tag side, else dest when the row sits on the transfer's dest account. */
export function transferEditedSide(
  existing: Pick<ExistingTransactionRow, "bank_account_id">,
  transfer: Pick<TransferAccounts, "dest_account_id">,
  taggedSide: TransferSide | null | undefined,
): TransferSide {
  return taggedSide ?? (existing.bank_account_id === transfer.dest_account_id ? "dest" : "source");
}

/** New source/dest: bank_account_id replaces the edited side's account (dest only without to_bank_account_id). */
export function nextTransferAccounts(args: {
  transfer: Pick<TransferAccounts, "source_account_id" | "dest_account_id">;
  editedSide: TransferSide;
  bankAccountId?: string | null;
  toBankAccountId?: string | null;
}): { sourceAccountId: string; destAccountId: string } {
  let sourceAccountId = args.transfer.source_account_id;
  let destAccountId = args.transfer.dest_account_id;
  const requestedBank = args.bankAccountId?.trim();
  const requestedDest = args.toBankAccountId?.trim();
  if (requestedBank) {
    if (args.editedSide === "dest" && !requestedDest) destAccountId = requestedBank;
    else sourceAccountId = requestedBank;
  }
  if (requestedDest) destAccountId = requestedDest;
  return { sourceAccountId, destAccountId };
}

export type TransferPatch = {
  kind: "transfer";
  type: "transfer";
  expected: ExpectedSnapshot;
  transfer_id: string;
  /** The transfer accounts this plan was computed from; SQL refuses (transfer_mismatch) if they changed. */
  expected_source_account_id: string;
  expected_dest_account_id: string;
  source_account_id: string;
  dest_account_id: string;
  amount: number;
  date: string;
  assigned_to: string | null;
  member_ids: string[];
  /** Base of both descriptions and stored on transfers.description; null → "Transfer to/from <conta>". */
  tagged_description: string | null;
  transfer_source_tag: string;
  transfer_dest_tag: string;
};

export function buildTransferPatch(
  existing: ExistingTransactionRow,
  input: UpdateTransactionInput,
  opts: { transfer: TransferAccounts; editedSide: TransferSide; today: string },
): { ok: true; patch: TransferPatch } | Failure {
  const { transfer } = opts;
  const { sourceAccountId, destAccountId } = nextTransferAccounts({
    transfer,
    editedSide: opts.editedSide,
    bankAccountId: input.bank_account_id,
    toBankAccountId: input.to_bank_account_id,
  });
  if (!destAccountId) return { ok: false, status: 400, error: "A conta de destino é obrigatória numa transferência." };
  if (sourceAccountId === destAccountId) return { ok: false, status: 400, error: "As contas da transferência têm de ser diferentes." };
  const members = nextMembersOf(existing, input);
  return {
    ok: true,
    patch: {
      kind: "transfer",
      type: "transfer",
      expected: expectedSnapshot(existing),
      transfer_id: transfer.id,
      expected_source_account_id: transfer.source_account_id,
      expected_dest_account_id: transfer.dest_account_id,
      source_account_id: sourceAccountId,
      dest_account_id: destAccountId,
      amount: nextAmountOf(existing, input),
      date: input.date !== undefined ? input.date.slice(0, 10) : (existing.date ?? opts.today),
      assigned_to: members.assignedMember,
      member_ids: members.memberIds,
      tagged_description: members.taggedDescription,
      transfer_source_tag: formatTransferTag(transfer.id, "source"),
      transfer_dest_tag: formatTransferTag(transfer.id, "dest"),
    },
  };
}

// ---------------------------------------------------------------------------------- normal

export type NormalPatch = {
  kind: "normal";
  type: "income" | "expense";
  expected: ExpectedSnapshot;
  bank_account_id: string;
  amount: number;
  /** Only when the body has a date; null keeps the stored date. */
  date: string | null;
  assigned_to: string | null;
  member_ids: string[];
  category_id: string | null;
  /** Requested loan (body loan_id, else the old [loan:] tag); validated even when not applied. */
  loan_id: string | null;
  /** Appended by SQL only when the loan applies (expense + category affects_loan). */
  loan_tag: string | null;
  tagged_description: string | null;
};

export function buildNormalPatch(
  existing: ExistingTransactionRow,
  input: UpdateTransactionInput,
): { ok: true; patch: NormalPatch } | Failure {
  const type = (input.type ? normalizeTxnType(input.type) : normalizeTxnType(existing.type)) as "income" | "expense";
  const bankAccountId = (input.bank_account_id ?? existing.bank_account_id ?? "").trim();
  const members = nextMembersOf(existing, input);
  const loanId = input.loan_id !== undefined ? input.loan_id?.trim() || null : effectiveTransactionMeta(existing).loanId;
  return {
    ok: true,
    patch: {
      kind: "normal",
      type,
      expected: expectedSnapshot(existing),
      bank_account_id: bankAccountId,
      amount: nextAmountOf(existing, input),
      date: input.date !== undefined ? input.date.slice(0, 10) : null,
      assigned_to: members.assignedMember,
      member_ids: members.memberIds,
      category_id: input.category_id !== undefined ? input.category_id?.trim() || null : existing.category_id,
      loan_id: loanId,
      loan_tag: loanId ? formatLoanTag(loanId) : null,
      tagged_description: members.taggedDescription,
    },
  };
}

/**
 * True when the edit would leave an expense without a member (old row has none and the patch names
 * none): the caller then fills `assigned_to` with the default member (same resolver as create).
 */
export function needsDefaultMemberOnUpdate(existing: ExistingTransactionRow, input: UpdateTransactionInput): boolean {
  const nextType = input.type ? normalizeTxnType(input.type) : normalizeTxnType(existing.type);
  return nextType === "expense" && !nextMembersOf(existing, input).assignedMember;
}

/** The old "expense needs a member" check, done before any lookup (same order as before). */
export function checkExpenseMember(
  existing: ExistingTransactionRow,
  input: UpdateTransactionInput,
): { ok: true } | Failure {
  const nextType = input.type ? normalizeTxnType(input.type) : normalizeTxnType(existing.type);
  if (nextType === "expense" && !nextMembersOf(existing, input).assignedMember) {
    return { ok: false, status: 400, error: "A despesa exige pelo menos um membro atribuído." };
  }
  return { ok: true };
}

export type UpdateTransactionPatch = GoalMovePatch | TransferPatch | NormalPatch;

// ------------------------------------------------- reference model of the SQL arithmetic

export type BalanceDelta = { accountId: string; delta: number };

const pushDelta = (out: BalanceDelta[], accountId: string, delta: number) => {
  const rounded = toCents(delta);
  if (rounded) out.push({ accountId, delta: rounded }); // zero deltas are no-ops (as tryApply*Delta)
};

const accountImpact = (type: TxnType, amount: number) => (type === "income" ? amount : type === "expense" ? -amount : 0);

/** Balance deltas of a normal edit: one net delta on the same account, else undo old / apply new. */
export function normalUpdateBalanceDeltas(args: {
  oldAccountId: string;
  oldType: TxnType;
  oldAmount: number;
  nextAccountId: string;
  nextType: TxnType;
  nextAmount: number;
}): BalanceDelta[] {
  const oldImpact = accountImpact(args.oldType, args.oldAmount);
  const newImpact = accountImpact(args.nextType, args.nextAmount);
  const out: BalanceDelta[] = [];
  if (args.oldAccountId === args.nextAccountId) {
    pushDelta(out, args.oldAccountId, newImpact - oldImpact);
  } else {
    pushDelta(out, args.oldAccountId, -oldImpact);
    pushDelta(out, args.nextAccountId, newImpact);
  }
  return out;
}

const goalImpact = (moveType: "allocate" | "release", amount: number) => (moveType === "release" ? amount : -amount);

/** Balance deltas and the goal's next current_amount for an allocate/release edit. */
export function goalMoveUpdateDeltas(args: {
  moveType: "allocate" | "release";
  oldAccountId: string;
  oldAmount: number;
  nextAccountId: string;
  nextAmount: number;
  goalCurrent: number;
}): { balances: BalanceDelta[]; goalNext: number; ok: boolean } {
  const oldImpact = goalImpact(args.moveType, args.oldAmount);
  const newImpact = goalImpact(args.moveType, args.nextAmount);
  const balances: BalanceDelta[] = [];
  if (args.oldAccountId === args.nextAccountId) {
    pushDelta(balances, args.oldAccountId, newImpact - oldImpact);
  } else {
    pushDelta(balances, args.oldAccountId, -oldImpact);
    pushDelta(balances, args.nextAccountId, newImpact);
  }
  const reserveDelta =
    args.moveType === "allocate" ? args.nextAmount - args.oldAmount : args.oldAmount - args.nextAmount;
  const goalNext = toCents(args.goalCurrent + reserveDelta);
  return { balances, goalNext, ok: goalNext >= 0 };
}

/** Transfer edit: undo old (source +old, dest −old), then apply new (source −next, dest +next). */
export function transferUpdateBalanceDeltas(args: {
  oldSourceAccountId: string;
  oldDestAccountId: string;
  oldAmount: number;
  nextSourceAccountId: string;
  nextDestAccountId: string;
  nextAmount: number;
}): BalanceDelta[] {
  const out: BalanceDelta[] = [];
  pushDelta(out, args.oldSourceAccountId, args.oldAmount);
  pushDelta(out, args.oldDestAccountId, -args.oldAmount);
  pushDelta(out, args.nextSourceAccountId, -args.nextAmount);
  pushDelta(out, args.nextDestAccountId, args.nextAmount);
  return out;
}

export type LoanDelta = { loanId: string; delta: number };

/**
 * remaining_amount deltas. Same loan before and after → ONE combined delta (it matters because
 * remaining_amount is clamped at 0); otherwise undo the old loan and apply the new one.
 * `oldAffects` = old type expense && old category affects_loan && old [loan:] tag.
 */
export function loanUpdateDeltas(args: {
  oldLoanId: string | null;
  oldAffects: boolean;
  oldAmount: number;
  nextLoanId: string | null;
  nextAmount: number;
}): LoanDelta[] {
  const out: LoanDelta[] = [];
  const push = (loanId: string, delta: number) => {
    const rounded = toCents(delta);
    if (rounded) out.push({ loanId, delta: rounded });
  };
  if (args.oldLoanId && args.nextLoanId && args.oldLoanId === args.nextLoanId) {
    push(args.nextLoanId, (args.oldAffects ? args.oldAmount : 0) - args.nextAmount);
    return out;
  }
  if (args.oldLoanId && args.oldAffects) push(args.oldLoanId, args.oldAmount);
  if (args.nextLoanId) push(args.nextLoanId, -args.nextAmount);
  return out;
}

// ------------------------------------------------------------------------------- RPC call

export type UpdateRpcOutcome =
  | { ok: true; result: UpdatedTransaction }
  | { ok: false; status: number; error: string; cause?: unknown };

const FALLBACK_MESSAGES: Record<UpdateTransactionPatch["kind"], string> = {
  goal_move: "Não foi possível atualizar o movimento da poupança.",
  transfer: "Não foi possível atualizar a transferência.",
  normal: "Não foi possível atualizar a transação.",
};

/**
 * Calls update_transaction_v1 through an injected `rpc` and maps the outcome.
 * `cause` is set for unexpected errors so the caller logs them (toErrorResponse).
 */
export async function callUpdateTransactionRpc(
  rpc: RpcCaller,
  args: { userId: string; familyId: string; transactionId: string; patch: UpdateTransactionPatch },
): Promise<UpdateRpcOutcome> {
  const fallback = FALLBACK_MESSAGES[args.patch.kind];
  const spend = args.patch.kind === "goal_move" && args.patch.move_type === "spend";
  const { data, error } = await rpc(spend ? "mutate_goal_spend_v1" : "update_transaction_v1", {
    p_user_id: args.userId,
    p_family_id: args.familyId,
    p_transaction_id: args.transactionId,
    p_patch: args.patch,
  });
  if (error) {
    const mapped = mapUpdateTransactionRpcError(error, fallback);
    if (mapped.kind === "known") return { ok: false, status: mapped.status, error: mapped.message };
    return { ok: false, status: mapped.status, error: mapped.message, cause: error };
  }
  const result = parseCreateTransactionResult(data, args.patch.kind === "transfer" ? "transfer" : "normal");
  if (!result) {
    return { ok: false, status: 500, error: fallback, cause: new Error("Unexpected update_transaction_v1 result") };
  }
  return { ok: true, result };
}
