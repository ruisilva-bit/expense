import "server-only";
import { ensureAccountAccess, ensureAccountsActive, ensureFamilyMember } from "@/lib/api-auth";
import { duplicateFlags, type DedupeCandidate } from "@/lib/import-dedupe";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkImportRow, type ImportRequest, type ImportRow } from "@/lib/validation/import";
import type { CreateTransactionInput } from "@/lib/validation/transactions";
import { createTransactionsBatch, CreateTransactionError } from "./create";

const PAGE_SIZE = 1000;
const MAX_EXISTING_ROWS = 20_000;

export type ImportFailure = { row: number; reason: string };
export type ImportPreview = { rows: Array<{ row: number; duplicate: boolean }>; failed: ImportFailure[] };
export type ImportSummary = { created: number; skipped: number; failed: ImportFailure[] };

export class ImportTransactionsError extends Error {
  readonly status: number;
  readonly cause: unknown;

  constructor(status: number, message: string, cause?: unknown) {
    super(message);
    this.name = "ImportTransactionsError";
    this.status = status;
    this.cause = cause;
  }
}

/** Existing rows of the account between the first and last date of the import (for duplicates). */
async function loadExisting(familyId: string, accountId: string, rows: ImportRow[]): Promise<DedupeCandidate[]> {
  if (!rows.length) return [];
  const dates = rows.map((row) => row.date).sort();
  const admin = supabaseAdmin();
  const existing: DedupeCandidate[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const res = await admin
      .from("transactions")
      .select("id,bank_account_id,date,amount,description")
      .eq("family_id", familyId)
      .eq("bank_account_id", accountId)
      .gte("date", dates[0])
      .lte("date", dates[dates.length - 1])
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (res.error) throw new ImportTransactionsError(400, "Não foi possível verificar os duplicados.", res.error);
    const block = (res.data ?? []) as DedupeCandidate[];
    existing.push(...block);
    if (existing.length > MAX_EXISTING_ROWS) {
      throw new ImportTransactionsError(
        400,
        "O ficheiro abrange um período com demasiados movimentos nesta conta. Divida o ficheiro e tente novamente."
      );
    }
    if (block.length < PAGE_SIZE) break;
  }
  return existing;
}

/**
 * T605: CSV import into one account the user can see.
 * - every row is validated on its own (zod): invalid rows are reported, valid ones go on;
 * - dryRun: duplicate flags (same account + date + amount + normalised description) and the invalid rows;
 * - otherwise: rows with `skip` are counted as skipped; the others are created through
 *   create_transaction_v1 (createTransactionsBatch), assigned to the default member (the account's
 *   owner; on a shared account the importing human, or the family's first human owner). A row that
 *   fails is reported with its reason; the rows already created stay (the summary says what happened).
 */
export async function importTransactions(
  input: ImportRequest,
  ctx: { userId: string }
): Promise<ImportPreview | ImportSummary> {
  const { familyId, bank_account_id: accountId } = input;

  const membership = await ensureFamilyMember(familyId, ctx.userId);
  if (!membership.ok) throw new ImportTransactionsError(membership.status, membership.error);
  const access = await ensureAccountAccess(familyId, ctx.userId, accountId);
  if (!access.ok) throw new ImportTransactionsError(access.status, access.error);
  const active = await ensureAccountsActive([accountId]);
  if (!active.ok) throw new ImportTransactionsError(active.status, active.error);

  const failed: ImportFailure[] = [];
  const valid: ImportRow[] = [];
  input.rows.forEach((raw, index) => {
    const check = checkImportRow(raw, index);
    if (check.ok) valid.push(check.row);
    else failed.push({ row: check.row, reason: check.reason });
  });

  if (input.dryRun) {
    const existing = await loadExisting(familyId, accountId, valid);
    const flags = duplicateFlags(
      valid.map((row) => ({ bank_account_id: accountId, date: row.date, amount: row.amount, description: row.description })),
      existing
    );
    return { rows: valid.map((row, index) => ({ row: row.row, duplicate: flags[index] })), failed };
  }

  const toCreate = valid.filter((row) => !row.skip);
  const skipped = valid.length - toCreate.length;
  const inputs: CreateTransactionInput[] = toCreate.map((row) => ({
    familyId,
    bank_account_id: accountId,
    to_bank_account_id: null,
    assigned_to: null,
    member_ids: undefined,
    amount: row.amount,
    type: row.type,
    category_id: row.category_id ?? null,
    loan_id: null,
    description: row.description,
    date: row.date,
  }));

  let outcomes;
  try {
    outcomes = await createTransactionsBatch(inputs, { userId: ctx.userId, familyId, bankAccountId: accountId });
  } catch (error) {
    if (error instanceof CreateTransactionError) throw new ImportTransactionsError(error.status, error.message, error.cause);
    throw error;
  }

  let created = 0;
  outcomes.forEach((outcome, index) => {
    if (outcome.ok) {
      created += 1;
      return;
    }
    if (outcome.cause) console.error({ context: "transactions import", row: toCreate[index].row, error: outcome.cause });
    failed.push({ row: toCreate[index].row, reason: outcome.error });
  });
  failed.sort((a, b) => a.row - b.row);
  return { created, skipped, failed };
}
