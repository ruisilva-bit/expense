import { z } from "zod";
import { moneySchema } from "./common";
import { dateField, optionalId, requiredId, taggedTextField } from "./fields";

const MAX_DESCRIPTION = 500;

/**
 * Payment as the API has always received it. `amount <= remaining` is checked in SQL (record_loan_payment_v1, T305).
 * `bank_account_id` / `category_id` may be null, "" or missing (no transaction / no category).
 */
export const createLoanPaymentSchema = z.object({
  loanId: requiredId,
  amount: moneySchema,
  paidAt: dateField.optional(),
  bank_account_id: optionalId,
  category_id: optionalId,
  description: taggedTextField(MAX_DESCRIPTION),
});

export const deleteLoanPaymentSchema = z.object({ paymentId: requiredId });

export type CreateLoanPaymentInput = z.infer<typeof createLoanPaymentSchema>;
