#!/usr/bin/env bash
# T404, local only: concurrent callers of materialize_recurring_v1 (SQL 22) must not duplicate
# occurrences nor apply a balance delta twice. N psql sessions call the RPC at the same instant for a
# rule with many overdue occurrences, while M more sessions insert the same occurrences the way the
# TypeScript path does (deterministic id, plain INSERT, delta only when the row was inserted).
#
# Called by run.sh (PGURL + HF_TEST_DB = its temporary database). Never against Supabase.
set -euo pipefail

if [[ -z "${PGURL:-}" ]]; then
  echo "materialize-concurrency.sh: PGURL is not set (local, disposable PostgreSQL only)." >&2; exit 2
fi
case "$PGURL" in
  *supabase.co*|*supabase.com*) echo "materialize-concurrency.sh: refusing a Supabase URL." >&2; exit 2 ;;
esac
if [[ ! "${HF_TEST_DB:-}" =~ ^homefund_test_[0-9_]+$ ]]; then
  echo "materialize-concurrency.sh: HF_TEST_DB must be a temporary homefund_test_* database (run it through run.sh)." >&2; exit 2
fi

CALLS="${CALLS:-10}"
TS_CALLS="${TS_CALLS:-4}"
DAYS=60
TODAY="2027-03-01"
DB="$HF_TEST_DB"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
q() { psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" -c "$1"; }

USER_ID="$(q "select id from auth.users order by email limit 1")"
read -r FAMILY ACCOUNT RULE < <(q "
  with f as (insert into public.families (name) values ('Concorrência T404') returning id),
       a as (insert into public.bank_accounts (family_id, name, balance) select id, 'Conta T404', 1000 from f returning id, family_id),
       r as (insert into public.recurring_transactions (family_id, bank_account_id, amount, frequency, next_execution_date, anchor_day, description, created_by)
             select family_id, id, 2.5, 'daily', date '$TODAY' - $((DAYS - 1)), null, 'Concorrência', '$USER_ID' from a returning id, family_id, bank_account_id)
  select family_id || ' ' || bank_account_id || ' ' || id from r" | tr '|' ' ')
# Legacy mirror (transactions.account_id → accounts), as the app creates it with the bank account.
q "insert into public.accounts (id, name, type) values ('$ACCOUNT', 'Conta T404', 'joint') on conflict do nothing" >/dev/null

# The TypeScript path (materializeRecurringBackfill): same id/description/columns, plain INSERT,
# duplicate → next occurrence, balance delta only for inserted rows.
ts_path() {
  echo "do \$\$ declare d date := date '$TODAY' - $((DAYS - 1)); n int := 0; begin
          while d <= date '$TODAY' loop
            begin
              insert into public.transactions (id, family_id, bank_account_id, account_id, amount, type, category, description, date,
                                               created_by, user_id, recurring_id, recurring_occurrence_date)
              values (public.recurring_occurrence_id_v1('$RULE', d, '$ACCOUNT'), '$FAMILY', '$ACCOUNT', '$ACCOUNT', 2.5, 'expense', 'Recurring',
                      format('Concorrência [recurring:%s:%s]', '$RULE', d), d, '$USER_ID', '$USER_ID', '$RULE', d);
              n := n + 1;
            exception when unique_violation then null;
            end;
            d := d + 1;
          end loop;
          if n > 0 then perform public.apply_account_balance_delta_v1('$ACCOUNT', -2.5 * n); end if;
          raise notice 'ts_inserted=%', n;
        end \$\$"
}

start="$(q "select extract(epoch from clock_timestamp()) + 1.5")"
pids=()
for ((i = 0; i < CALLS; i++)); do
  psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" \
    -c "select pg_sleep(greatest(0, $start - extract(epoch from clock_timestamp())))" \
    -c "select 'rpc_inserted=' || public.materialize_recurring_v1('$TODAY', '$FAMILY')" >"$OUT/rpc.$i" 2>&1 &
  pids+=($!)
done
for ((i = 0; i < TS_CALLS; i++)); do
  psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" \
    -c "select pg_sleep(greatest(0, $start - extract(epoch from clock_timestamp())))" \
    -c "$(ts_path)" >"$OUT/ts.$i" 2>&1 &
  pids+=($!)
done
failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=$((failed + 1)); done

created="$(cat "$OUT"/* | grep -oE '(rpc|ts)_inserted=[0-9]+' | cut -d= -f2 | awk '{s+=$1} END {print s+0}')"
rows="$(q "select count(*) from public.transactions where recurring_id = '$RULE'")"
distinct="$(q "select count(distinct recurring_occurrence_date) from public.transactions where recurring_id = '$RULE'")"
balance="$(q "select balance from public.bank_accounts where id = '$ACCOUNT'")"
next="$(q "select next_execution_date from public.recurring_transactions where id = '$RULE'")"
expected_balance="$(q "select 1000 - 2.5 * $DAYS")"

STATUS=0
if [[ $failed == 0 && $rows == "$DAYS" && $distinct == "$DAYS" && $created == "$DAYS" \
      && "$(q "select $balance = $expected_balance")" == t ]]; then
  echo "   ok   $CALLS RPC + $TS_CALLS TS-path callers at once: $rows rows ($distinct dates), $created inserts reported, balance $balance (expected $expected_balance)"
else
  echo "   FAIL concurrent materialize: failed=$failed rows=$rows distinct=$distinct inserts=$created balance=$balance (expected $DAYS rows, balance $expected_balance)"
  cat "$OUT"/* | sed 's/^/      /'; STATUS=1
fi
# The schedule moves only forward; ts_path does not touch it, so it is the RPC's value or the original
# date if every RPC caller found the rule locked AND then not due — never earlier than the start.
if [[ "$(q "select '$next'::date >= date '$TODAY' - $((DAYS - 1))")" != t ]]; then
  echo "   FAIL next_execution_date went backwards: $next"; STATUS=1
fi

# A second wave changes nothing.
again="$(q "select public.materialize_recurring_v1('$TODAY', '$FAMILY')")"
rows2="$(q "select count(*) from public.transactions where recurring_id = '$RULE'")"
balance2="$(q "select balance from public.bank_accounts where id = '$ACCOUNT'")"
if [[ $again == 0 && $rows2 == "$rows" && "$(q "select $balance2 = $balance")" == t \
      && "$(q "select next_execution_date from public.recurring_transactions where id = '$RULE'")" == "$(q "select date '$TODAY' + 1")" ]]; then
  echo "   ok   one more call afterwards: 0 created, balance unchanged, next_execution_date = $TODAY + 1"
else
  echo "   FAIL second wave: created=$again rows=$rows2 balance=$balance2"; STATUS=1
fi

# SKIP LOCKED: while one session holds the rule, another caller skips it and returns at once.
q "update public.recurring_transactions set next_execution_date = date '$TODAY' + 1 where id = '$RULE'" >/dev/null
q "insert into public.recurring_transactions (family_id, bank_account_id, amount, frequency, next_execution_date, description, created_by)
   values ('$FAMILY', '$ACCOUNT', 1, 'daily', '$TODAY', 'Bloqueada', '$USER_ID')" >/dev/null
psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" \
  -c "begin" -c "select public.materialize_recurring_v1('$TODAY', '$FAMILY')" -c "select pg_sleep(3)" -c "commit" >"$OUT/holder" 2>&1 &
holder=$!
sleep 1
t0="$(date +%s%N)"
skipped="$(q "select public.materialize_recurring_v1('$TODAY', '$FAMILY')")"
elapsed_ms=$(( ($(date +%s%N) - t0) / 1000000 ))
wait "$holder" || STATUS=1
locked_rows="$(q "select count(*) from public.transactions t join public.recurring_transactions r on r.id = t.recurring_id where r.description = 'Bloqueada'")"
if [[ $skipped == 0 && $elapsed_ms -lt 2000 && $locked_rows == 1 ]]; then
  echo "   ok   SKIP LOCKED: a caller while the rule is locked returns 0 in ${elapsed_ms} ms; the holder created the 1 occurrence"
else
  echo "   FAIL SKIP LOCKED: second caller created=$skipped in ${elapsed_ms} ms, occurrences=$locked_rows"; cat "$OUT/holder"; STATUS=1
fi

q "delete from public.families where id = '$FAMILY'" >/dev/null
exit "$STATUS"
