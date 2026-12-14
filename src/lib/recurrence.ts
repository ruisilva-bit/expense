/**
 * T404: recurrence dates — the single TypeScript copy of the frequency parsing and of the
 * "next occurrence" algorithm. supabase/sql/22_materialize_recurring_v1.sql implements EXACTLY the
 * same rules in SQL (recurrence_next_occurrence_v1); keep both in sync.
 *
 * Monthly (and yearly = 12 months) dates are anchored to the day of the first occurrence
 * (recurring_transactions.anchor_day): next = first day of (month + interval), with
 * day = min(anchorDay, last day of that month). So 31 Jan → 28/29 Feb → 31 Mar → 30 Apr, and a
 * yearly 29 Feb → 28 Feb in common years (→ 29 Feb again in the next leap year).
 * Daily / weekly add 1 / 7 days × interval.
 *
 * "Today" is the calendar date in Europe/Lisbon (MASTER_PLAN §8), in SQL and in TypeScript.
 *
 * Pure (no "server-only") so it can be unit tested.
 */

export type FrequencyUnit = "day" | "week" | "month" | "year";
export type Frequency = `every:${number}:${FrequencyUnit}`;

export const RECURRENCE_TIME_ZONE = "Europe/Lisbon";

const UNIT_PATTERN = "(day|days|week|weeks|month|months|year|years)";
const MODERN = new RegExp(`^every:(\\d+):${UNIT_PATTERN}$`);
const TEXT = new RegExp(`^every\\s+(\\d+)\\s+${UNIT_PATTERN}$`);
const NORMALIZED = /^every:(\d+):(day|week|month|year)$/;

const singular = (unit: string) => (unit.endsWith("s") ? unit.slice(0, -1) : unit) as FrequencyUnit;

/** Canonical form stored in recurring_transactions.frequency; anything unknown → every:1:month. */
export function normalizeFrequency(value: unknown): Frequency {
  const raw = (typeof value === "string" ? value : "").trim().toLowerCase();
  if (!raw) return "every:1:month";

  const match = raw.match(MODERN) ?? raw.match(TEXT);
  if (match) {
    const interval = Math.max(1, Number(match[1] ?? 1));
    return `every:${interval}:${singular(match[2] ?? "month")}`;
  }

  if (raw === "daily") return "every:1:day";
  if (raw === "weekly") return "every:1:week";
  if (raw === "monthly") return "every:1:month";
  if (raw === "quarterly") return "every:3:month";
  if (raw === "yearly") return "every:1:year";
  return "every:1:month";
}

export function parseFrequency(value: unknown): { interval: number; unit: FrequencyUnit } {
  const parsed = normalizeFrequency(value).match(NORMALIZED);
  if (!parsed) return { interval: 1, unit: "month" };
  return { interval: Math.max(1, Number(parsed[1] ?? 1)), unit: parsed[2] as FrequencyUnit };
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (value: number, size = 2) => String(value).padStart(size, "0");

function parseIsoDate(value: string) {
  const match = value.match(ISO_DATE);
  if (!match) throw new Error(`Invalid ISO date: ${value}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

const formatIsoDate = (year: number, month: number, day: number) => `${pad(year, 4)}-${pad(month)}-${pad(day)}`;

export function isLeapYear(year: number) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Day of month of an ISO date (the anchor of a rule whose anchor_day is not stored yet). */
export function anchorDayOf(isoDate: string) {
  return parseIsoDate(isoDate).day;
}

/** recurring_transactions.anchor_day, or the day of next_execution_date while it is NULL (SQL does the same). */
export function effectiveAnchorDay(row: { anchor_day?: number | string | null; next_execution_date: string }) {
  const stored = Number(row.anchor_day);
  if (row.anchor_day !== null && row.anchor_day !== undefined && Number.isInteger(stored) && stored >= 1 && stored <= 31) {
    return stored;
  }
  return anchorDayOf(row.next_execution_date);
}

/** Adds whole days to an ISO date (UTC arithmetic: no DST effects). */
export function addDays(isoDate: string, days: number) {
  const { year, month, day } = parseIsoDate(isoDate);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return formatIsoDate(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** First day of (month of `isoDate` + months), day = min(anchorDay, last day of that month). */
export function addMonthsAnchored(isoDate: string, months: number, anchorDay: number) {
  const { year, month } = parseIsoDate(isoDate);
  const total = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(total / 12);
  const nextMonth = total - nextYear * 12 + 1;
  const anchor = Math.min(31, Math.max(1, Math.trunc(anchorDay) || 1));
  return formatIsoDate(nextYear, nextMonth, Math.min(anchor, daysInMonth(nextYear, nextMonth)));
}

/** The occurrence after `current` for the rule's frequency and anchor day. */
export function nextOccurrenceDate(current: string, frequency: unknown, anchorDay: number): string {
  const { interval, unit } = parseFrequency(frequency);
  if (unit === "day") return addDays(current, interval);
  if (unit === "week") return addDays(current, interval * 7);
  if (unit === "month") return addMonthsAnchored(current, interval, anchorDay);
  return addMonthsAnchored(current, interval * 12, anchorDay);
}

/** Today's calendar date (YYYY-MM-DD) in Europe/Lisbon — the "today" of SQL 22 too. */
export function todayInTimeZone(now: Date = new Date(), timeZone: string = RECURRENCE_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
