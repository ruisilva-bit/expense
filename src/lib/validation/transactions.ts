import { z } from "zod";
import { stripReservedTags } from "@/lib/reserved-tags";
import { PAID_FROM_SAVINGS_ONLY_EXPENSES } from "@/lib/paid-from-savings";
import { isoDateSchema, moneySchema, uuidSchema } from "./common";

const MAX_DESCRIPTION = 500;
const MAX_MEMBER_IDS = 50;

const trimString = (value: unknown) => (typeof value === "string" ? value.trim() : value);

/** Required id: trimmed, then a UUID. */
const requiredId = z.preprocess(trimString, uuidSchema);

/**
 * Optional id. The client sends `null`, `""` (e.g. no category available yet) or omits the field;
 * `""` is treated as `null` exactly as the handlers did before (`value?.trim() || null`).
 */
const optionalId = z
  .preprocess((value) => {
    const trimmed = trimString(value);
    return trimmed === "" ? null : trimmed;
  }, uuidSchema.nullable())
  .optional();

/** Client may send full timestamps; only the first 10 chars were ever used. */
const dateField = z.preprocess((value) => (typeof value === "string" ? value.trim().slice(0, 10) : value), isoDateSchema);

/**
 * Free text: reserved system tags are stripped BEFORE the length check (T104).
 * `undefined` stays `undefined` (field not sent); empty / null become `null`.
 */
const descriptionField = z
  .string({ error: "Texto inválido." })
  .nullish()
  .transform((value) => (value === undefined ? undefined : stripReservedTags(value) || null))
  .refine((value) => value == null || value.length <= MAX_DESCRIPTION, `Máximo de ${MAX_DESCRIPTION} caracteres.`);

const memberIdsField = z
  .array(requiredId, { error: "Lista de membros inválida." })
  .max(MAX_MEMBER_IDS, "Demasiados membros.")
  .transform((ids) => Array.from(new Set(ids)))
  .optional();

/** SQL 31: optional; only normal expenses can be `true` (checked here for the type, in the server for goal movements). */
const paidFromSavingsField = z.boolean({ error: "Indique verdadeiro ou falso em paid_from_savings." }).optional();

/** Types the server has always accepted; legacy `transfer_in/out` normalise to `transfer`. */
const typeField = z
  .enum(["income", "expense", "transfer", "transfer_in", "transfer_out"], { error: "Tipo de transação inválido." })
  .transform((value) => (value === "income" || value === "expense" ? value : ("transfer" as const)));

export const createTransactionSchema = z
  .object({
    familyId: requiredId,
    bank_account_id: requiredId,
    to_bank_account_id: optionalId,
    assigned_to: optionalId,
    member_ids: memberIdsField,
    amount: moneySchema,
    // Missing type has always defaulted to "expense".
    type: typeField.default("expense"),
    category_id: optionalId,
    loan_id: optionalId,
    description: descriptionField,
    date: dateField.optional(),
    paid_from_savings: paidFromSavingsField,
  })
  .superRefine((value, ctx) => {
    if (value.paid_from_savings === true && value.type !== "expense") {
      ctx.addIssue({ code: "custom", path: ["paid_from_savings"], message: PAID_FROM_SAVINGS_ONLY_EXPENSES });
    }
    if (value.type !== "transfer") return;
    if (!value.to_bank_account_id) {
      ctx.addIssue({
        code: "custom",
        path: ["to_bank_account_id"],
        message: "A conta de destino é obrigatória nas transferências.",
      });
    } else if (value.to_bank_account_id === value.bank_account_id) {
      ctx.addIssue({
        code: "custom",
        path: ["to_bank_account_id"],
        message: "As contas de origem e destino têm de ser diferentes.",
      });
    }
  });

const UPDATABLE_FIELDS = [
  "bank_account_id",
  "to_bank_account_id",
  "assigned_to",
  "member_ids",
  "amount",
  "type",
  "category_id",
  "loan_id",
  "description",
  "date",
  "paid_from_savings",
] as const;

export const updateTransactionSchema = z
  .object({
    transactionId: requiredId,
    bank_account_id: requiredId.optional(),
    to_bank_account_id: optionalId,
    assigned_to: optionalId,
    member_ids: memberIdsField,
    amount: moneySchema.optional(),
    type: typeField.optional(),
    category_id: optionalId,
    loan_id: optionalId,
    description: descriptionField,
    date: dateField.optional(),
    paid_from_savings: paidFromSavingsField,
  })
  .superRefine((value, ctx) => {
    if (value.paid_from_savings === true && value.type !== undefined && value.type !== "expense") {
      ctx.addIssue({ code: "custom", path: ["paid_from_savings"], message: PAID_FROM_SAVINGS_ONLY_EXPENSES });
    }
    if (!UPDATABLE_FIELDS.some((key) => value[key] !== undefined)) {
      ctx.addIssue({ code: "custom", message: "Indique pelo menos um campo a alterar." });
    }
    if (
      value.to_bank_account_id &&
      value.bank_account_id &&
      value.to_bank_account_id === value.bank_account_id
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["to_bank_account_id"],
        message: "As contas de origem e destino têm de ser diferentes.",
      });
    }
  });

/** The client sends `{ transactionId }` as a JSON body on DELETE (not a query string). */
export const deleteTransactionSchema = z.object({ transactionId: requiredId });

export type CreateTransactionInput = z.infer<typeof createTransactionSchema>;
export type UpdateTransactionInput = z.infer<typeof updateTransactionSchema>;
