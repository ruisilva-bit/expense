/**
 * T605: from parsed CSV rows (src/lib/csv.ts parseCsv) to import candidates, with the user's column
 * mapping and formats. Pure (no I/O): used by the import dialog and the tests. The server validates
 * every row again (src/lib/validation/import.ts).
 */
import { stripReservedTags } from "./reserved-tags";
import { isValidIsoDate } from "./validation/common";

export const MAX_IMPORT_ROWS = 500;
export const IMPORT_PREVIEW_ROWS = 20;

export type ImportDateFormat = "dmy" | "iso";
export type ImportDecimal = "comma" | "dot";

export type ImportMapping = {
  date: number;
  description: number;
  amount: number;
  /** Optional columns: null = not mapped. */
  type: number | null;
  category: number | null;
};

export type ImportCategory = { id: string; name: string; type: string };

export type ImportCandidate = {
  /** Record number in the file (the header is record 1). */
  row: number;
  date: string | null;
  description: string | null;
  /** Absolute amount. */
  amount: number | null;
  type: "income" | "expense" | null;
  category_id: string | null;
  errors: string[];
  warnings: string[];
};

/** `DD/MM/YYYY` (also `-` or `.`, 1-digit day/month) or ISO `YYYY-MM-DD` (time part ignored) → ISO. */
export function parseImportDate(value: string, format: ImportDateFormat): string | null {
  const text = value.trim();
  let iso: string | null = null;
  if (format === "dmy") {
    const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
    if (match) iso = `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(text);
    if (match) iso = `${match[1]}-${match[2]}-${match[3]}`;
  }
  return iso && isValidIsoDate(iso) ? iso : null;
}

/**
 * Signed amount. Decimal comma: `.` and spaces are thousands separators ("1.234,56"); decimal dot: `,`
 * and spaces are ("1,234.56"). Accepts a leading sign, a currency symbol and the `'` the export adds
 * against formula injection. Null when it is not a number.
 */
export function parseImportAmount(value: string, decimal: ImportDecimal): number | null {
  let text = value.trim().replace(/^'/, "").replace(/[€\s ]/g, "").replace(/EUR/i, "");
  if (decimal === "comma") text = text.replace(/\./g, "").replace(",", ".");
  else text = text.replace(/,/g, "");
  if (!/^[-+]?\d+(\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

const INCOME_WORDS = new Set(["receita", "income", "entrada", "credito", "credit", "c"]);
const EXPENSE_WORDS = new Set(["despesa", "expense", "saida", "debito", "debit", "d"]);
const TRANSFER_WORDS = new Set(["transferencia", "transfer"]);

/** Type column → income / expense; "transfer" for transfers (not importable); undefined = unknown. */
export function parseImportType(value: string): "income" | "expense" | "transfer" | null | undefined {
  const word = fold(value);
  if (!word) return null;
  if (INCOME_WORDS.has(word)) return "income";
  if (EXPENSE_WORDS.has(word)) return "expense";
  if (TRANSFER_WORDS.has(word)) return "transfer";
  return undefined;
}

/** Description: undoes the export's anti-formula `'`, strips reserved tags; empty → null. */
export function cleanImportDescription(value: string): string | null {
  const text = value.replace(/^'(?=[=+\-@\t\r])/, "");
  return stripReservedTags(text) || null;
}

/** Best-effort mapping from the header names (PT and EN); -1 / null when nothing matches. */
export function guessImportMapping(headers: string[]): ImportMapping {
  const folded = headers.map(fold);
  const find = (...words: string[]) => folded.findIndex((header) => words.some((word) => header.includes(word)));
  const optional = (index: number) => (index >= 0 ? index : null);
  return {
    date: find("data", "date"),
    description: find("descri", "memo", "nome"),
    amount: find("montante", "valor", "amount", "quantia"),
    type: optional(find("tipo", "type")),
    category: optional(find("categoria", "category")),
  };
}

/** "dmy" when the first non-empty date cell looks like DD/MM/YYYY, else "iso". */
export function guessImportDateFormat(rows: string[][], dateColumn: number): ImportDateFormat {
  const sample = rows.map((row) => (row[dateColumn] ?? "").trim()).find(Boolean) ?? "";
  return /^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(sample) ? "dmy" : "iso";
}

/** "dot" when the first non-empty amount cell has a dot decimal part and no comma, else "comma". */
export function guessImportDecimal(rows: string[][], amountColumn: number): ImportDecimal {
  const sample = rows.map((row) => (row[amountColumn] ?? "").trim()).find(Boolean) ?? "";
  return /\.\d{1,2}$/.test(sample) && !sample.includes(",") ? "dot" : "comma";
}

/**
 * Rows → candidates. The type comes from the type column when mapped and filled, else from the sign
 * (negative → expense, positive → income); the amount is always absolute. A category is matched by
 * name (case and accents ignored) among the categories of the same type; no match → no category
 * (warning; categories are never created).
 */
export function buildImportCandidates(
  rows: string[][],
  mapping: ImportMapping,
  opts: { dateFormat: ImportDateFormat; decimal: ImportDecimal; categories: ImportCategory[] }
): ImportCandidate[] {
  const categoriesByKey = new Map<string, string>();
  for (const category of opts.categories) {
    const key = `${fold(category.type)}|${fold(category.name)}`;
    if (!categoriesByKey.has(key)) categoriesByKey.set(key, category.id);
  }
  const cell = (row: string[], index: number | null) => (index === null || index < 0 ? "" : (row[index] ?? ""));

  return rows.map((cells, index) => {
    const errors: string[] = [];
    const warnings: string[] = [];

    const rawDate = cell(cells, mapping.date);
    const date = parseImportDate(rawDate, opts.dateFormat);
    if (!date) errors.push(rawDate.trim() ? `Data inválida: «${rawDate.trim()}».` : "Data em falta.");

    const rawAmount = cell(cells, mapping.amount);
    const signed = parseImportAmount(rawAmount, opts.decimal);
    if (signed === null) errors.push(rawAmount.trim() ? `Montante inválido: «${rawAmount.trim()}».` : "Montante em falta.");
    else if (signed === 0) errors.push("O montante tem de ser diferente de zero.");

    let type: "income" | "expense" | null = null;
    const rawType = cell(cells, mapping.type);
    const parsedType = mapping.type === null ? null : parseImportType(rawType);
    if (parsedType === "transfer") errors.push("As transferências não podem ser importadas.");
    else if (parsedType === undefined) errors.push(`Tipo desconhecido: «${rawType.trim()}».`);
    else if (parsedType) type = parsedType;
    else if (signed !== null && signed !== 0) type = signed < 0 ? "expense" : "income";

    const description = cleanImportDescription(cell(cells, mapping.description));
    if (description && description.length > 500) errors.push("A descrição tem mais de 500 caracteres.");

    let categoryId: string | null = null;
    const rawCategory = cleanImportDescription(cell(cells, mapping.category));
    if (rawCategory && type) {
      categoryId = categoriesByKey.get(`${type}|${fold(rawCategory)}`) ?? null;
      if (!categoryId) warnings.push(`Categoria «${rawCategory}» não encontrada: fica sem categoria.`);
    }

    return {
      row: index + 2,
      date,
      description,
      amount: signed === null ? null : Math.abs(signed),
      type,
      category_id: categoryId,
      errors,
      warnings,
    };
  });
}
