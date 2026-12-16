import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  isoDateSchema,
  moneySchema,
  nullableUuid,
  optionalText,
  shortTextSchema,
  signedMoneySchema,
  uuidSchema,
} from "./common";
import { parseJsonBody, parseQuery } from "./parse";

const ok = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

test("moneySchema accepts valid amounts", () => {
  for (const v of [0.01, 1, 12.5, 19.99, 1_000_000_000]) assert.ok(ok(moneySchema, v), String(v));
});

test("moneySchema rejects invalid amounts", () => {
  for (const v of [0, -1, NaN, Infinity, -Infinity, 1.005, 0.001, 1_000_000_000.01, "12", null, undefined]) {
    assert.ok(!ok(moneySchema, v), String(v));
  }
});

test("signedMoneySchema allows zero and negatives but not NaN/3 decimals", () => {
  for (const v of [0, -5.5, 5.5]) assert.ok(ok(signedMoneySchema, v), String(v));
  for (const v of [NaN, Infinity, 1.234, -1.234]) assert.ok(!ok(signedMoneySchema, v), String(v));
});

test("isoDateSchema validates calendar dates", () => {
  for (const v of ["2025-01-31", "2024-02-29", "2025-12-01"]) assert.ok(ok(isoDateSchema, v), v);
  for (const v of ["2025-02-30", "2025-13-01", "2023-02-29", "2025-1-01", "2025-01-01T00:00", "", 20250101]) {
    assert.ok(!ok(isoDateSchema, v), String(v));
  }
});

test("uuidSchema and nullableUuid", () => {
  assert.ok(ok(uuidSchema, "123e4567-e89b-42d3-a456-426614174000"));
  assert.ok(!ok(uuidSchema, "not-a-uuid"));
  assert.ok(!ok(uuidSchema, ""));
  assert.ok(ok(nullableUuid, null));
  assert.ok(!ok(nullableUuid, "x"));
});

test("shortTextSchema trims and enforces max length", () => {
  const schema = shortTextSchema(5);
  assert.equal(schema.parse("  abc "), "abc");
  assert.ok(!ok(schema, "abcdef"));
  assert.ok(!ok(schema, "   "));
});

test("optionalText normalizes empty to null and limits length", () => {
  const schema = optionalText(3);
  assert.equal(schema.parse(undefined), null);
  assert.equal(schema.parse(null), null);
  assert.equal(schema.parse("  "), null);
  assert.equal(schema.parse(" ab "), "ab");
  assert.ok(!ok(schema, "abcd"));
});

test("parseJsonBody returns 400 with fields for invalid data", async () => {
  const schema = z.object({ amount: moneySchema });
  const req = new Request("http://x/api", { method: "POST", body: JSON.stringify({ amount: 0 }) });
  const result = await parseJsonBody(req, schema);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.response.status, 400);
  const body = await result.response.json();
  assert.equal(typeof body.error, "string");
  assert.equal(body.fields[0].path, "amount");
  assert.equal(typeof body.fields[0].message, "string");
});

test("parseJsonBody returns 400 for malformed JSON and data for valid", async () => {
  const schema = z.object({ amount: moneySchema });
  const bad = await parseJsonBody(new Request("http://x/api", { method: "POST", body: "{nope" }), schema);
  assert.ok(!bad.ok);
  if (!bad.ok) assert.equal(bad.response.status, 400);
  const good = await parseJsonBody(new Request("http://x/api", { method: "POST", body: '{"amount":1.5}' }), schema);
  assert.ok(good.ok);
  if (good.ok) assert.equal(good.data.amount, 1.5);
});

test("parseQuery parses search params", () => {
  const schema = z.object({ date: isoDateSchema });
  assert.ok(parseQuery(new URL("http://x/a?date=2025-02-30"), schema).ok === false);
  const good = parseQuery(new URL("http://x/a?date=2025-02-28"), schema);
  assert.ok(good.ok);
});
