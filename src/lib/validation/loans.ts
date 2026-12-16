import { z } from "zod";
import { moneySchema, shortTextSchema } from "./common";
import { nonNegativeMoneySchema, requiredId, trimString } from "./fields";

const MAX_LOAN_NAME = 120;

const emptyToUndefined = (value: unknown) => {
  const trimmed = trimString(value);
  return trimmed === "" ? undefined : trimmed;
};

/** `bank_account_id` or the legacy alias `account_id`. */
const accountIdField = z.preprocess(emptyToUndefined, requiredId.optional());

const remainingNotAboveTotal = (
  value: { total_amount?: number; remaining_amount?: number },
  ctx: z.RefinementCtx
) => {
  if (
    value.total_amount !== undefined &&
    value.remaining_amount !== undefined &&
    value.remaining_amount > value.total_amount
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["remaining_amount"],
      message: "O valor em falta não pode ser superior ao total.",
    });
  }
};

export const createLoanSchema = z
  .object({
    familyId: requiredId,
    name: shortTextSchema(MAX_LOAN_NAME),
    total_amount: moneySchema,
    monthly_payment: nonNegativeMoneySchema.optional(),
    remaining_amount: nonNegativeMoneySchema.optional(),
    bank_account_id: accountIdField,
    account_id: accountIdField,
  })
  .superRefine((value, ctx) => {
    if (!(value.bank_account_id ?? value.account_id)) {
      ctx.addIssue({ code: "custom", path: ["bank_account_id"], message: "A conta é obrigatória." });
    }
    remainingNotAboveTotal(value, ctx);
  })
  .transform(({ bank_account_id, account_id, ...rest }) => ({
    ...rest,
    accountId: (bank_account_id ?? account_id) as string,
  }));

export const updateLoanSchema = z
  .object({
    loanId: requiredId,
    name: shortTextSchema(MAX_LOAN_NAME).optional(),
    total_amount: moneySchema.optional(),
    remaining_amount: nonNegativeMoneySchema.optional(),
    monthly_payment: nonNegativeMoneySchema.optional(),
    bank_account_id: accountIdField,
    account_id: accountIdField,
  })
  .superRefine((value, ctx) => {
    remainingNotAboveTotal(value, ctx);
    if (
      value.name === undefined &&
      value.total_amount === undefined &&
      value.remaining_amount === undefined &&
      value.monthly_payment === undefined &&
      !(value.bank_account_id ?? value.account_id)
    ) {
      ctx.addIssue({ code: "custom", message: "Indique pelo menos um campo a alterar." });
    }
  })
  .transform(({ bank_account_id, account_id, ...rest }) => ({
    ...rest,
    accountId: bank_account_id ?? account_id,
  }));

export const deleteLoanSchema = z.object({ loanId: requiredId });

export type CreateLoanInput = z.infer<typeof createLoanSchema>;
export type UpdateLoanInput = z.infer<typeof updateLoanSchema>;
