import assert from "node:assert/strict";
import test from "node:test";
import { authErrorMessage } from "./auth-errors";

test("authErrorMessage translates known Supabase messages and falls back otherwise", () => {
  assert.equal(authErrorMessage("Invalid login credentials", "x"), "Email ou palavra-passe incorretos.");
  assert.equal(authErrorMessage("User already registered", "x"), "Já existe uma conta com este email.");
  assert.equal(authErrorMessage("Something unexpected", "fallback"), "fallback");
  assert.equal(authErrorMessage(null, "fallback"), "fallback");
});
