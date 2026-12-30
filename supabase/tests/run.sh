#!/usr/bin/env bash
# Runs the SQL harness on a LOCAL, DISPOSABLE PostgreSQL (see supabase/tests/README.md).
# NEVER point PGURL at Supabase (staging or production): this script creates and drops databases.
#
#   PGURL='postgresql://postgres@localhost:5432/postgres' supabase/tests/run.sh
#   PGURL='host=/path/to/socket port=55432 user=postgres dbname=postgres' supabase/tests/run.sh
#
# PGURL is the maintenance connection (a superuser on a throwaway server). A temporary database
# homefund_test_<pid>_<epoch> is created, used and dropped (KEEP_DB=1 keeps it for debugging).
set -euo pipefail

if [[ -z "${PGURL:-}" ]]; then
  echo "run.sh: PGURL is not set. Point it at a LOCAL, disposable PostgreSQL (never Supabase)." >&2
  exit 2
fi
case "$PGURL" in
  *supabase.co*|*supabase.com*|*pooler.supabase*)
    echo "run.sh: PGURL points at Supabase. Refusing: this harness is for a local, disposable PostgreSQL only." >&2
    exit 2 ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SQL="$ROOT/supabase/sql"
TESTS="$ROOT/supabase/tests"
PSQL=(psql "$PGURL" -X -q -v ON_ERROR_STOP=1)

# Local server only: Unix socket (inet_server_addr() is NULL) or a loopback address.
SERVER_ADDR="$("${PSQL[@]}" -At -c "select coalesce(host(inet_server_addr()), 'socket')")"
case "$SERVER_ADDR" in
  socket|127.*|::1) ;;
  *)
    echo "run.sh: server address is $SERVER_ADDR, not local. Refusing (local, disposable PostgreSQL only)." >&2
    exit 2 ;;
esac
if [[ "$("${PSQL[@]}" -At -c "select rolsuper from pg_roles where rolname = current_user")" != "t" ]]; then
  echo "run.sh: the PGURL user must be a superuser of the disposable server (it creates roles and schema auth)." >&2
  exit 2
fi

