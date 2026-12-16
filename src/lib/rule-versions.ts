/**
 * Fixed amounts per account versioned by month (SQL 33: monthly_close_account_rule_versions).
 * Pure (no I/O): shared by the monthly close, the dashboard, /api/monthly-close/rules and /regras.
 *
 * The fixed amount of account A in month M is the one of the version with the greatest
 * effectiveFrom <= M; no such version = no rule. Months are `YYYY-MM-01`, money in integer cents.
 * The versions back-filled by SQL 33 start at RULE_ORIGIN (1970-01-01): "every month until …".
 */
import { formatEur } from "./format";

export type RuleVersion = { accountId: string; effectiveFrom: string; amountCents: number };
export type RuleChange = { accountId: string; amountCents: number; fromMonth: string; onlyThisMonth: boolean };
export type RuleChangeResult = {
  /** Rows to insert or update (by accountId + effectiveFrom). */
  upserts: RuleVersion[];
  /** Rows to delete. */
  deletes: RuleVersion[];
  /** The history of the account after the change (sorted). */
  next: RuleVersion[];
};

export const RULE_ORIGIN = "1970-01-01";

export class RuleChangeError extends Error {}

const MONTHS_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const isMonthStart = (m: string) => /^\d{4}-(0[1-9]|1[0-2])-01$/.test(m);
const pad = (n: number) => String(n).padStart(2, "0");

/** `month` (YYYY-MM-01) plus `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const total = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + delta;
  const y = Math.floor(total / 12);
  return `${y}-${pad(total - y * 12 + 1)}-01`;
}

/** "nov 2026". */
export const monthLabel = (month: string) => `${MONTHS_SHORT[Number(month.slice(5, 7)) - 1] ?? ""} ${month.slice(0, 4)}`;

/** Versions of one account, oldest first. */
export function historyOf(versions: RuleVersion[], accountId: string): RuleVersion[] {
  return versions.filter((x) => x.accountId === accountId).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
}

/** Fixed amount (cents) of `accountId` in the month of `month` (any day), or null when no version is in force. */
export function fixedForMonth(versions: RuleVersion[], accountId: string, month: string): number | null {
  const key = `${month.slice(0, 7)}-01`;
  let found: RuleVersion | null = null;
  for (const x of versions) {
    if (x.accountId !== accountId || x.effectiveFrom > key) continue;
    if (!found || x.effectiveFrom > found.effectiveFrom) found = x;
  }
  return found ? found.amountCents : null;
}

/** Drops versions whose amount equals the one in force just before them (they change nothing). */
function normalize(history: RuleVersion[]): RuleVersion[] {
  const out: RuleVersion[] = [];
  for (const x of history) {
    if (out.length > 0 && out[out.length - 1].amountCents === x.amountCents) continue;
    out.push(x);
  }
  return out;
}

function diff(accountId: string, before: RuleVersion[], after: RuleVersion[]): RuleChangeResult {
  const prev = new Map(before.map((x) => [x.effectiveFrom, x]));
  const next = new Map(after.map((x) => [x.effectiveFrom, x]));
  const upserts = after.filter((x) => prev.get(x.effectiveFrom)?.amountCents !== x.amountCents);
  const deletes = before.filter((x) => !next.has(x.effectiveFrom));
  return { upserts, deletes, next: historyOf(after, accountId) };
}

/**
 * The rows to write so that `accountId` has `amountCents` from `fromMonth` on (later versions are kept),
 * or, with onlyThisMonth, in `fromMonth` only: the amount that was in force in `fromMonth` comes back the
 * month after, unless that month already has its own version. Versions made redundant are deleted.
 */
export function applyRuleChange(versions: RuleVersion[], change: RuleChange): RuleChangeResult {
  const { accountId, amountCents, fromMonth, onlyThisMonth } = change;
  if (!isMonthStart(fromMonth)) throw new RuleChangeError("Mês inválido (use AAAA-MM-01).");
  if (!Number.isInteger(amountCents) || amountCents < 0) throw new RuleChangeError("Montante inválido.");
  const before = historyOf(versions, accountId);
  const map = new Map(before.map((x) => [x.effectiveFrom, x]));
  if (onlyThisMonth) {
    const nextMonth = shiftMonth(fromMonth, 1);
    if (!map.has(nextMonth)) {
      const previous = fixedForMonth(before, accountId, fromMonth);
      if (previous === null) {
        throw new RuleChangeError("Esta conta não tem um valor fixo em vigor neste mês: use «A partir de» em vez de «Só neste mês».");
      }
      map.set(nextMonth, { accountId, effectiveFrom: nextMonth, amountCents: previous });
    }
  }
  map.set(fromMonth, { accountId, effectiveFrom: fromMonth, amountCents });
  return diff(accountId, before, normalize(historyOf([...map.values()], accountId)));
}

/** Deletes the version of `accountId` that starts at `effectiveFrom`; the last remaining version cannot be deleted. */
export function applyRuleDelete(versions: RuleVersion[], accountId: string, effectiveFrom: string): RuleChangeResult {
  const before = historyOf(versions, accountId);
  if (!before.some((x) => x.effectiveFrom === effectiveFrom)) throw new RuleChangeError("Alteração do valor fixo não encontrada.");
  if (before.length === 1) throw new RuleChangeError("Não é possível eliminar o único valor fixo da conta: altere o montante.");
  return diff(accountId, before, before.filter((x) => x.effectiveFrom !== effectiveFrom));
}

export type HistoryEntry = RuleVersion & { until: string | null; label: string };

/** Human ranges: "650,00 € até nov 2026", "800,00 € em dez 2026", "700,00 € a partir de jan 2027". */
export function describeHistory(versions: RuleVersion[], accountId: string): HistoryEntry[] {
  const history = historyOf(versions, accountId);
  return history.map((x, i) => {
    const until = i + 1 < history.length ? shiftMonth(history[i + 1].effectiveFrom, -1) : null;
    const amount = formatEur(x.amountCents / 100);
    const origin = x.effectiveFrom <= RULE_ORIGIN;
    let label: string;
    if (until === null) label = origin ? `${amount} em todos os meses` : `${amount} a partir de ${monthLabel(x.effectiveFrom)}`;
    else if (origin) label = `${amount} até ${monthLabel(until)}`;
    else if (until === x.effectiveFrom) label = `${amount} em ${monthLabel(until)}`;
    else label = `${amount} de ${monthLabel(x.effectiveFrom)} a ${monthLabel(until)}`;
    return { ...x, until, label };
  });
}
