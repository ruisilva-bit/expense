import { z } from "zod";
import { shortTextSchema, uuidSchema } from "./common";

const MAX_CATEGORY_NAME = 60;

const trimString = (value: unknown) => (typeof value === "string" ? value.trim() : value);

const requiredId = z.preprocess(trimString, uuidSchema);

const typeField = z.enum(["income", "expense", "transfer"], { error: "Tipo de categoria inválido." });

/**
 * Colour is `#RRGGBB` (what `<input type="color">` sends). `""`/`null` clear the colour (null);
 * the value is lower-cased like `normalizeColor` always did. `undefined` = field not sent.
 */
const colorField = z
  .preprocess(
    (value) => {
      const trimmed = trimString(value);
      return trimmed === "" ? null : trimmed;
    },
    z
      .string({ error: "Cor inválida." })
      .regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida (use #RRGGBB).")
      .transform((value) => value.toLowerCase())
      .nullable()
  )
  .optional();

const affectsLoanField = z.boolean({ error: "Valor inválido." });

export const createCategorySchema = z.object({
  familyId: requiredId,
  name: shortTextSchema(MAX_CATEGORY_NAME),
  // Missing type has always defaulted to "expense", missing affects_loan to false.
  type: typeField.default("expense"),
  affects_loan: affectsLoanField.default(false),
  color: colorField,
});

export const updateCategorySchema = z
  .object({
    categoryId: requiredId,
    name: shortTextSchema(MAX_CATEGORY_NAME).optional(),
    type: typeField.optional(),
    affects_loan: affectsLoanField.optional(),
    color: colorField,
  })
  .superRefine((value, ctx) => {
    if (
      value.name === undefined &&
      value.type === undefined &&
      value.affects_loan === undefined &&
      value.color === undefined
    ) {
      ctx.addIssue({ code: "custom", message: "Indique pelo menos um campo a alterar." });
    }
  });

export const deleteCategorySchema = z.object({ categoryId: requiredId });

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
