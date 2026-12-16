#!/usr/bin/env bash
# T703, local only (Review Focus 1): two confirms of the same month at the same instant (the screen and
# the agent) must create exactly ONE close and apply the movements once; the other caller gets
# HF409 close_already_exists. CALLS sessions call confirm_monthly_close_v1 together.
#
# Called by run.sh (PGURL + HF_TEST_DB = its temporary database). Never against Supabase.
set -euo pipefail

if [[ -z "${PGURL:-}" ]]; then
  echo "monthly-close-concurrency.sh: PGURL is not set (local, disposable PostgreSQL only)." >&2; exit 2
fi
case "$PGURL" in
  *supabase.co*|*supabase.com*) echo "monthly-close-concurrency.sh: refusing a Supabase URL." >&2; exit 2 ;;
esac
if [[ ! "${HF_TEST_DB:-}" =~ ^homefund_test_[0-9_]+$ ]]; then
  echo "monthly-close-concurrency.sh: HF_TEST_DB must be a temporary homefund_test_* database (run it through run.sh)." >&2; exit 2
fi

CALLS="${CALLS:-2}"
MONTH="2027-01-01"
DB="$HF_TEST_DB"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
q() { psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" -c "$1"; }

USER_ID="$(q "select id from auth.users order by email limit 1")"
FAMILY="$(q "insert into public.families (name) values ('Concorrência T703') returning id")"
MEMBER="$(q "insert into public.family_members (family_id, user_id, name, role, kind) values ('$FAMILY', '$USER_ID', 'Pessoa T703', 'owner', 'human') returning id")"
SHARED="$(q "insert into public.bank_accounts (family_id, name, balance) values ('$FAMILY', 'Conjunta T703', 0) returning id")"
PERSONAL="$(q "insert into public.bank_accounts (family_id, name, balance, owner_member_id) values ('$FAMILY', 'Pessoal T703', 0, '$MEMBER') returning id")"
CATEGORY="$(q "insert into public.categories (family_id, name, type, affects_loan) values ('$FAMILY', 'Salário T703', 'income', false) returning id")"
GOAL="$(q "insert into public.goals (user_id, account_id, bank_account_id, name, target_amount, current_amount) values ('$USER_ID', '$SHARED', '$SHARED', 'Fundo T703', 10000, 0) returning id")"

# 1000 in; 150 stays personal; 850 to the Conjunta; 650 stays there; 200 to the goal.
LINES="[
  {\"key\": \"income:$MEMBER:$CATEGORY\", \"kind\": \"income\", \"label\": \"Salário\", \"member_id\": \"$MEMBER\", \"category_id\": \"$CATEGORY\", \"rule_amount\": 1000, \"final_amount\": 1000},
  {\"key\": \"transfer:$PERSONAL\", \"kind\": \"transfer\", \"label\": \"Transferência\", \"member_id\": \"$MEMBER\", \"from_account_id\": \"$PERSONAL\", \"to_account_id\": \"$SHARED\", \"rule_amount\": 850, \"final_amount\": 850},
  {\"key\": \"remainder\", \"kind\": \"allocation\", \"label\": \"Fundo de Emergência\", \"goal_id\": \"$GOAL\", \"from_account_id\": \"$SHARED\", \"rule_amount\": 200, \"final_amount\": 200}
]"

start="$(q "select extract(epoch from clock_timestamp()) + 1.5")"
pids=()
for ((i = 0; i < CALLS; i++)); do
  psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" -c "\\set VERBOSITY verbose" \
    -c "select pg_sleep(greatest(0, $start - extract(epoch from clock_timestamp())))" \
    -c "select 'confirmed=' || (public.confirm_monthly_close_v1('$USER_ID', '$FAMILY', '$MONTH', '$LINES'::jsonb, '[]'::jsonb) ->> 'close_id')" \
    >"$OUT/call.$i" 2>&1 &
  pids+=($!)
done
for pid in "${pids[@]}"; do wait "$pid" || true; done

ok="$(cat "$OUT"/call.* | grep -c '^confirmed=' || true)"
refused="$(cat "$OUT"/call.* | grep -c 'HF409: close_already_exists' || true)"
closes="$(q "select count(*) from public.monthly_closes where family_id = '$FAMILY' and month = '$MONTH'")"
incomes="$(q "select count(*) from public.transactions where family_id = '$FAMILY' and type::text = 'income'")"
balances="$(q "select (select balance from public.bank_accounts where id = '$SHARED') || '/' || (select balance from public.bank_accounts where id = '$PERSONAL') || '/' || (select current_amount from public.goals where id = '$GOAL')")"

STATUS=0
if [[ $ok == 1 && $refused == $((CALLS - 1)) && $closes == 1 && $incomes == 1 && $balances == "650.00/150.00/200.00" ]]; then
  echo "   ok   $CALLS confirms of the same month at once: 1 close, $refused × HF409 close_already_exists, balances Conjunta/pessoal/goal $balances"
else
  echo "   FAIL concurrent confirm: confirmed=$ok refused=$refused closes=$closes incomes=$incomes balances=$balances (expected 1 close, 650.00/150.00/200.00)"
  cat "$OUT"/call.* | sed 's/^/      /'; STATUS=1
fi

q "delete from public.monthly_closes where family_id = '$FAMILY'" >/dev/null
q "delete from public.goal_movement_operations where operation_id in (select (split_details ->> 'operation_id')::uuid from public.transactions where family_id = '$FAMILY' and goal_id is not null)" >/dev/null
q "delete from public.transactions where family_id = '$FAMILY'" >/dev/null
q "delete from public.transfers where family_id = '$FAMILY'" >/dev/null
q "delete from public.goals where id = '$GOAL'" >/dev/null
q "delete from public.families where id = '$FAMILY'" >/dev/null
exit "$STATUS"
