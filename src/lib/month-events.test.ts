import assert from "node:assert/strict";
import test from "node:test";
import { eventsForMonth } from "./month-events";

const ev = (id: string, month: number, amount: number, day: number | null = null, name = id) => ({ id, name, month, day, amount });
const list = [ev("c", 12, 50, null, "Sem dia"), ev("b", 12, 100.1, 20, "Natal"), ev("a", 12, 20.2, 5, "Aniversário"), ev("x", 3, 9, 1)];

test("keeps only the month, sorted by day with no-day last, and totals in cents", () => {
  const r = eventsForMonth(list, "2026-12-01", "2026-12-01");
  assert.deepEqual(r.events.map((e) => e.id), ["a", "b", "c"]);
  assert.equal(r.totalCents, 17030);
  assert.equal(r.events[1].amountCents, 10010);
  assert.equal(r.events[0].day, 5);
  assert.equal(r.events[2].day, null);
});

test("current month: past = day before today; today and no-day are not past", () => {
  assert.deepEqual(eventsForMonth(list, "2026-12-01", "2026-12-20").events.map((e) => e.past), [true, false, false]);
  assert.deepEqual(eventsForMonth(list, "2026-12-01", "2026-12-21").events.map((e) => e.past), [true, true, false]);
});

test("past months are all past, future months none", () => {
  assert.ok(eventsForMonth(list, "2026-12-01", "2027-01-10").events.every((e) => e.past));
  assert.ok(eventsForMonth(list, "2026-12-01", "2026-11-30").events.every((e) => !e.past));
});

test("empty month", () => {
  assert.deepEqual(eventsForMonth(list, "2026-07-01", "2026-12-01"), { events: [], totalCents: 0 });
});
