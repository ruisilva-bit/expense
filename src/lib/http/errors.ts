import { NextResponse } from "next/server";

export const GENERIC_ERROR_MESSAGE = "Ocorreu um erro. Tente novamente.";

type ErrorOptions = {
  /** HTTP status. When omitted, it is derived from known Postgres codes, else 500. */
  status?: number;
  /** Hand-written message that is safe to show to the client. */
  publicMessage?: string;
  /** Extra data that is only logged on the server. */
  context?: Record<string, unknown>;
};

const getCode = (error: unknown): string | null => {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
};

const mapKnownCode = (code: string | null): { status: number; message: string } | null => {
  switch (code) {
    case "23505":
      return { status: 409, message: "Registo duplicado." };
    case "23503":
      return { status: 409, message: "Referência inválida." };
    case "P0002":
      return { status: 404, message: "Registo não encontrado." };
    default:
      return null;
  }
};

/**
 * Logs the real error (with a requestId) on the server and returns a generic
 * `{ error, requestId }` JSON response. Never includes the original error text.
 */
export function toErrorResponse(error: unknown, opts: ErrorOptions = {}): NextResponse {
  const requestId = crypto.randomUUID();
  console.error({ requestId, context: opts.context, error });

  const mapped = mapKnownCode(getCode(error));
  const status = opts.status ?? mapped?.status ?? 500;
  const publicMessage = opts.publicMessage ?? mapped?.message ?? GENERIC_ERROR_MESSAGE;

  return NextResponse.json({ error: publicMessage, requestId }, { status });
}

/**
 * For helpers that return an error string to the caller: logs the real error and
 * returns a safe public string (with requestId) to be forwarded to the client.
 */
export function toPublicError(
  error: unknown,
  publicMessage: string = GENERIC_ERROR_MESSAGE,
  context?: Record<string, unknown>,
): string {
  const requestId = crypto.randomUUID();
  console.error({ requestId, context, error });
  return `${publicMessage} (ref: ${requestId})`;
}