DB="homefund_test_$$_$(date +%s)"
cleanup() {
  if [[ "${KEEP_DB:-}" == "1" ]]; then
    echo "KEEP_DB=1: database $DB kept."
  else
    "${PSQL[@]}" -c "drop database if exists $DB" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
"${PSQL[@]}" -c "create database $DB" >/dev/null
echo "== database $DB on $SERVER_ADDR"

# psql connected to the temporary database (\connect reuses the PGURL parameters).
in_db() { "${PSQL[@]}" -c "\\connect $DB" "$@"; }
# One file in ONE transaction (as the Supabase SQL Editor runs it); fails the run on error.
apply_tx() {
  local out rc=0
  out="$(in_db -c "begin" -f "$1" -c "commit" 2>&1)" || rc=$?
  grep -v 'NOTICE:' <<<"$out" | grep -v '^$' || true
  return "$rc"
}

FAILED=0
step() { echo; echo "== $*"; }

step "shim (supabase/tests/00_supabase_shim.sql)"
in_db -f "$TESTS/00_supabase_shim.sql" >/dev/null

step "legacy SQL 01–14 (statement by statement; errors are reported, not fatal)"
LEGACY_ERRORS=0
for f in "$SQL"/[01][0-9]_*.sql; do
  n="$(basename "$f")"; num="${n%%_*}"
  (( 10#$num < 15 )) || continue
  out="$("${PSQL[@]}" -v ON_ERROR_STOP=0 -c "\\connect $DB" -f "$f" 2>&1 || true)"
  errs="$(grep -E 'ERROR:' <<<"$out" || true)"
  if [[ -n "$errs" ]]; then
    LEGACY_ERRORS=$((LEGACY_ERRORS + $(grep -c 'ERROR:' <<<"$errs")))
    echo "   $n:"; sed 's/^/      /' <<<"$errs"
  else
    echo "   $n: ok"
  fi
done
echo "   legacy errors: $LEGACY_ERRORS (known historical issues; see supabase/tests/README.md)"

MIGRATIONS=(15 16 17 18 19 20 21 21b 21c 22 23 23a 23b 24 25 26 27 28 29 30 31 32 33 34)
# T402: md5 of pg_get_functiondef + ACL of the functions 21b redefines. Taken just before the first
# 21b; rollback/21b must give exactly the same definitions back (it re-creates the 14/17–20 bodies).
DUAL_WRITE_FNS="'apply_goal_movement_v1','create_transaction_v1','delete_transaction_v1','update_transaction_v1','delete_loan_payment_v1'"
fn_defs() {
  in_db -At -c "select string_agg(p.oid::regprocedure::text || '=' || md5(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '')), ' ' order by p.oid::regprocedure::text)
                  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ($DUAL_WRITE_FNS)"
}
DEFS_BEFORE_21B=""
# T403: same for update_transaction_v1 just before the first 21c (rollback/21c must restore the 21b body).
upd_def() {
  in_db -At -c "select md5(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '')) from pg_proc p
                 where p.pronamespace = 'public'::regnamespace and p.proname = 'update_transaction_v1'"
}
UPD_BEFORE_21C=""
# T407: same for the 5 functions 23b redefines, just before the first 23b (rollback/23b must restore
# the bodies of 21b/21c/20/22).
NO_LEGACY_FNS="'apply_goal_movement_v1','create_transaction_v1','update_transaction_v1','record_loan_payment_v1','materialize_recurring_v1'"
no_legacy_defs() {
  in_db -At -c "select string_agg(p.oid::regprocedure::text || '=' || md5(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '')), ' ' order by p.oid::regprocedure::text)
                  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ($NO_LEGACY_FNS)"
}
DEFS_BEFORE_23B=""
# T408: policies of schema public (name + table + definition) just before the first 24. The repo
# SQL 02/07 define them, so rollback/24 must give exactly the same set back (compared as md5).
policy_set() {
  in_db -At -c "select count(*) || ':' || coalesce(md5(string_agg(tablename || '|' || policyname || '|' || cmd || '|' ||
                       coalesce(qual, '') || '|' || coalesce(with_check, ''), E'\\n' order by tablename, policyname)), '')
                  from pg_policies where schemaname = 'public'"
}
POLICIES_BEFORE_24=""
# SQL 30: same for materialize_recurring_v1 just before the first 30 (rollback/30 must restore the 23b body).
mat_def() {
  in_db -At -c "select md5(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '')) from pg_proc p
                 where p.pronamespace = 'public'::regnamespace and p.proname = 'materialize_recurring_v1'"
}
MAT_BEFORE_30=""
apply_migrations() {
  for num in "${MIGRATIONS[@]}"; do
    f="$(ls "$SQL"/${num}_*.sql)"
    if [[ $num == 21b && -z "$DEFS_BEFORE_21B" ]]; then DEFS_BEFORE_21B="$(fn_defs)"; fi
    if [[ $num == 21c && -z "$UPD_BEFORE_21C" ]]; then UPD_BEFORE_21C="$(upd_def)"; fi
    if [[ $num == 23b && -z "$DEFS_BEFORE_23B" ]]; then DEFS_BEFORE_23B="$(no_legacy_defs)"; fi
    if [[ $num == 24 && -z "$POLICIES_BEFORE_24" ]]; then POLICIES_BEFORE_24="$(policy_set)"; fi
    if [[ $num == 30 && -z "$MAT_BEFORE_30" ]]; then MAT_BEFORE_30="$(mat_def)"; fi
    if out="$(apply_tx "$f")"; then
      echo "   $(basename "$f"): ok"
    else
      echo "   $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
    fi
  done
  if out="$(apply_tx "$ROOT/supabase/migrations/20261230154612_goal_spend_mutations.sql")"; then
    echo "   goal_spend_mutations: ok"
  else
    echo "   goal_spend_mutations: FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
}

step "migrations 15–34 + goal spend mutations (pass 1)"
apply_migrations
step "migrations 15–34 (pass 2: idempotency)"
apply_migrations
[[ $FAILED == 0 ]] || { echo; echo "RESULT: FAILED (migrations)"; exit 1; }
if [[ "$(fn_defs)" == "$DEFS_BEFORE_21B" || $(wc -w <<<"$DEFS_BEFORE_21B") != 5 ]]; then
  echo "   21b did not redefine the 5 functions"; FAILED=1
fi
if [[ "$(no_legacy_defs)" == "$DEFS_BEFORE_23B" || $(wc -w <<<"$DEFS_BEFORE_23B") != 5 ]]; then
  echo "   23b did not redefine the 5 functions"; FAILED=1
fi
if [[ -z "$MAT_BEFORE_30" || "$(mat_def)" == "$MAT_BEFORE_30" ]]; then
  echo "   30 did not redefine materialize_recurring_v1"; FAILED=1
fi

