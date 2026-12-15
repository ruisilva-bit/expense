import { z } from "zod";
import { moneySchema } from "./common";
import { requiredId } from "./fields";

const isValidMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

/** `GET /api/budgets?familyId=…[&month=YYYY-MM]` (month defaults to the current month in Europe/Lisbon). */
export const budgetsQuerySchema = z.object({
  familyId: requiredId,
  month: z
    .preprocess(
      (value) => (value === "" ? undefined : value),
      z.string({ error: "Mês inválido." }).refine(isValidMonth, "Mês inválido (use AAAA-MM).").optional()
    ),
});

/** `PUT /api/budgets`: upsert by category. */
export const upsertBudgetSchema = z.object({
  familyId: requiredId,
  category_id: requiredId,
  monthly_amount: moneySchema,
});

/** `DELETE /api/budgets`: by category. */
export const deleteBudgetSchema = z.object({
  familyId: requiredId,
  category_id: requiredId,
});

export type UpsertBudgetInput = z.infer<typeof upsertBudgetSchema>;
