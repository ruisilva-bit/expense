import { z } from "zod";
import { shortTextSchema, uuidSchema } from "./common";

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

/** The app no longer manages account balances: `balance` is refused on create and update (400). */
export const BALANCE_NOT_MANAGED_MESSAGE = "O saldo das contas não é gerido pela app.";

/** True when a request body carries a `balance` field (whatever its value). */
export const hasBalanceField = (raw: unknown): boolean =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) && Object.prototype.hasOwnProperty.call(raw, "balance");

const noBalance = (value: unknown, ctx: z.RefinementCtx) => {
  if (hasBalanceField(value)) ctx.addIssue({ code: "custom", path: ["balance"], message: BALANCE_NOT_MANAGED_MESSAGE });
};

export const createAccountSchema = z.preprocess(
  (value, ctx) => {
    noBalance(value, ctx);
    return value;
  },
  z.object({
    familyId: requiredId,
    name: shortTextSchema(MAX_ACCOUNT_NAME),
  })
);

export const updateAccountSchema = z.preprocess(
  (value, ctx) => {
    noBalance(value, ctx);
    return value;
  },
  z
  .object({
    accountId: requiredId,
    name: shortTextSchema(MAX_ACCOUNT_NAME).optional(),
    visible_user_ids: userIdsField.optional(),
    owner_user_ids: userIdsField.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.name === undefined &&
      value.visible_user_ids === undefined &&
      value.owner_user_ids === undefined
    ) {
      ctx.addIssue({ code: "custom", message: "Indique pelo menos um campo a alterar." });
    }
  })
);

export const deleteAccountSchema = z.object({ accountId: requiredId });

export type CreateAccountInput = z.infer<typeof createAccountSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;
