import { z } from "zod";
import { MAX_IMPORT_ROWS } from "@/lib/csv-import";
import { stripReservedTags } from "@/lib/reserved-tags";
import { isoDateSchema, moneySchema } from "./common";
import { optionalId, requiredId } from "./fields";

export { MAX_IMPORT_ROWS };

const MAX_DESCRIPTION = 500;

/** One row of POST /api/transactions/import. Validated row by row: an invalid row never aborts the others. */
export const importRowSchema = z.object({
  row: z.number({ error: "Número de linha inválido." }).int().min(1).max(1_000_000),
  date: isoDateSchema,
  description: z
    .string({ error: "Texto inválido." })
    .nullish()
    .transform((value) => stripReservedTags(value) || null)
    .refine((value) => value == null || value.length <= MAX_DESCRIPTION, `Máximo de ${MAX_DESCRIPTION} caracteres.`),
  amount: moneySchema,
  type: z.enum(["income", "expense"], { error: "Tipo inválido (receita ou despesa)." }),
  category_id: optionalId,
  /** Unticked in the preview (e.g. a duplicate): counted as skipped, nothing created. */
  skip: z.boolean().optional().default(false),
});

export type ImportRow = z.infer<typeof importRowSchema>;

/** Envelope: target account, at most MAX_IMPORT_ROWS rows (more → 400); rows are checked one by one. */
export const importRequestSchema = z.object({
  familyId: requiredId,
  bank_account_id: requiredId,
  /** true = preview: validate + detect duplicates, create nothing. */
  dryRun: z.boolean().optional().default(false),
  rows: z
    .array(z.unknown(), { error: "Lista de linhas inválida." })
    .min(1, "O ficheiro não tem linhas para importar.")
    .max(MAX_IMPORT_ROWS, `Máximo de ${MAX_IMPORT_ROWS} linhas por importação.`),
});

export type ImportRequest = z.infer<typeof importRequestSchema>;

export type ImportRowCheck = { ok: true; row: ImportRow } | { ok: false; row: number; reason: string };

/** Validates one row; the reason is the first hand-written message (safe to show). */
export function checkImportRow(raw: unknown, index: number): ImportRowCheck {
  const parsed = importRowSchema.safeParse(raw);
  if (parsed.success) return { ok: true, row: parsed.data };
  const rowNumber =
    raw && typeof raw === "object" && Number.isInteger((raw as { row?: unknown }).row)
      ? Number((raw as { row: number }).row)
      : index + 2;
  const issue = parsed.error.issues[0];
  const field = issue?.path.map(String).join(".");
  return { ok: false, row: rowNumber, reason: field ? `${field}: ${issue.message}` : (issue?.message ?? "Linha inválida.") };
}
