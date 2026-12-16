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
    const a = await toErrorResponse({ message: "a" }).json();
    const b = await toErrorResponse({ message: "b" }).json();
    assert.notEqual(a.requestId, b.requestId);
  });

  it("maps known Postgres codes when no status is given", () => {
    assert.equal(toErrorResponse({ code: "23505", message: "x" }).status, 409);
    assert.equal(toErrorResponse({ code: "23503", message: "x" }).status, 409);
    assert.equal(toErrorResponse({ code: "P0002", message: "x" }).status, 404);
  });

  it("known Postgres code wins over caller status and message", async () => {
    const res = toErrorResponse({ code: "23505", message: "x" }, { status: 400, publicMessage: "Falhou." });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "Já existe um registo igual.");
  });

  it("unknown code keeps the caller status", () => {
    assert.equal(toErrorResponse({ code: "XX000", message: "x" }, { status: 400 }).status, 400);
  });

  it("null error returns only the message, without logging or requestId", async () => {
    const res = toErrorResponse(null, { status: 404, publicMessage: "Não encontrado." });
    const body = await res.json();
    assert.equal(res.status, 404);
    assert.deepEqual(body, { error: "Não encontrado." });
    assert.equal((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls.length, 0);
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

  it("returns only the message for a null error, without logging", () => {
    const m = mock.method(console, "error", () => {});
    assert.equal(toPublicError(null, "Poupança não encontrada."), "Poupança não encontrada.");
    assert.equal(m.mock.calls.length, 0);
  });

  it("maps known Postgres codes to a PT-PT message", () => {
    mock.method(console, "error", () => {});
    assert.match(toPublicError({ code: "23505" }, "Falhou."), /^Já existe um registo igual\. \(ref: /);
  });
});