run_test() {
  local f="$1"
  if out="$(in_db -f "$f" 2>&1)"; then
    grep -oE 'NOTICE:  ok .*|[0-9a-z_]+: all assertions passed' <<<"$out" | sed -E 's/^NOTICE:  /   /; s/^([^ ])/   \1/'
  else
    echo "$out" | sed 's/^/   /'; echo "   $(basename "$f"): FAILED"; FAILED=1
  fi
}

for t in "$TESTS"/[1-8][0-9]_*.sql; do
  step "test $(basename "$t")"
  run_test "$t"
done

step "T306: parallel balance deltas (balance-concurrency.sh)"
if ! PGURL="$PGURL" HF_TEST_DB="$DB" "$TESTS/balance-concurrency.sh"; then
  echo "   balance-concurrency.sh: FAILED"; FAILED=1
fi

step "T404: concurrent materialize_recurring_v1 + TS-path inserts (materialize-concurrency.sh)"
if ! PGURL="$PGURL" HF_TEST_DB="$DB" "$TESTS/materialize-concurrency.sh"; then
  echo "   materialize-concurrency.sh: FAILED"; FAILED=1
fi

step "T703: two confirms of the same month at once (monthly-close-concurrency.sh)"
if ! PGURL="$PGURL" HF_TEST_DB="$DB" "$TESTS/monthly-close-concurrency.sh"; then
  echo "   monthly-close-concurrency.sh: FAILED"; FAILED=1
fi

step "SQL 34: concurrent card repayments (same key and overspending)"
if ! PGURL="$PGURL" HF_TEST_DB="$DB" "$TESTS/goal-card-concurrency.sh"; then
  echo "   goal-card-concurrency.sh: FAILED"; FAILED=1
fi

step "concurrent edit/delete of a goal expense (goal-spend-concurrency.sh)"
if ! PGURL="$PGURL" HF_TEST_DB="$DB" "$TESTS/goal-spend-concurrency.sh"; then
  echo "   goal-spend-concurrency.sh: FAILED"; FAILED=1
fi

step "rollback goal spend mutations (twice: idempotency)"
for pass in 1 2; do
  if out="$(apply_tx "$SQL/rollback/35_goal_spend_mutations.sql")"; then
    echo "   pass $pass: rollback goal spend mutations ok"
  else
    echo "   rollback goal spend mutations FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
done

step "rollback 34 (twice: idempotency), before older close migrations"
for pass in 1 2; do
  if out="$(apply_tx "$SQL/rollback/34_meal_allowance_cards.sql")"; then
    echo "   pass $pass: rollback 34 ok"
  else
    echo "   pass $pass: rollback 34 FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
done

step "rollback 33 (twice: idempotency) drops the account rule versions, keeps monthly_close_account_rules"
for pass in 1 2; do
  f="$SQL/rollback/33_account_rule_versions.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regclass('public.monthly_close_account_rule_versions') is null
                            and to_regclass('public.monthly_close_account_rules') is not null")" == t ]]; then
    echo "   pass $pass: 33 objects removed, 27 rules table kept"
  else
    echo "   pass $pass: rollback 33 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 32 (twice: idempotency) unflags the Férias rows and removes its markers"
for pass in 1 2; do
  f="$SQL/rollback/32_paid_from_savings_ferias.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
done

step "rollback 31 (twice: idempotency) drops paid_from_savings and its back-fill table"
for pass in 1 2; do
  f="$SQL/rollback/31_paid_from_savings.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regclass('public.paid_from_savings_backfill') is null
                            and not exists (select 1 from information_schema.columns where table_schema = 'public'
                                             and table_name = 'transactions' and column_name = 'paid_from_savings')")" == t ]]; then
    echo "   pass $pass: 31 objects removed"
  else
    echo "   pass $pass: rollback 31 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 30 (twice: idempotency) restores the 23b materialize_recurring_v1, drops annual_since"
for pass in 1 2; do
  f="$SQL/rollback/30_monthly_close_fixes.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(mat_def)" == "$MAT_BEFORE_30" ]]; then
    echo "   pass $pass: materialize_recurring_v1 identical to the one before 30"
  else
    echo "   pass $pass: materialize_recurring_v1 differs from the one before 30: FAILED"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regprocedure('public.goals_annual_since_v1()') is null
                            and not exists (select 1 from pg_trigger where tgname = 'goals_annual_since_trg')
                            and not exists (select 1 from information_schema.columns where table_schema = 'public'
                                             and table_name = 'goals' and column_name = 'annual_since')")" == t ]]; then
    echo "   pass $pass: 30 objects removed"
  else
    echo "   pass $pass: rollback 30 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 29 (twice: idempotency) drops the 29 backup tables (test 51 already rolled its data back)"
