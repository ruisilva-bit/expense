import assert from "node:assert/strict";
import test from "node:test";
import {
  RULE_ORIGIN,
  RuleChangeError,
  applyRuleChange,
  applyRuleDelete,
  describeHistory,
  fixedForMonth,
  historyOf,
  monthLabel,
  type RuleVersion,
} from "./rule-versions";

const A = "acc-a";
const B = "acc-b";
/** Intl writes a no-break space before "€". */
const plain = (labels: string[]) => labels.map((l) => l.replace(/\u00a0/g, " "));
const v = (accountId: string, effectiveFrom: string, amountCents: number): RuleVersion => ({ accountId, effectiveFrom, amountCents });

/** Applies the result of a change to the versions (what the server does with upserts/deletes). */
function commit(versions: RuleVersion[], change: { upserts: RuleVersion[]; deletes: RuleVersion[] }) {
  const key = (x: RuleVersion) => `${x.accountId}@${x.effectiveFrom}`;
  const map = new Map(versions.map((x) => [key(x), x]));
  for (const d of change.deletes) map.delete(key(d));
  for (const u of change.upserts) map.set(key(u), u);
  return [...map.values()];
}

test("fixedForMonth: the version with the greatest effective_from <= month; none = null", () => {
  const versions = [v(A, RULE_ORIGIN, 65000), v(A, "2026-12-01", 80000), v(A, "2027-01-01", 70000), v(B, "2026-06-01", 20000)];
  assert.equal(fixedForMonth(versions, A, "2020-03-01"), 65000);
  assert.equal(fixedForMonth(versions, A, "2026-11-01"), 65000);
  assert.equal(fixedForMonth(versions, A, "2026-12-01"), 80000);
  assert.equal(fixedForMonth(versions, A, "2027-01-01"), 70000);
  assert.equal(fixedForMonth(versions, A, "2030-05-01"), 70000);
  assert.equal(fixedForMonth(versions, B, "2026-05-01"), null, "before the first version: no rule");
  assert.equal(fixedForMonth(versions, B, "2026-06-01"), 20000);
  assert.equal(fixedForMonth(versions, "other", "2026-06-01"), null);
  // Any day of the month resolves like day 1.
  assert.equal(fixedForMonth(versions, A, "2026-12-31"), 80000);
});

test("the user's example: 800 only in December 2026, then 700 from January 2027, 650 kept before", () => {
  let versions = [v(A, RULE_ORIGIN, 65000), v(B, RULE_ORIGIN, 30000)];

  const dec = applyRuleChange(versions, { accountId: A, amountCents: 80000, fromMonth: "2026-12-01", onlyThisMonth: true });
  assert.deepEqual(dec.upserts, [v(A, "2026-12-01", 80000), v(A, "2027-01-01", 65000)]);
  assert.deepEqual(dec.deletes, []);
  versions = commit(versions, dec);
  assert.equal(fixedForMonth(versions, A, "2026-11-01"), 65000, "past months keep 650");
  assert.equal(fixedForMonth(versions, A, "2026-12-01"), 80000);
  assert.equal(fixedForMonth(versions, A, "2027-01-01"), 65000, "only this month: back to 650 after");

  const jan = applyRuleChange(versions, { accountId: A, amountCents: 70000, fromMonth: "2027-01-01", onlyThisMonth: false });
  assert.deepEqual(jan.upserts, [v(A, "2027-01-01", 70000)]);
  versions = commit(versions, jan);
  assert.equal(fixedForMonth(versions, A, "2026-10-01"), 65000);
  assert.equal(fixedForMonth(versions, A, "2026-12-01"), 80000);
  assert.equal(fixedForMonth(versions, A, "2027-01-01"), 70000);
  assert.equal(fixedForMonth(versions, A, "2028-06-01"), 70000);
  assert.equal(fixedForMonth(versions, B, "2027-01-01"), 30000, "other accounts untouched");

  assert.deepEqual(
    plain(describeHistory(versions, A).map((h) => h.label)),
    ["650,00 € até nov 2026", "800,00 € em dez 2026", "700,00 € a partir de jan 2027"],
  );
});

test("applyRuleChange: a partir de keeps later explicit versions; only this month keeps an existing next version", () => {
  const versions = [v(A, RULE_ORIGIN, 65000), v(A, "2027-03-01", 70000)];
  const from = applyRuleChange(versions, { accountId: A, amountCents: 80000, fromMonth: "2027-01-01", onlyThisMonth: false });
  assert.deepEqual(from.next.map((x) => [x.effectiveFrom, x.amountCents]), [
    [RULE_ORIGIN, 65000],
    ["2027-01-01", 80000],
    ["2027-03-01", 70000],
  ]);

  const once = applyRuleChange(versions, { accountId: A, amountCents: 80000, fromMonth: "2027-02-01", onlyThisMonth: true });
  assert.deepEqual(once.upserts, [v(A, "2027-02-01", 80000)], "March already has its own version");
});

