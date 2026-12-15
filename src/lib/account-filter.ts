/** Accounts archived by SQL 29 (archived_at set) stay out of pickers, totals and new movements. */
export function activeAccounts<T extends { archived_at?: string | null }>(rows: T[]): T[] {
  return rows.filter((row) => !row.archived_at);
}

/** Ids in `next` that differ from their `prev`; only these need an "archived" check on an edit. */
export function changedAccountIds(pairs: Array<[prev: string | null | undefined, next: string | null | undefined]>): string[] {
  const out = new Set<string>();
  for (const [prev, next] of pairs) if (next && next !== prev) out.add(next);
  return Array.from(out);
}