for pass in 1 2; do
  f="$SQL/rollback/29_accounts_owner_migration.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regclass('public.legacy_salary_move_backup') is null
                            and to_regclass('public.accounts_owner_migration_backup') is null")" == t ]]; then
    echo "   pass $pass: 29 backup tables removed"
  else
    echo "   pass $pass: rollback 29 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 28 (twice: idempotency) drops confirm/void of the monthly close and its 2 columns"
for pass in 1 2; do
  f="$SQL/rollback/28_monthly_close_rpc.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regprocedure('public.confirm_monthly_close_v1(uuid, uuid, date, jsonb, jsonb)') is null
                            and to_regprocedure('public.void_monthly_close_v1(uuid, uuid, uuid)') is null
                            and not exists (select 1 from information_schema.columns where table_schema = 'public'
                                             and table_name = 'monthly_close_lines' and column_name in ('key', 'previous_deadline'))
                            and to_regclass('public.monthly_close_lines') is not null")" == t ]]; then
    echo "   pass $pass: 28 objects removed, 27 tables kept"
  else
    echo "   pass $pass: rollback 28 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 27 (twice: idempotency) drops the close tables and the added columns"
for pass in 1 2; do
  f="$SQL/rollback/27_monthly_close_schema.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select not exists (select 1 from pg_class where relnamespace = 'public'::regnamespace and relname like 'monthly_close%')
                            and not exists (select 1 from information_schema.columns where table_schema = 'public'
                                             and ((table_name = 'bank_accounts' and column_name in ('owner_member_id', 'archived_at'))
                                               or (table_name = 'transactions' and column_name = 'reference_month')
                                               or (table_name = 'goals' and column_name = 'is_annual')))")" == t ]]; then
    echo "   pass $pass: 27 objects removed"
  else
    echo "   pass $pass: rollback 27 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 26 (twice: idempotency) drops dashboard_totals_v1"
for pass in 1 2; do
  f="$SQL/rollback/26_dashboard_totals_v1.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regprocedure('public.dashboard_totals_v1(uuid, uuid[], date, date, text[])') is null")" == t ]]; then
    echo "   pass $pass: 26 objects removed"
  else
    echo "   pass $pass: rollback 26 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 25 (twice: idempotency) drops category_spend_v1 and category_budgets"
for pass in 1 2; do
  f="$SQL/rollback/25_category_budgets.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regprocedure('public.category_spend_v1(uuid, date, date, uuid[])') is null
                            and to_regclass('public.category_budgets') is null")" == t ]]; then
    echo "   pass $pass: 25 objects removed"
  else
    echo "   pass $pass: rollback 25 left objects behind: FAILED"; FAILED=1
  fi
done

step "rollback 24 (twice: idempotency) recreates the repo policies of 02/07, keeps RLS enabled"
for pass in 1 2; do
  f="$SQL/rollback/24_rls_deny_all.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(policy_set)" == "$POLICIES_BEFORE_24" ]]; then
    echo "   pass $pass: policies of public identical to the ones before 24 (${POLICIES_BEFORE_24%%:*})"
  else
    echo "   pass $pass: policies differ from the ones before 24: FAILED"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select bool_and(relrowsecurity) from pg_class c where relnamespace = 'public'::regnamespace
                           and relkind = 'r' and relname in ('accounts','transactions','families','goal_movement_operations')")" == t ]]; then
    echo "   pass $pass: RLS still enabled"
  else
    echo "   pass $pass: rollback 24 disabled RLS: FAILED"; FAILED=1
  fi
done

step "rollback 23b (twice: idempotency) restores the bodies of 21b/21c/20/22"
for pass in 1 2; do
  f="$SQL/rollback/23b_rpc_no_legacy.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(no_legacy_defs)" == "$DEFS_BEFORE_23B" ]]; then
    echo "   pass $pass: 5 definitions identical to the ones before 23b"
  else
    echo "   pass $pass: definitions differ from the ones before 23b: FAILED"; FAILED=1
  fi
done

