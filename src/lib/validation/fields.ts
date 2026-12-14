import { z } from "zod";
import { stripReservedTags } from "@/lib/reserved-tags";
import { isoDateSchema, MAX_MONEY, uuidSchema } from "./common";

/** Field helpers shared by the goals / loans / loan-payments schemas. */

export const trimString = (value: unknown) => (typeof value === "string" ? value.trim() : value);

/** Required id: trimmed, then a UUID. */
export const requiredId = z.preprocess(trimString, uuidSchema);

/** Optional id: `null`, `""` or missing mean "none" (handlers used `value?.trim() || null`). */
export const optionalId = z
  .preprocess((value) => {
    const trimmed = trimString(value);
    return trimmed === "" ? null : trimmed;
  }, uuidSchema.nullable())
  .optional();

/** Client may send full timestamps; only the first 10 chars were ever used. */
export const dateField = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().slice(0, 10) : value),
  isoDateSchema
);

/** Optional date where `null` / `""` mean "no date". */
export const optionalDateField = z
  .preprocess((value) => {
    const trimmed = trimString(value);
    return trimmed === "" ? null : trimmed;
  }, dateField.nullable())
  .optional();

/** Amount >= 0 with at most 2 decimals (zero allowed: remaining balance, current savings). */
export const nonNegativeMoneySchema = z
  .number({ error: "Montante inválido." })
  .finite("Montante inválido.")
  .min(0, "O montante não pode ser negativo.")
  .max(MAX_MONEY, "O montante é demasiado elevado.")
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, "O montante pode ter no máximo 2 casas decimais.");

/** Free text: reserved system tags stripped BEFORE the length check (T104). Empty/null become null. */
export const taggedTextField = (max: number) =>
  z
    .string({ error: "Texto inválido." })
    .nullish()
    .transform((value) => (value === undefined ? undefined : stripReservedTags(value) || null))
    .refine((value) => value == null || value.length <= max, `Máximo de ${max} caracteres.`);
