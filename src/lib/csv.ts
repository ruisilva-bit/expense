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
