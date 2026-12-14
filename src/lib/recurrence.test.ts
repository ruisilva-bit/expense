import assert from "node:assert/strict";
import test from "node:test";
import {
  addMonthsAnchored,
  anchorDayOf,
  effectiveAnchorDay,
  nextOccurrenceDate,
  normalizeFrequency,
  parseFrequency,
  todayInTimeZone,
} from "./recurrence";

/** Successive occurrences from `start` (the first one included). */
const series = (start: string, frequency: string, count: number, anchor = anchorDayOf(start)) => {
  const out = [start];
  while (out.length < count) out.push(nextOccurrenceDate(out[out.length - 1], frequency, anchor));
  return out;
};

test("normalizeFrequency: canonical, plural, text and legacy names", () => {
  assert.equal(normalizeFrequency("every:2:weeks"), "every:2:week");
  assert.equal(normalizeFrequency(" Every 3 Months "), "every:3:month");
  assert.equal(normalizeFrequency("every:0:day"), "every:1:day");
  assert.equal(normalizeFrequency("daily"), "every:1:day");
  assert.equal(normalizeFrequency("weekly"), "every:1:week");
  assert.equal(normalizeFrequency("monthly"), "every:1:month");
  assert.equal(normalizeFrequency("quarterly"), "every:3:month");
  assert.equal(normalizeFrequency("yearly"), "every:1:year");
  assert.equal(normalizeFrequency(""), "every:1:month");
  assert.equal(normalizeFrequency(null), "every:1:month");
  assert.equal(normalizeFrequency(42), "every:1:month");
  assert.equal(normalizeFrequency("fortnightly"), "every:1:month");
  assert.deepEqual(parseFrequency("quarterly"), { interval: 3, unit: "month" });
});

test("monthly 31 Jan → 28 Feb → 31 Mar → 30 Apr (common year)", () => {
  assert.deepEqual(series("2025-01-31", "every:1:month", 5), ["2025-01-31", "2025-02-28", "2025-03-31", "2025-04-30", "2025-05-31"]);
});

test("monthly 31 Jan → 29 Feb in a leap year", () => {
  assert.deepEqual(series("2024-01-31", "monthly", 3), ["2024-01-31", "2024-02-29", "2024-03-31"]);
});

test("monthly 30 Jan → 28 Feb → 30 Mar", () => {
  assert.deepEqual(series("2025-01-30", "monthly", 3), ["2025-01-30", "2025-02-28", "2025-03-30"]);
});

test("monthly keeps the anchor even when started from a clamped date", () => {
  // A rule anchored on 31 whose next_execution_date is already 28 Feb.
  assert.equal(nextOccurrenceDate("2025-02-28", "every:1:month", 31), "2025-03-31");
  assert.equal(nextOccurrenceDate("2025-02-28", "every:1:month", 28), "2025-03-28");
});

test("intervals above one month and year boundary", () => {
  assert.deepEqual(series("2025-11-30", "quarterly", 4), ["2025-11-30", "2026-02-28", "2026-05-30", "2026-08-30"]);
  assert.deepEqual(series("2025-12-31", "every:2:month", 3), ["2025-12-31", "2026-02-28", "2026-04-30"]);
  assert.equal(nextOccurrenceDate("2025-12-15", "monthly", 15), "2026-01-15");
  assert.equal(nextOccurrenceDate("2025-01-31", "every:13:month", 31), "2026-02-28");
  assert.equal(addMonthsAnchored("2025-12-31", 1, 31), "2026-01-31");
});

test("weekly and daily add 7 / 1 days, across month and year", () => {
  assert.deepEqual(series("2025-12-25", "weekly", 3), ["2025-12-25", "2026-01-01", "2026-01-08"]);
  assert.deepEqual(series("2024-02-27", "daily", 4), ["2024-02-27", "2024-02-28", "2024-02-29", "2024-03-01"]);
  assert.equal(nextOccurrenceDate("2025-12-31", "every:1:day", 31), "2026-01-01");
  assert.equal(nextOccurrenceDate("2025-03-29", "every:2:week", 29), "2025-04-12");
  // DST change in Europe (30 Mar 2025) does not shift dates.
  assert.equal(nextOccurrenceDate("2025-03-29", "daily", 29), "2025-03-30");
  assert.equal(nextOccurrenceDate("2025-03-30", "daily", 30), "2025-03-31");
});

test("yearly 29 Feb → 28 Feb in common years → 29 Feb in the next leap year", () => {
  assert.deepEqual(series("2024-02-29", "yearly", 5), ["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
  assert.equal(nextOccurrenceDate("2025-06-15", "every:2:year", 15), "2027-06-15");
});

test("effectiveAnchorDay: stored anchor_day, else the day of next_execution_date", () => {
  assert.equal(effectiveAnchorDay({ anchor_day: 31, next_execution_date: "2025-02-28" }), 31);
  assert.equal(effectiveAnchorDay({ anchor_day: "30", next_execution_date: "2025-02-28" }), 30);
  assert.equal(effectiveAnchorDay({ anchor_day: null, next_execution_date: "2025-02-28" }), 28);
  assert.equal(effectiveAnchorDay({ next_execution_date: "2025-01-05" }), 5);
  assert.equal(effectiveAnchorDay({ anchor_day: 0, next_execution_date: "2025-01-05" }), 5);
});

test("todayInTimeZone: calendar date in Europe/Lisbon", () => {
  // 23:30 UTC on 31 Jul is already 1 Aug in Lisbon (WEST, UTC+1).
  assert.equal(todayInTimeZone(new Date("2025-07-31T23:30:00Z")), "2025-08-01");
  // 23:30 UTC on 31 Dec is still 31 Dec in Lisbon (WET, UTC+0).
  assert.equal(todayInTimeZone(new Date("2025-12-31T23:30:00Z")), "2025-12-31");
  assert.equal(todayInTimeZone(new Date("2025-12-31T23:30:00Z"), "Asia/Tokyo"), "2026-01-01");
});
