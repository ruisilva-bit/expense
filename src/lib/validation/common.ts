import { z } from "zod";

export const MAX_MONEY = 1_000_000_000;

/** UUID in the canonical 8-4-4-4-12 hex form (same shape Postgres `uuid` accepts). */
export const uuidSchema = z.guid({ error: "Identificador inválido." });

export const nullableUuid = uuidSchema.nullable();

const hasAtMostTwoDecimals = (value: number): boolean => {
  const scaled = value * 100;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
};

const finiteNumber = z.number({ error: "Montante inválido." }).finite("Montante inválido.");

/** Positive amount, max 2 decimals, up to MAX_MONEY. Numbers only (the client sends numbers). */
export const moneySchema = finiteNumber
  .gt(0, "O montante tem de ser superior a zero.")
  .max(MAX_MONEY, "O montante é demasiado elevado.")
  .refine(hasAtMostTwoDecimals, "O montante pode ter no máximo 2 casas decimais.");

/** Amount that may be negative or zero (balance adjustments). */
export const signedMoneySchema = finiteNumber
  .min(-MAX_MONEY, "O montante é demasiado baixo.")
  .max(MAX_MONEY, "O montante é demasiado elevado.")
  .refine(hasAtMostTwoDecimals, "O montante pode ter no máximo 2 casas decimais.");

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isValidIsoDate = (value: string): boolean => {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

/** `YYYY-MM-DD` that is also a real calendar date. */
export const isoDateSchema = z
  .string({ error: "Data inválida." })
  .refine(isValidIsoDate, "Data inválida (use AAAA-MM-DD).");

/** Trimmed, non-empty text with a maximum length (description 500, names 120, notes 1000). */
export const shortTextSchema = (max: number) =>
  z
    .string({ error: "Texto inválido." })
    .trim()
    .min(1, "Campo obrigatório.")
    .max(max, `Máximo de ${max} caracteres.`);

/** Trimmed text with a maximum length; empty string becomes null, missing/null stay null. */
export const optionalText = (max: number) =>
  z
    .string({ error: "Texto inválido." })
    .trim()
    .max(max, `Máximo de ${max} caracteres.`)
    .nullish()
    .transform((value) => (value ? value : null));
