import assert from "node:assert/strict";
import test from "node:test";
import { runBalanceConcurrencyCheck, type BalanceProbe } from "./balance-concurrency";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

/** apply_account_balance_delta_v1: one atomic `balance = balance + delta`. */
function atomicProbe(start: number) {
  let balanceCents = Math.round(start * 100);
  const probe: BalanceProbe = {
    readBalance: async () => balanceCents / 100,
    applyDelta: async (delta) => {
      await tick();
      balanceCents += Math.round(delta * 100);
    },
  };
  return { probe, balance: () => balanceCents / 100 };
}

/** The pre-T301 code: select balance → (network) → update balance = read + delta. */
function readModifyWriteProbe(start: number) {
  let balanceCents = Math.round(start * 100);
  const probe: BalanceProbe = {
    readBalance: async () => balanceCents / 100,
    applyDelta: async (delta) => {
      const read = balanceCents;
      await tick();
      balanceCents = read + Math.round(delta * 100);
    },
  };
  return { probe, balance: () => balanceCents / 100 };
}

test("atomic deltas: both phases pass and the balance is restored", async () => {
  const { probe, balance } = atomicProbe(123.45);
  const report = await runBalanceConcurrencyCheck(probe, { calls: 20 });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.phases[0].after, 143.45);
  assert.equal(report.phases[0].expected, 143.45);
  assert.equal(report.phases[1].after, 143.45);
  assert.equal(report.restored, true);
  assert.equal(balance(), 123.45);
});

test("read-modify-write loses updates: the check fails (and still restores what was applied)", async () => {
  const { probe } = readModifyWriteProbe(10);
  const report = await runBalanceConcurrencyCheck(probe, { calls: 20 });
  assert.equal(report.ok, false);
  assert.equal(report.phases[0].ok, false);
  assert.ok(report.phases[0].after < report.phases[0].expected);
});

test("failed calls fail the phase and only the applied deltas are undone", async () => {
  let balanceCents = 0;
  let calls = 0;
  const probe: BalanceProbe = {
    readBalance: async () => balanceCents / 100,
    applyDelta: async (delta) => {
      calls += 1;
      if (calls === 3) throw new Error("bank_account_not_found");
      balanceCents += Math.round(delta * 100);
    },
  };
  const report = await runBalanceConcurrencyCheck(probe, { calls: 4 });
  assert.equal(report.ok, false);
  assert.equal(report.phases[0].failedCalls, 1);
  assert.deepEqual(report.errors, ["4 × +1: bank_account_not_found"]);
  assert.equal(report.restored, true);
  assert.equal(balanceCents, 0);
});

test("rejects fewer than 2 calls", async () => {
  await assert.rejects(runBalanceConcurrencyCheck(atomicProbe(0).probe, { calls: 1 }));
});
