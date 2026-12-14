import { z } from "zod";
import { shortTextSchema, signedMoneySchema, uuidSchema } from "./common";

const MAX_ACCOUNT_NAME = 120;
const MAX_USER_IDS = 50;

const trimString = (value: unknown) => (typeof value === "string" ? value.trim() : value);

/** Required id: trimmed, then a UUID. */
const requiredId = z.preprocess(trimString, uuidSchema);

/** Array of user UUIDs, trimmed and without duplicates. May be empty: the handler owns that message/fallback. */
const userIdsField = z
  .array(requiredId, { error: "Lista de utilizadores inválida." })
  .max(MAX_USER_IDS, "Demasiados utilizadores.")
  .transform((ids) => Array.from(new Set(ids)));

/** `balance` may be negative or zero (overdraft, adjustments). */
export const createAccountSchema = z.object({
  familyId: requiredId,
  name: shortTextSchema(MAX_ACCOUNT_NAME),
  // Missing balance has always defaulted to 0.
  balance: signedMoneySchema.default(0),
});

export const updateAccountSchema = z
  .object({
    accountId: requiredId,
    name: shortTextSchema(MAX_ACCOUNT_NAME).optional(),
    balance: signedMoneySchema.optional(),
    visible_user_ids: userIdsField.optional(),
    owner_user_ids: userIdsField.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.name === undefined &&
      value.balance === undefined &&
      value.visible_user_ids === undefined &&
      value.owner_user_ids === undefined
    ) {
      ctx.addIssue({ code: "custom", message: "Indique pelo menos um campo a alterar." });
    }
  });

export const deleteAccountSchema = z.object({ accountId: requiredId });

export type CreateAccountInput = z.infer<typeof createAccountSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;
