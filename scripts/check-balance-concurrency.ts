/**
 * T306 — manual check that concurrent balance deltas are not lost (apply_account_balance_delta_v1, SQL 16).
 *
 * ONLY against Supabase STAGING (or a dedicated test account). It changes the balance of ACCOUNT_ID
 * while it runs (20 × +1, then 20 × ±1) and restores it at the end with one atomic delta.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=https://<staging>.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=<staging service role key> \
 *   ACCOUNT_ID=<uuid of a TEST bank account> \
 *   CONFIRM_TARGET=https://<staging>.supabase.co \
 *   npx tsx scripts/check-balance-concurrency.ts
 *
 * CONFIRM_TARGET must repeat NEXT_PUBLIC_SUPABASE_URL exactly (guard against running it by mistake
 * on the production URL that may be in the environment). CALLS (default 20) changes the fan-out.
 * Exit code 0 = balance correct and restored; 1 = lost/failed updates or not restored; 2 = bad setup.
 * The local PostgreSQL equivalent (no Supabase) is supabase/tests/balance-concurrency.sh.
 */
import { createClient } from "@supabase/supabase-js";
import { runBalanceConcurrencyCheck, type BalanceProbe } from "../src/server/finance/balance-concurrency";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message: string): never {
  console.error(`check-balance-concurrency: ${message}`);
  process.exit(2);
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const accountId = process.env.ACCOUNT_ID?.trim();
  const confirmTarget = process.env.CONFIRM_TARGET?.trim();
  const calls = Number(process.env.CALLS ?? 20);

  if (!url || !serviceKey) fail("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  if (!accountId || !UUID_RE.test(accountId)) fail("ACCOUNT_ID must be the uuid of a dedicated TEST bank account.");
  if (!confirmTarget || confirmTarget !== url) {
    fail(`CONFIRM_TARGET must be exactly NEXT_PUBLIC_SUPABASE_URL (${url}). Only run this against staging.`);
  }
  if (!Number.isInteger(calls) || calls < 2 || calls > 200) fail("CALLS must be an integer between 2 and 200.");

  const supabase = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const probe: BalanceProbe = {
    readBalance: async () => {
      const { data, error } = await supabase.from("bank_accounts").select("balance").eq("id", accountId).maybeSingle();
      if (error) throw new Error(`read balance: ${error.message}`);
      if (!data) throw new Error("bank account not found");
      const value = Number((data as { balance: unknown }).balance);
      if (!Number.isFinite(value)) throw new Error("balance is not a number");
      return value;
    },
    applyDelta: async (delta) => {
      const { error } = await supabase.rpc("apply_account_balance_delta_v1", { p_account_id: accountId, p_delta: delta });
      if (error) throw new Error(`${error.code ?? "rpc"}: ${error.message}`);
    },
  };

  console.log(`Target: ${url}  account: ${accountId}  calls per phase: ${calls}`);
  const report = await runBalanceConcurrencyCheck(probe, { calls });
  for (const phase of report.phases) {
    console.log(
      `${phase.ok ? "OK  " : "FAIL"} ${phase.label}: ${phase.before} → ${phase.after} (expected ${phase.expected})` +
        (phase.failedCalls ? `, ${phase.failedCalls} failed calls` : ""),
    );
  }
  for (const error of report.errors) console.log(`     error: ${error}`);
  console.log(
    `${report.restored ? "OK  " : "FAIL"} restore: ${report.initialBalance} → ${report.finalBalance ?? "unknown"}`,
  );
  console.log(report.ok ? "RESULT: OK" : "RESULT: FAILED");
  process.exit(report.ok ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(`check-balance-concurrency: ${error instanceof Error ? error.message : String(error)}`);
  console.error("The balance may not have been restored: check the account and fix it with one delta if needed.");
  process.exit(1);
});
