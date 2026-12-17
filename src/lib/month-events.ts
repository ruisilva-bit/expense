/** Events of the displayed month for the dashboard card «Eventos do mês». */
import { groupEventsByMonth, type CloseEventLike } from "./close-events";

export type MonthEventView = {
  id: string;
  name: string;
  day: number | null;
  /** Euros. */
  amount: number;
  amountCents: number;
  past: boolean;
};

/**
 * `month` is `YYYY-MM-01`, `today` is `YYYY-MM-DD` (Europe/Lisbon). Sorted by day (no day last), then name.
 * past: day < today's day in the current month; every dated event of a past month; never in a future month.
 * An event without a day is never "past" in the current month (it has no date to have gone by).
 */
export function eventsForMonth(events: readonly CloseEventLike[], month: string, today: string) {
  const monthNumber = Number(month.slice(5, 7));
  const key = month.slice(0, 7);
  const todayKey = today.slice(0, 7);
  const todayDay = Number(today.slice(8, 10));
  const entry = groupEventsByMonth(events)[monthNumber - 1];
  const list: MonthEventView[] = (entry?.events ?? []).map((event) => ({
    id: event.id,
    name: event.name,
    day: event.day,
    amount: Number(event.amount) || 0,
    amountCents: Math.round((Number(event.amount) || 0) * 100),
    past: key < todayKey ? true : key === todayKey ? event.day !== null && event.day < todayDay : false,
  }));
  return { events: list, totalCents: entry?.totalCents ?? 0 };
}
