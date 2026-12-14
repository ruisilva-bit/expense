import { z } from "zod";
import { moneySchema, shortTextSchema } from "./common";
import { nonNegativeMoneySchema, optionalDateField, optionalId, requiredId, taggedTextField, trimString } from "./fields";

const MAX_GOAL_NAME = 120;
const MAX_DESCRIPTION = 500;

/** Accepts `goalId` or `id`; an empty string counts as missing. */
const emptyToUndefined = (value: unknown) => {
  const trimmed = trimString(value);
  return trimmed === "" ? undefined : trimmed;
};
const goalIdField = z.preprocess(emptyToUndefined, requiredId.optional());

/** `bank_account_id` or the legacy alias `accountId`. */
const accountIdField = z.preprocess(emptyToUndefined, requiredId.optional());

const withGoalId = <T extends { goalId?: string; id?: string }>(value: T, ctx: z.RefinementCtx) => {
  if (!(value.goalId ?? value.id)) {
    ctx.addIssue({ code: "custom", path: ["goalId"], message: "O identificador da poupança é obrigatório." });
  }
};

export const createGoalSchema = z
  .object({
    familyId: requiredId,
    bank_account_id: accountIdField,
    accountId: accountIdField,
    name: shortTextSchema(MAX_GOAL_NAME),
    target_amount: moneySchema,
    // Missing current amount has always defaulted to 0.
    current_amount: nonNegativeMoneySchema.default(0),
    deadline: optionalDateField,
  })
  .superRefine((value, ctx) => {
    if (!(value.bank_account_id ?? value.accountId)) {
      ctx.addIssue({ code: "custom", path: ["bank_account_id"], message: "A conta é obrigatória." });
    }
  })
  .transform(({ accountId, bank_account_id, ...rest }) => ({
    ...rest,
    bankAccountId: (bank_account_id ?? accountId) as string,
    deadline: rest.deadline ?? null,
  }));

/**
 * PATCH covers two flows that must stay separate:
 *  - detail edit (name, target_amount, current_amount, deadline, bank_account_id)
 *  - financial movement (movement_* or legacy contribution_*), idempotent via the
 *    `Idempotency-Key` header (or `operation_id`), which the handler resolves.
 * Mixing them is rejected by the handler (unchanged). Fields are only shape-checked here.
 */
export const updateGoalSchema = z
  .object({
    goalId: goalIdField,
    id: goalIdField,
    name: shortTextSchema(MAX_GOAL_NAME).optional(),
    target_amount: moneySchema.optional(),
    current_amount: nonNegativeMoneySchema.optional(),
    deadline: optionalDateField,
    bank_account_id: accountIdField,
    accountId: accountIdField,
    movement_type: z.enum(["allocate", "release", "spend"], { error: "O tipo de movimento é inválido." }).optional(),
    movement_amount: moneySchema.optional(),
    movement_category_id: optionalId,
    movement_loan_id: optionalId,
    movement_description: taggedTextField(MAX_DESCRIPTION),
    movement_date: optionalDateField,
    movement_assigned_to: optionalId,
    contribution_amount: moneySchema.optional(),
    contribution_category_id: optionalId,
    contribution_loan_id: optionalId,
    contribution_description: taggedTextField(MAX_DESCRIPTION),
    contribution_date: optionalDateField,
    operation_id: z.string().max(100).optional(),
  })
  .superRefine(withGoalId);

export const deleteGoalSchema = z
  .object({ goalId: goalIdField, id: goalIdField })
  .superRefine(withGoalId);

export type CreateGoalInput = z.infer<typeof createGoalSchema>;
export type UpdateGoalInput = z.infer<typeof updateGoalSchema>;
