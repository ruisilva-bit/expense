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

/** Throws a MonthlyCloseError for a PostgREST error (503 when the SQL 27 tables are missing). */
export function throwDbError(error: DbError, fallback: string): never {
  const message = (error?.message ?? "").toLowerCase();
  const missing =
    error?.code === "42P01" ||
    error?.code === "PGRST205" ||
    error?.code === "42703" ||
    message.includes("monthly_close") ||
    message.includes("owner_member_id") ||
    message.includes("archived_at");
  if (missing) throw new MonthlyCloseError(503, NOT_INSTALLED, error);
  throw new MonthlyCloseError(400, fallback, error);
}
