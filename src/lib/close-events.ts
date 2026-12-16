/** Helpers for the «Eventos do ano» calendar on /regras. */

export type CloseEventLike = { id: string; name: string; month: number; day: number | null; amount: number };

export type MonthEvents<E extends CloseEventLike> = {
  /** 1–12. */
  month: number;
  totalCents: number;
  count: number;
  /** Sorted by day (events without a day last), then name. */
  events: E[];
};

/** Always 12 entries (Janeiro → Dezembro); events with an invalid month are ignored. */
export const groupEventsByMonth = <E extends CloseEventLike>(events: readonly E[]): MonthEvents<E>[] => {
  const months: MonthEvents<E>[] = Array.from({ length: 12 }, (_, index) => ({ month: index + 1, totalCents: 0, count: 0, events: [] }));
  for (const event of events) {
    if (!Number.isInteger(event.month) || event.month < 1 || event.month > 12) continue;
    const entry = months[event.month - 1];
    entry.events.push(event);
    entry.count += 1;
    entry.totalCents += Math.round((Number(event.amount) || 0) * 100);
  }
  for (const entry of months) {
    entry.events.sort((a, b) => (a.day ?? 99) - (b.day ?? 99) || a.name.localeCompare(b.name, "pt"));
  }
  return months;
};
