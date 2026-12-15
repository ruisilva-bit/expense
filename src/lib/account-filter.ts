/** Accounts archived by SQL 29 (archived_at set) stay out of pickers, totals and new movements. */
export function activeAccounts<T extends { archived_at?: string | null }>(rows: T[]): T[] {
  return rows.filter((row) => !row.archived_at);
}
