import assert from "node:assert/strict";
import test from "node:test";
import { groupEventsByMonth } from "./close-events";

const ev = (id: string, month: number, amount: number, day: number | null = null, name = id) => ({ id, name, month, day, amount });

test("always returns the 12 months, empty ones included", () => {
  const months = groupEventsByMonth([]);
  assert.equal(months.length, 12);
  assert.deepEqual(months.map((m) => m.month), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.ok(months.every((m) => m.count === 0 && m.totalCents === 0 && m.events.length === 0));
});

test("sums totals in cents without float drift and counts events", () => {
  const months = groupEventsByMonth([ev("a", 3, 10.1), ev("b", 3, 20.2), ev("c", 12, 150)]);
  assert.equal(months[2].totalCents, 3030);
  assert.equal(months[2].count, 2);
  assert.equal(months[11].totalCents, 15000);
  assert.equal(months[0].count, 0);
});

test("sorts events by day (no day last), then by name", () => {
  const months = groupEventsByMonth([ev("x", 5, 1, null, "Zé"), ev("y", 5, 1, 20, "B"), ev("z", 5, 1, 3, "C"), ev("w", 5, 1, 20, "A")]);
  assert.deepEqual(months[4].events.map((e) => e.id), ["z", "w", "y", "x"]);
});

test("ignores events with an invalid month", () => {
  const months = groupEventsByMonth([ev("a", 0, 5), ev("b", 13, 5), ev("c", 1, 5)]);
  assert.equal(months.reduce((s, m) => s + m.count, 0), 1);
});
