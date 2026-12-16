/**
 * Reads of `public.goals` used by the monthly close and the dashboard, as pure specs.
 *
 * `goals` has NO `family_id` column: a goal belongs to a family through its bank account
 * (`bank_account_id`, legacy fallback `account_id`). Filtering goals by `family_id` makes PostgREST
 * answer 42703 (the close then looked "not installed" and the dashboard failed). Every column used here
 * is checked against GOAL_COLUMNS by goal-queries.test.ts.
 */

export const GOAL_COLUMNS = [
  "id",
  "bank_account_id",
  "account_id",
  "name",
  "target_amount",
  "current_amount",
  "deadline",
  "is_annual",
  "annual_since",
  "created_at",
] as const;
export type GoalColumn = (typeof GOAL_COLUMNS)[number];

export type GoalQuerySpec = {
  select: readonly GoalColumn[];
  eq?: readonly (readonly [GoalColumn, string])[];
  in?: { column: GoalColumn; values: readonly string[] };
};

/** Close input: goals of the shared account. */
export const closeGoalsQuery = (sharedAccountId: string): GoalQuerySpec => ({
  select: ["id", "name", "current_amount", "target_amount", "deadline", "is_annual", "annual_since"],
  eq: [["bank_account_id", sharedAccountId]],
});

/** Rules screen: goals of the shared account. */
export const rulesGoalsQuery = (sharedAccountId: string): GoalQuerySpec => ({
  select: ["id", "name", "deadline", "is_annual"],
  eq: [["bank_account_id", sharedAccountId]],
});

/** Validation of goal ids: the caller checks coalesce(bank_account_id, account_id) is a family account. */
export const goalsByIdQuery = (goalIds: readonly string[]): GoalQuerySpec => ({
  select: ["id", "bank_account_id", "account_id"],
  in: { column: "id", values: goalIds },
});

/** Dashboard savings: goals of the active accessible accounts. */
export const dashboardGoalsQuery = (accountIds: readonly string[]): GoalQuerySpec => ({
  select: ["id", "name", "current_amount", "bank_account_id", "account_id"],
  in: { column: "bank_account_id", values: accountIds },
});

/** Every column a spec reads or filters on. */
export const goalQueryColumns = (spec: GoalQuerySpec): string[] => [
  ...spec.select,
  ...(spec.eq ?? []).map(([column]) => column),
  ...(spec.in ? [spec.in.column] : []),
];

type GoalResult = { data: unknown; error: { code?: string | null; message?: string } | null };
type Filterable = {
  eq: (column: string, value: string) => Filterable;
  in: (column: string, values: readonly string[]) => Filterable;
};

/** Applies a spec to `db.from("goals")`. */
export function applyGoalQuery(goals: { select: (columns: string) => unknown }, spec: GoalQuerySpec): PromiseLike<GoalResult> {
  let query = goals.select(spec.select.join(",")) as Filterable;
  for (const [column, value] of spec.eq ?? []) query = query.eq(column, value);
  if (spec.in) query = query.in(spec.in.column, spec.in.values);
  return query as unknown as PromiseLike<GoalResult>;
}

