import { z } from "zod";
import { isoDateSchema, uuidSchema } from "./common";
import { requiredId } from "./fields";

export const MAX_EXPORT_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00.000Z`) / DAY_MS);

/** `GET /api/transactions/export?familyId=…&from=…&to=…[&account_id=…]` */
export const exportTransactionsQuerySchema = z
  .object({
    familyId: requiredId,
    from: isoDateSchema,
    to: isoDateSchema,
    account_id: z
      .preprocess((value) => (value === "" ? undefined : value), uuidSchema.optional()),
  })
  .superRefine((value, ctx) => {
    if (value.from > value.to) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "A data final tem de ser igual ou posterior à data inicial." });
      return;
    }
    if (dayNumber(value.to) - dayNumber(value.from) + 1 > MAX_EXPORT_DAYS) {
      ctx.addIssue({ code: "custom", path: ["to"], message: `O período não pode ultrapassar ${MAX_EXPORT_DAYS} dias.` });
    }
  });

export type ExportTransactionsQuery = z.infer<typeof exportTransactionsQuerySchema>;
