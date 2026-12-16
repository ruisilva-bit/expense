import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http/errors";

/** Expected failure: `message` is safe to show. `cause` (unexpected DB error) must be logged. */
export class MonthlyCloseError extends Error {
  readonly status: number;
  readonly cause: unknown;
  /** Stable machine-readable key for the agent (e.g. `plan_has_deficit`). */
  readonly code: string | null;

  constructor(status: number, message: string, cause?: unknown, code: string | null = null) {
    super(message);
    this.name = "MonthlyCloseError";
    this.status = status;
    this.cause = cause;
    this.code = code;
  }
}

/** Route helper: expected errors answer `{error, code?}`; unexpected ones are logged by toErrorResponse. */
export function closeErrorResponse(error: unknown): NextResponse {
  if (error instanceof MonthlyCloseError) {
    if (error.cause != null) return toErrorResponse(error.cause, { status: error.status, publicMessage: error.message });
    return NextResponse.json(error.code ? { error: error.message, code: error.code } : { error: error.message }, {
      status: error.status,
    });
  }
  return toErrorResponse(error, { status: 500 });
}

type DbError = { code?: string | null; message?: string } | null;

const NOT_INSTALLED = "O fecho mensal ainda não está instalado. Nenhum valor foi alterado.";

/** "Object does not exist" codes: Postgres undefined column / table, PostgREST schema cache misses. */
const MISSING_CODES = new Set(["42703", "42P01", "PGRST202", "PGRST204", "PGRST205"]);
/** What SQL 27-30 add. Only a missing object of ours means "not installed"; any other is a bug. */
const OUR_OBJECTS = ["monthly_close", "owner_member_id", "archived_at", "reference_month", "is_annual", "annual_since"];

/** not_installed: a SQL 27-30 object is missing (503). unexpected: anything else (500, logged). */
export function classifyDbError(error: DbError): "not_installed" | "unexpected" {
  const message = (error?.message ?? "").toLowerCase();
  const code = error?.code ?? "";
  if (MISSING_CODES.has(code) && OUR_OBJECTS.some((name) => message.includes(name))) return "not_installed";
  return "unexpected";
}

/** Throws a MonthlyCloseError for a PostgREST error: 503 when SQL 27-30 is missing, else 500 with the cause. */
export function throwDbError(error: DbError, fallback: string): never {
  if (classifyDbError(error) === "not_installed") throw new MonthlyCloseError(503, NOT_INSTALLED, error);
  throw new MonthlyCloseError(500, fallback, error ?? new Error(fallback));
}
