import assert from "node:assert/strict";
import test from "node:test";
import { stripReservedTags } from "./reserved-tags";

const UUID = "123e4567-e89b-12d3-a456-426614174000";

test("keeps normal descriptions", () => {
  assert.equal(stripReservedTags("Supermercado"), "Supermercado");
  assert.equal(stripReservedTags("[2024] Seguro"), "[2024] Seguro");
});

test("handles empty input", () => {
  assert.equal(stripReservedTags(null), "");
  assert.equal(stripReservedTags(undefined), "");
  assert.equal(stripReservedTags("   "), "");
});

test("removes injected tags", () => {
  assert.equal(stripReservedTags(`x [goal:${UUID}]`), "x");
  assert.equal(stripReservedTags("a [goal-move:allocate] b"), "a b");
  assert.equal(stripReservedTags(`[transfer:${UUID}:source] renda`), "renda");
  assert.equal(stripReservedTags(`[recurring:${UUID}:2024-01-01]`), "");
  assert.equal(stripReservedTags(`[loan:${UUID}] pagamento`), "pagamento");
  assert.equal(stripReservedTags(`nota [members:${UUID},${UUID}]`), "nota");
});

test("is case-insensitive", () => {
  assert.equal(stripReservedTags(`x [GOAL:${UUID}]`), "x");
  assert.equal(stripReservedTags("x [Goal-Move:RELEASE]"), "x");
});

test("removes multiple tags", () => {
  assert.equal(
    stripReservedTags(`a [goal:${UUID}] b [goal-move:spend] [loan:${UUID}] c`),
    "a b c"
  );
});

test("leaves unclosed tags (not parseable as tags)", () => {
  assert.equal(stripReservedTags("x [goal:123"), "x [goal:123");
});
