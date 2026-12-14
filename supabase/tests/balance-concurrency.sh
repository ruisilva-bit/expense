#!/usr/bin/env bash
# T306, local version: N parallel psql sessions call apply_account_balance_delta_v1 (SQL 16) at the
# same instant on a LOCAL, DISPOSABLE PostgreSQL and the final balance must be exact. Also runs the
# old read-modify-write pattern as a control, to show that it loses updates.
#
# Called by run.sh (PGURL + HF_TEST_DB = its temporary database). Never against Supabase: the
# staging version is scripts/check-balance-concurrency.ts.
set -euo pipefail

if [[ -z "${PGURL:-}" ]]; then
  echo "balance-concurrency.sh: PGURL is not set (local, disposable PostgreSQL only)." >&2; exit 2
fi
case "$PGURL" in
  *supabase.co*|*supabase.com*) echo "balance-concurrency.sh: refusing a Supabase URL." >&2; exit 2 ;;
esac
if [[ ! "${HF_TEST_DB:-}" =~ ^homefund_test_[0-9_]+$ ]]; then
  echo "balance-concurrency.sh: HF_TEST_DB must be a temporary homefund_test_* database (run it through run.sh)." >&2; exit 2
fi

CALLS="${CALLS:-20}"
DB="$HF_TEST_DB"
q() { psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" -c "$1"; }

ACCOUNT="$(q "
  with f as (insert into public.families (name) values ('Concorrência T306') returning id)
  insert into public.bank_accounts (family_id, name, balance)
  select id, 'Conta de teste T306', 100 from f returning id")"
balance() { q "select balance from public.bank_accounts where id = '$ACCOUNT'"; }

# Fires $CALLS sessions that all wait for the same instant, then run SQL built by $1 (arg: index).
fire() {
  local build="$1" start pids=() failed=0 i
  start="$(q "select extract(epoch from clock_timestamp()) + 1.5")"
  for ((i = 0; i < CALLS; i++)); do
    psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" \
      -c "select pg_sleep(greatest(0, $start - extract(epoch from clock_timestamp())))" \
      -c "$($build "$i")" >/dev/null 2>&1 &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || failed=$((failed + 1)); done
  echo "$failed"
}

plus_one() { echo "select public.apply_account_balance_delta_v1('$ACCOUNT', 1)"; }
plus_minus() { if (( $1 % 2 == 0 )); then echo "select public.apply_account_balance_delta_v1('$ACCOUNT', 1)"; else echo "select public.apply_account_balance_delta_v1('$ACCOUNT', -1)"; fi; }
read_modify_write() {
  echo "do \$\$ declare b numeric; begin
          select balance into b from public.bank_accounts where id = '$ACCOUNT';
          perform pg_sleep(0.05);
          update public.bank_accounts set balance = b + 1 where id = '$ACCOUNT';
        end \$\$"
}

STATUS=0
check() { # label before after expected failed
  if [[ "$5" == 0 ]] && [[ "$(q "select ($3)::numeric = ($4)::numeric")" == t ]]; then
    echo "   ok   $1: $2 → $3 (expected $4)"
  else
    echo "   FAIL $1: $2 → $3 (expected $4, $5 failed calls)"; STATUS=1
  fi
}

S0="$(balance)"
F="$(fire plus_one)"; S1="$(balance)"
check "$CALLS parallel apply_account_balance_delta_v1(+1)" "$S0" "$S1" "$S0 + $CALLS" "$F"
F="$(fire plus_minus)"; S2="$(balance)"
check "$CALLS parallel apply_account_balance_delta_v1(±1)" "$S1" "$S2" "$S1 + $(( (CALLS + 1) / 2 - CALLS / 2 ))" "$F"

# Control: the pre-T301 read-modify-write. Expected to LOSE updates (informative, not a failure).
F="$(fire read_modify_write)"; S3="$(balance)"
LOST="$(q "select ($S2 + $CALLS) - $S3")"
echo "   info read-modify-write control: $S2 → $S3 (expected $S2 + $CALLS; lost $LOST updates, $F failed calls)"

# Restore with one atomic delta (as the staging script does).
q "select public.apply_account_balance_delta_v1('$ACCOUNT', $S0 - $S3)" >/dev/null
S4="$(balance)"
check "restore" "$S3" "$S4" "$S0" 0
q "delete from public.families where name = 'Concorrência T306'" >/dev/null
exit "$STATUS"
