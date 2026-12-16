import assert from "node:assert/strict";
import test from "node:test";
import { validatePassword } from "./password-rules";

test("validatePassword rejects short passwords", () => {
  assert.match(validatePassword("1234567", "1234567") ?? "", /pelo menos 8/);
  assert.match(validatePassword("", "") ?? "", /pelo menos 8/);
});

test("validatePassword rejects mismatched confirmation", () => {
  assert.equal(validatePassword("12345678", "12345679"), "As palavras-passe não coincidem.");
});

test("validatePassword accepts valid matching passwords", () => {
  assert.equal(validatePassword("12345678", "12345678"), null);
});
