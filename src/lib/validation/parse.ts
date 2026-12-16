import type { z } from "zod";

export type ParseResult<T> = { ok: true; data: T } | { ok: false; response: Response };

export const VALIDATION_ERROR_MESSAGE = "Dados inválidos.";
export const INVALID_JSON_MESSAGE = "Corpo do pedido inválido.";

type FieldIssue = { path: string; message: string };

const toFields = (error: z.ZodError): FieldIssue[] =>
  error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));

const badRequest = (error: string, fields: FieldIssue[] = []): Response =>
  Response.json({ error, fields }, { status: 400 });

/** Pure variant (no Request/Response) for reuse and testing. */
export function parseWithSchema<T extends z.ZodType>(schema: T, input: unknown): ParseResult<z.infer<T>> {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  return { ok: false, response: badRequest(VALIDATION_ERROR_MESSAGE, toFields(result.error)) };
}

export async function parseJsonBody<T extends z.ZodType>(req: Request, schema: T): Promise<ParseResult<z.infer<T>>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, response: badRequest(INVALID_JSON_MESSAGE) };
  }
  return parseWithSchema(schema, raw);
}

/** Parses the query string as a flat object (repeated keys: last value wins). */
export function parseQuery<T extends z.ZodType>(url: URL, schema: T): ParseResult<z.infer<T>> {
  return parseWithSchema(schema, Object.fromEntries(url.searchParams.entries()));
}
