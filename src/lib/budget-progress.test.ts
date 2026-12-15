import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { budgetProgress, topBudgetUsage } from "./budget-progress";

describe("budgetProgress", () => {
  it("0 %", () => assert.deepEqual(budgetProgress(0, 100), { pct: 0, level: "ok" }));
  it("79,99 % is still ok", () => assert.deepEqual(budgetProgress(79.99, 100), { pct: 79.99, level: "ok" }));
  it("80 % is warn", () => assert.deepEqual(budgetProgress(80, 100), { pct: 80, level: "warn" }));
  it("99,99 % is warn", () => assert.deepEqual(budgetProgress(99.99, 100), { pct: 99.99, level: "warn" }));
  it("100 % is over", () => assert.deepEqual(budgetProgress(100, 100), { pct: 100, level: "over" }));
  it("above 100 % keeps the real percentage", () => assert.deepEqual(budgetProgress(150, 100), { pct: 150, level: "over" }));
  it("no float noise (0,1 + 0,2 of 0,3)", () => assert.equal(budgetProgress(0.1 + 0.2, 0.3).level, "over"));
  it("a budget of 0 (or negative / NaN) is avoided: 0 % ok", () => {
    for (const budget of [0, -5, Number.NaN]) {
      assert.deepEqual(budgetProgress(50, budget), { pct: 0, level: "ok" });
    }
  });
  it("negative or non-finite spend counts as 0", () => {
    assert.deepEqual(budgetProgress(-10, 100), { pct: 0, level: "ok" });
    assert.deepEqual(budgetProgress(Number.NaN, 100), { pct: 0, level: "ok" });
  });
});

describe("topBudgetUsage", () => {
  it("orders by percentage, drops invalid budgets and applies the limit", () => {
    const top = topBudgetUsage(
      [
        { categoryId: "a", spent: 10, budget: 100 },
        { categoryId: "b", spent: 90, budget: 100 },
        { categoryId: "c", spent: 5, budget: 0 },
        { categoryId: "d", spent: 300, budget: 200 },
      ],
      2
    );
    assert.deepEqual(top.map((item) => item.categoryId), ["d", "b"]);
    assert.equal(top[0].level, "over");
  });
});
