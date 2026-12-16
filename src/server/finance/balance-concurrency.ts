/**
 * T306: pure logic of scripts/check-balance-concurrency.ts (no "server-only", no Supabase client),
 * so the arithmetic and the restore are unit tested with an in-memory fake.
 *
 * Phases (each fires all its deltas at once with Promise.all):
 *   1. `calls` × +1            → balance must be S0 + calls;
 *   2. `calls` × (+1, −1, …)   → balance must not change (mixed signs, sum 0 for an even count).
 * Then every successfully applied delta is undone with ONE atomic delta and the final balance must
 * be S0 again. Amounts are compared in integer cents (no float noise).
 */

export type BalanceProbe = {
  readBalance: () => Promise<number>;
  /** Must apply `balance = balance + delta` atomically (apply_account_balance_delta_v1). */
  applyDelta: (delta: number) => Promise<void>;
};

export type ConcurrencyPhase = {
  label: string;
  calls: number;
  failedCalls: number;
  before: number;
  after: number;
  expected: number;
  ok: boolean;
};

export type ConcurrencyReport = {
  ok: boolean;
  initialBalance: number;
  finalBalance: number | null;
  restored: boolean;
  phases: ConcurrencyPhase[];
  errors: string[];
};

const cents = (value: number) => Math.round(value * 100);
const fromCents = (value: number) => value / 100;
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runBalanceConcurrencyCheck(
  probe: BalanceProbe,
  opts: { calls?: number } = {},
): Promise<ConcurrencyReport> {
  const calls = opts.calls ?? 20;
  if (!Number.isInteger(calls) || calls < 2) throw new Error("calls must be an integer >= 2");

  const errors: string[] = [];
  const phases: ConcurrencyPhase[] = [];
  const initialBalance = await probe.readBalance();
  let appliedCents = 0; // net of the deltas that succeeded, undone at the end

  const runPhase = async (label: string, deltas: number[]) => {
    const before = await probe.readBalance();
    const results = await Promise.allSettled(deltas.map((delta) => probe.applyDelta(delta)));
    let okCents = 0;
    let failedCalls = 0;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") okCents += cents(deltas[index]);
      else {
        failedCalls += 1;
        errors.push(`${label}: ${describe(result.reason)}`);
      }
    });
    appliedCents += okCents;
    const after = await probe.readBalance();
    const expected = fromCents(cents(before) + cents(deltas.reduce((sum, delta) => sum + delta, 0)));
    const phase = {
      label,
      calls: deltas.length,
      failedCalls,
      before,
      after,
      expected,
      ok: failedCalls === 0 && cents(after) === cents(expected),
    };
    phases.push(phase);
    return phase;
  };

  let restored = false;
  let finalBalance: number | null = null;
  try {
    await runPhase(`${calls} × +1`, Array.from({ length: calls }, () => 1));
    await runPhase(`${calls} × ±1`, Array.from({ length: calls }, (_, index) => (index % 2 === 0 ? 1 : -1)));
  } finally {
    // Undo exactly what was applied, with one atomic delta (also when a phase threw).
    try {
      if (appliedCents !== 0) await probe.applyDelta(fromCents(-appliedCents));
      finalBalance = await probe.readBalance();
      restored = cents(finalBalance) === cents(initialBalance);
    } catch (error) {
      errors.push(`restore: ${describe(error)}`);
    }
  }

  return {
    ok: restored && phases.length === 2 && phases.every((phase) => phase.ok),
    initialBalance,
    finalBalance,
    restored,
    phases,
    errors,
  };
}
