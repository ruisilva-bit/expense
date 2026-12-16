import { z } from "zod";
import { moneySchema } from "./common";
import { optionalDateField, optionalId, requiredId, taggedTextField, trimString } from "./fields";

const MAX_DESCRIPTION = 500;

const UNIT = "(day|days|week|weeks|month|months|year|years)";
const MODERN_RE = new RegExp(`^every:\\d{1,4}:${UNIT}$`);
const TEXT_RE = new RegExp(`^every\\s+\\d{1,4}\\s+${UNIT}$`);
const LEGACY_FREQUENCIES = new Set(["daily", "weekly", "monthly", "quarterly", "yearly"]);

/** Same formats `normalizeFrequency` (src/lib/recurrence.ts) understands; anything else used to fall back silently to monthly. */
export const isKnownFrequency = (value: string): boolean => {
  const raw = value.trim().toLowerCase();
  return MODERN_RE.test(raw) || TEXT_RE.test(raw) || LEGACY_FREQUENCIES.has(raw);
};

/** Missing / null / "" keep meaning "default" (normalizeFrequency -> every:1:month); other values must be known. */
const frequencyField = z
  .string({ error: "Frequência inválida." })
  .nullish()
  .refine((value) => value == null || value.trim() === "" || isKnownFrequency(value), "Frequência inválida.")
  .transform((value) => (value == null || value.trim() === "" ? undefined : value.trim()));

/** `null` / `""` mean "not provided" for dates the handler defaults or skips. */
const dateOrNothing = optionalDateField.transform((value) => value ?? undefined);

/** Optional member list; items must be UUIDs (empty strings were always dropped). */
const memberIdsField = z
  .array(z.preprocess(trimString, z.union([z.literal(""), requiredId])), { error: "Lista de membros inválida." })
  .max(100, "Demasiados membros.")
  .transform((ids) => ids.filter((id) => id !== ""))
  .optional();

const withEndDate = (
  value: { next_execution_date?: string; end_date?: string },
  ctx: z.RefinementCtx
) => {
  if (value.end_date && value.next_execution_date && value.end_date < value.next_execution_date) {
    ctx.addIssue({
      code: "custom",
      path: ["end_date"],
      message: "A data de fim não pode ser anterior à data de início.",
    });
  }
};

const recurringFields = {
  bank_account_id: optionalId,
  assigned_to: optionalId,
  member_ids: memberIdsField,
  category_id: optionalId,
  frequency: frequencyField,
  next_execution_date: dateOrNothing,
  // Not stored yet (no column); validated so that a future end date can never precede the start.
  end_date: dateOrNothing,
  description: taggedTextField(MAX_DESCRIPTION),
};

const recalculateSchema = z.object({
  action: z.literal("recalculate"),
  familyId: requiredId,
});

const createSchema = z
  .object({
    ...recurringFields,
    action: z.literal("create"),
    familyId: requiredId,
    bank_account_id: requiredId, // required on create (overrides the optional variant)
    amount: moneySchema,
  })
  .superRefine(withEndDate);

/**
 * POST has two shapes: `{ action: "recalculate", familyId }` and the creation payload
 * (no action). Unknown/other `action` values were always treated as creation.
 */
export const postRecurringSchema = z.preprocess(
  (raw) => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const action = String((raw as Record<string, unknown>).action ?? "").trim().toLowerCase();
    return { ...(raw as Record<string, unknown>), action: action === "recalculate" ? "recalculate" : "create" };
  },
  z.discriminatedUnion("action", [recalculateSchema, createSchema])
);

export const updateRecurringSchema = z
  .object({
    ...recurringFields,
    recurringId: requiredId,
    amount: moneySchema.optional(),
  })
  .superRefine(withEndDate);

export const deleteRecurringSchema = z.object({ recurringId: requiredId });

export type PostRecurringInput = z.infer<typeof postRecurringSchema>;
export type UpdateRecurringInput = z.infer<typeof updateRecurringSchema>;
