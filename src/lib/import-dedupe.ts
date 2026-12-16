/**
 * T605: duplicate detection for the CSV import. Pure (shared by the import route and the tests).
 *
 * Duplicate = same account + same date + same amount (in cents, sign ignored) + same normalised
 * description (system tags removed, trimmed, lower case, without accents, inner spaces collapsed).
 */
import { stripSystemTags } from "./transaction-export";

export type DedupeCandidate = {
  bank_account_id: string;
  date: string;
  amount: number | string | null;
  description: string | null;
};

/** Trim, lower case, accents removed, runs of whitespace collapsed; system tags removed first. */
export function normalizeImportDescription(description: string | null | undefined): string {
  return stripSystemTags(description)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const cents = (amount: number | string | null) => {
  const value = Math.abs(Number(amount ?? 0));
  return Number.isFinite(value) ? Math.round(value * 100) : NaN;
};

export function dedupeKey(item: DedupeCandidate): string {
  return [item.bank_account_id, (item.date ?? "").slice(0, 10), cents(item.amount), normalizeImportDescription(item.description)].join("|");
}

export function isDuplicate(candidate: DedupeCandidate, existing: readonly DedupeCandidate[]): boolean {
  const key = dedupeKey(candidate);
  return existing.some((item) => dedupeKey(item) === key);
}

/** For many candidates: the keys of `existing` once, then one lookup per candidate. */
export function duplicateFlags(candidates: readonly DedupeCandidate[], existing: readonly DedupeCandidate[]): boolean[] {
  const keys = new Set(existing.map(dedupeKey));
  return candidates.map((candidate) => keys.has(dedupeKey(candidate)));
}
