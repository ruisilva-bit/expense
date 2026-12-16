import assert from "node:assert/strict";
import test from "node:test";
import { isPublicPath, safeNextPath } from "./auth-routes";

test("isPublicPath allows auth pages, api and static assets", () => {
  for (const p of ["/login", "/register", "/forgot-password", "/reset-password", "/api/transactions", "/manifest.webmanifest", "/icons/icon-192.png", "/icon.png", "/_next/static/x.js", "/globe.svg"]) {
    assert.equal(isPublicPath(p), true, p);
  }
});

test("isPublicPath protects app pages", () => {
  for (const p of ["/", "/dashboard", "/families", "/accounts/1", "/loginx", "/transactions"]) {
    assert.equal(isPublicPath(p), false, p);
  }
});

test("safeNextPath only accepts relative paths", () => {
  assert.equal(safeNextPath("/dashboard?x=1"), "/dashboard?x=1");
  assert.equal(safeNextPath("//evil.com"), null);
  assert.equal(safeNextPath("https://evil.com"), null);
  assert.equal(safeNextPath("/\\evil.com"), null);
  assert.equal(safeNextPath(""), null);
  assert.equal(safeNextPath(null), null);
});
