/**
 * T601: pure CSV serialisation for the Excel PT dialect (`;` separator, CRLF, optional UTF-8 BOM).
 * No I/O and no "server-only", so it is shared by the export route and (T605) the import.
 */

export const CSV_BOM = "﻿";
const CRLF = "\r\n";

export type CsvOptions = { delimiter?: string; bom?: boolean };

/** Quotes a cell when it contains the delimiter, a quote or a line break (quotes are doubled). */
export function escapeCsvCell(value: string, delimiter = ";"): string {
  if (value.includes(delimiter) || /["\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Rows → CSV text (CRLF after every row, BOM first when `bom` is true). Cells are written as given:
 * formula protection is a property of TEXT columns only (see `csvText`), so signed amounts such as
 * "-12,50" are not touched here.
 */
export function toCsv(rows: string[][], opts: CsvOptions = {}): string {
  const delimiter = opts.delimiter ?? ";";
  const body = rows.map((row) => row.map((cell) => escapeCsvCell(cell, delimiter)).join(delimiter) + CRLF).join("");
  return (opts.bom ? CSV_BOM : "") + body;
}

/**
 * Formula-injection protection for a TEXT cell (description, category, account, members): a value that
 * starts with `=`, `+`, `-` or `@` (or a tab / carriage return, which Excel also treats as a trigger)
 * gets a leading single quote. Never use it for numeric columns.
 */
export function csvText(value: string | null | undefined): string {
  const text = value ?? "";
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** Number with a decimal comma and exactly two decimals ("1234,50"); no thousands separator. */
export function csvAmount(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const text = (Math.round(Math.abs(safe) * 100) / 100).toFixed(2).replace(".", ",");
  return safe < 0 && text !== "0,00" ? `-${text}` : text;
}

// ---------------------------------------------------------------------------
// T605: parser (no dependency).

export type ParsedCsv = { headers: string[]; rows: string[][]; delimiter: ";" | "," };

/** `;` or `,`: whichever appears more often (outside quotes) in the first line; `;` on a tie. */
export function detectCsvDelimiter(text: string): ";" | "," {
  let semicolons = 0;
  let commas = 0;
  let inQuotes = false;
  for (const char of text) {
    if (char === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (char === "\n" || char === "\r")) break;
    else if (!inQuotes && char === ";") semicolons += 1;
    else if (!inQuotes && char === ",") commas += 1;
  }
  return commas > semicolons ? "," : ";";
}

/**
 * CSV text → header + rows. Handles the UTF-8 BOM, CRLF / LF / CR line ends, quoted fields (with `""`
 * escapes, delimiters and line breaks inside), and the `;` / `,` delimiter (detected on the first line).
 * Blank lines are skipped; rows keep their own length (the caller maps columns by index).
 */
export function parseCsv(text: string): ParsedCsv {
  const source = text.startsWith(CSV_BOM) ? text.slice(CSV_BOM.length) : text;
  const delimiter = detectCsvDelimiter(source);
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  const endField = () => {
    record.push(field);
    field = "";
    fieldStarted = false;
  };
  const endRecord = () => {
    endField();
    if (!(record.length === 1 && record[0] === "")) records.push(record);
    record = [];
  };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (char === delimiter) {
      endField();
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      endRecord();
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (field !== "" || fieldStarted || record.length) endRecord();

  const [headers = [], ...rows] = records;
  return { headers: headers.map((header) => header.trim()), rows, delimiter };
}