test("applyRuleChange: editing an existing version and dropping versions made redundant", () => {
  const versions = [v(A, RULE_ORIGIN, 65000), v(A, "2026-12-01", 80000), v(A, "2027-01-01", 65000)];
  // December back to 650: both later versions become redundant (same amount as before them).
  const back = applyRuleChange(versions, { accountId: A, amountCents: 65000, fromMonth: "2026-12-01", onlyThisMonth: true });
  assert.deepEqual(back.upserts, []);
  assert.deepEqual(back.deletes, [v(A, "2026-12-01", 80000), v(A, "2027-01-01", 65000)]);
  assert.deepEqual(back.next, [v(A, RULE_ORIGIN, 65000)]);

  // Same amount as already in force: nothing to do.
  const same = applyRuleChange([v(A, RULE_ORIGIN, 65000)], { accountId: A, amountCents: 65000, fromMonth: "2027-05-01", onlyThisMonth: false });
  assert.deepEqual(same, { upserts: [], deletes: [], next: [v(A, RULE_ORIGIN, 65000)] });

  // Editing the first version changes every month up to the next one.
  const first = applyRuleChange(versions, { accountId: A, amountCents: 60000, fromMonth: RULE_ORIGIN, onlyThisMonth: false });
  assert.deepEqual(first.upserts, [v(A, RULE_ORIGIN, 60000)]);
  assert.deepEqual(first.deletes, []);
});

test("applyRuleChange: an account without a rule", () => {
  const change = applyRuleChange([], { accountId: A, amountCents: 50000, fromMonth: "2026-12-01", onlyThisMonth: false });
  assert.deepEqual(change.upserts, [v(A, "2026-12-01", 50000)]);
  assert.throws(
    () => applyRuleChange([], { accountId: A, amountCents: 50000, fromMonth: "2026-12-01", onlyThisMonth: true }),
    RuleChangeError,
    "only this month needs a value in force to go back to",
  );
  // A zero amount is a real rule (0 €), kept as a version.
  const zero = applyRuleChange([], { accountId: A, amountCents: 0, fromMonth: "2026-12-01", onlyThisMonth: false });
  assert.deepEqual(zero.upserts, [v(A, "2026-12-01", 0)]);
});

test("applyRuleChange rejects an invalid month or amount", () => {
  assert.throws(() => applyRuleChange([], { accountId: A, amountCents: 1, fromMonth: "2026-12-15", onlyThisMonth: false }), RuleChangeError);
  assert.throws(() => applyRuleChange([], { accountId: A, amountCents: -1, fromMonth: "2026-12-01", onlyThisMonth: false }), RuleChangeError);
  assert.throws(() => applyRuleChange([], { accountId: A, amountCents: 1.5, fromMonth: "2026-12-01", onlyThisMonth: false }), RuleChangeError);
});

test("applyRuleDelete: removes one version; never the last one", () => {
  const versions = [v(A, RULE_ORIGIN, 65000), v(A, "2026-12-01", 80000), v(B, RULE_ORIGIN, 1)];
  const del = applyRuleDelete(versions, A, "2026-12-01");
  assert.deepEqual(del.deletes, [v(A, "2026-12-01", 80000)]);
  assert.deepEqual(del.next, [v(A, RULE_ORIGIN, 65000)]);
  assert.throws(() => applyRuleDelete(versions, B, RULE_ORIGIN), RuleChangeError);
  assert.throws(() => applyRuleDelete(versions, A, "2025-01-01"), RuleChangeError);
});

test("historyOf / describeHistory: sorted ranges in PT-PT", () => {
  assert.deepEqual(historyOf([v(A, "2027-01-01", 3), v(B, RULE_ORIGIN, 9), v(A, RULE_ORIGIN, 1)], A).map((x) => x.effectiveFrom), [
    RULE_ORIGIN,
    "2027-01-01",
  ]);
  assert.deepEqual(plain(describeHistory([v(A, RULE_ORIGIN, 65000)], A).map((h) => h.label)), ["650,00 € em todos os meses"]);
  const h = describeHistory([v(A, "2026-03-01", 10000), v(A, "2026-06-01", 20000)], A);
  assert.deepEqual(plain(h.map((x) => x.label)), ["100,00 € de mar 2026 a mai 2026", "200,00 € a partir de jun 2026"]);
  assert.deepEqual(h.map((x) => x.until), ["2026-05-01", null]);
  assert.deepEqual(describeHistory([], A), []);
  assert.equal(monthLabel("2027-01-01"), "jan 2027");
});
