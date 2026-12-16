import assert from "node:assert/strict";
import test from "node:test";
import { recurringOccurrenceId } from "./occurrence-id";

// The same vectors are asserted against recurring_occurrence_id_v1 in supabase/tests/43_materialize_recurring_test.sql.
test("recurringOccurrenceId: SHA-256 based uuid v5-shaped, identical to SQL 22", () => {
  assert.equal(
    recurringOccurrenceId("c4040000-0000-0000-0000-000000000001", "2026-01-31", "b0000000-0000-0000-0000-00000000000a"),
    "c88e10a1-f5b9-5068-889c-12c78b902642"
  );
  assert.equal(
    recurringOccurrenceId("c4040000-0000-0000-0000-000000000002", "2024-02-29", "b0000000-0000-0000-0000-00000000000b"),
    "ab1e9db0-1c1a-5ca8-b37b-8c9f0a0b7351"
  );
  assert.equal(
    recurringOccurrenceId("0f9d3a2e-7b1c-4e5f-9a8b-123456789abc", "2026-12-14", "b0000000-0000-0000-0000-0000000000ff"),
    "fbba3cc1-f982-5f82-b10d-d945e859a042"
  );
});
