import { z } from "zod";
import { dateField, requiredId, taggedTextField } from "./fields";
import { moneySchema } from "./common";

export const cardHistorySchema = z.object({ familyId: requiredId, goalId: requiredId });
export const cardRepaymentSchema = cardHistorySchema.extend({
  amount: moneySchema.refine((v) => v <= 1_000_000, "O montante é demasiado elevado."),
  date: dateField,
  description: taggedTextField(500),
  reversesId: requiredId.optional(),
});
