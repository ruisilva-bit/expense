export type BudgetLevel = "ok" | "warn" | "over";

export const BUDGET_WARN_PCT = 80;
export const BUDGET_OVER_PCT = 100;

/**
 * Progress of a category's spend against its monthly budget. Compared in whole cents so 79.99 % is
 * "ok", 80 % is "warn" and 100 % is "over" with no float noise. `pct` is NOT capped (150 means 150 %);
 * a budget <= 0 (or non-finite) is not a valid budget: 0 % / "ok" (never divides by zero).
 */
export function budgetProgress(spent: number, budget: number): { pct: number; level: BudgetLevel } {
  if (!Number.isFinite(spent) || !Number.isFinite(budget) || budget <= 0) return { pct: 0, level: "ok" };
  const spentCents = Math.max(0, Math.round(spent * 100));
  const budgetCents = Math.round(budget * 100);
  if (budgetCents <= 0) return { pct: 0, level: "ok" };
  const pct = Math.round((spentCents / budgetCents) * 10_000) / 100;
  const level: BudgetLevel =
    spentCents * 100 >= budgetCents * BUDGET_OVER_PCT ? "over" : spentCents * 100 >= budgetCents * BUDGET_WARN_PCT ? "warn" : "ok";
  return { pct, level };
}

export type BudgetItem = { categoryId: string; spent: number; budget: number };

/** Items with a valid budget, ordered by percentage spent (highest first), at most `limit`. */
export function topBudgetUsage(items: BudgetItem[], limit = 5) {
  return items
    .filter((item) => item.budget > 0)
    .map((item) => ({ ...item, ...budgetProgress(item.spent, item.budget) }))
    .sort((a, b) => b.pct - a.pct || b.spent - a.spent)
    .slice(0, limit);
}
