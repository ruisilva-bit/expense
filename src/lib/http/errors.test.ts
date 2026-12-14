import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { GENERIC_ERROR_MESSAGE, toErrorResponse, toPublicError } from "./errors";

describe("toErrorResponse", () => {
  beforeEach(() => {
    mock.method(console, "error", () => {});
  });
  afterEach(() => mock.restoreAll());

  it("returns a generic body with requestId and never the original message", async () => {
    const res = toErrorResponse({ message: 'relation "secret" does not exist' });
    const body = await res.json();
    assert.equal(res.status, 500);
    assert.equal(body.error, GENERIC_ERROR_MESSAGE);
    assert.equal(typeof body.requestId, "string");
    assert.ok(!JSON.stringify(body).includes("secret"));
  });

  it("uses the given status and public message and logs the detail", async () => {
    const err = { message: "boom detail" };
    const res = toErrorResponse(err, { status: 400, publicMessage: "Falhou.", context: { a: 1 } });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "Falhou.");
    const logged = (console.error as unknown as { mock: { calls: { arguments: unknown[] }[] } }).mock.calls[0].arguments[0] as {
      error: unknown;
      context: unknown;
    };
    assert.equal(logged.error, err);
    assert.deepEqual(logged.context, { a: 1 });
  });

  it("generates a unique requestId per call", async () => {
    const a = await toErrorResponse(null).json();
    const b = await toErrorResponse(null).json();
    assert.notEqual(a.requestId, b.requestId);
  });

  it("maps known Postgres codes when no status is given", () => {
    assert.equal(toErrorResponse({ code: "23505", message: "x" }).status, 409);
    assert.equal(toErrorResponse({ code: "23503", message: "x" }).status, 409);
    assert.equal(toErrorResponse({ code: "P0002", message: "x" }).status, 404);
  });

  it("explicit status wins over code mapping", () => {
    assert.equal(toErrorResponse({ code: "23505", message: "x" }, { status: 400 }).status, 400);
  });
});

describe("toPublicError", () => {
  afterEach(() => mock.restoreAll());
  it("hides the original message", () => {
    mock.method(console, "error", () => {});
    const out = toPublicError({ message: "duplicate key value" }, "Falhou.");
    assert.match(out, /^Falhou\. \(ref: /);
    assert.ok(!out.includes("duplicate"));
  });
});