step "rollback 23 (twice: idempotency) puts the FKs back on accounts and restores NOT NULL"
for pass in 1 2; do
  f="$SQL/rollback/23_legacy_retirement_step1.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select (select count(*) from pg_constraint c where c.contype = 'f' and c.confrelid = 'public.accounts'::regclass
                                  and c.conrelid in ('public.account_members'::regclass, 'public.transactions'::regclass,
                                                     'public.goals'::regclass, 'public.loans'::regclass)) = 4
                            and not exists (select 1 from pg_constraint where conname in ('account_members_bank_account_fk',
                                            'transactions_account_id_bank_fk', 'goals_account_id_bank_fk', 'loans_account_id_bank_fk'))
                            and (select bool_and((c.is_nullable = 'NO') = (v.nulls = 0))
                                   from (values ('transactions', 'account_id', (select count(*) from public.transactions where account_id is null)),
                                                ('transactions', 'user_id', (select count(*) from public.transactions where user_id is null)),
                                                ('transactions', 'category', (select count(*) from public.transactions where category is null)),
                                                ('goals', 'user_id', (select count(*) from public.goals where user_id is null)),
                                                ('loans', 'account_id', (select count(*) from public.loans where account_id is null))) as v(t, col, nulls)
                                   join information_schema.columns c
                                     on c.table_schema = 'public' and c.table_name = v.t and c.column_name = v.col)")" == t ]]; then
    # T407: rows written after 23b keep NULLs, so a column is NOT NULL again exactly when it has none.
    echo "   pass $pass: 4 FKs reference accounts, legacy columns NOT NULL exactly where they have no NULLs"
  else
    echo "   pass $pass: rollback 23 did not restore the FKs / NOT NULL: FAILED"; FAILED=1
  fi
done

step "rollback 23a (twice: idempotency) puts the orphan rows back from the backups"
for pass in 1 2; do
  f="$SQL/rollback/23a_legacy_orphans.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
done

step "rollback 22 (twice: idempotency) drops materialize_recurring_v1 + unique index, keeps anchor_day"
for pass in 1 2; do
  f="$SQL/rollback/22_materialize_recurring_v1.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(in_db -At -c "select to_regprocedure('public.materialize_recurring_v1(date, uuid)') is null
                            and to_regprocedure('public.recurrence_next_occurrence_v1(date, text, integer)') is null
                            and to_regclass('public.transactions_recurring_occurrence_uidx') is null
                            and exists (select 1 from information_schema.columns where table_schema = 'public'
                                         and table_name = 'recurring_transactions' and column_name = 'anchor_day')")" == t ]]; then
    echo "   pass $pass: 22 objects removed, anchor_day kept"
  else
    echo "   pass $pass: rollback 22 left objects behind or dropped anchor_day: FAILED"; FAILED=1
  fi
done

step "rollback 21c (twice: idempotency) restores the update_transaction_v1 body of 21b"
for pass in 1 2; do
  f="$SQL/rollback/21c_rpc_read_columns.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(upd_def)" == "$UPD_BEFORE_21C" ]]; then
    echo "   pass $pass: update_transaction_v1 identical to the 21b one"
  else
    echo "   pass $pass: update_transaction_v1 differs from the 21b one: FAILED"; FAILED=1
  fi
done

step "rollback 21b (twice: idempotency) restores the SQL 14/17–20 function definitions"
for pass in 1 2; do
  f="$SQL/rollback/21b_rpc_dual_write.sql"
  if out="$(apply_tx "$f")"; then
    echo "   pass $pass $(basename "$f"): ok"
  else
    echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
  fi
  if [[ "$(fn_defs)" == "$DEFS_BEFORE_21B" ]]; then
    echo "   pass $pass: 5 definitions identical to the ones before 21b"
  else
    echo "   pass $pass: definitions differ from the ones before 21b: FAILED"; FAILED=1
  fi
done

step "rollbacks 21 → 15 (twice: idempotency)"
for pass in 1 2; do
  for num in 21 20 19 18 17 16 15; do
    f="$(ls "$SQL"/rollback/${num}_*.sql)"
    if out="$(apply_tx "$f")"; then
      echo "   pass $pass $(basename "$f"): ok"
    else
      echo "   pass $pass $(basename "$f"): FAILED"; sed 's/^/      /' <<<"$out"; FAILED=1
    fi
  done
done
step "test 90_rollback_check.sql"
run_test "$TESTS/90_rollback_check.sql"

step "re-apply 15–33 after the rollbacks"
apply_migrations

echo
if [[ $FAILED == 0 ]]; then
  echo "RESULT: OK"
else
  echo "RESULT: FAILED"; exit 1
fi
