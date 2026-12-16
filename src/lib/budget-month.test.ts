import assert from "node:assert/strict";
import test from "node:test";
import { monthRange } from "./budget-month";

test("monthRange: 30/31-day months, February (leap and not), a full date", () => {
  assert.deepEqual(monthRange("2026-04"), { month: "2026-04", from: "2026-04-01", to: "2026-04-30" });
  assert.equal(monthRange("2026-12").to, "2026-12-31");
  assert.equal(monthRange("2026-02").to, "2026-02-28");
  assert.equal(monthRange("2028-02").to, "2028-02-29");
  assert.deepEqual(monthRange("2026-12-15"), { month: "2026-12", from: "2026-12-01", to: "2026-12-31" });
});
