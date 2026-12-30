#!/usr/bin/env bash
# Disposable local PostgreSQL only. Goal expense delete/edit must not refund twice or lose updates.
set -euo pipefail
if [[ -z "${PGURL:-}" || ! "${HF_TEST_DB:-}" =~ ^homefund_test_[0-9_]+$ ]]; then
  echo "goal-spend-concurrency.sh: run through run.sh on a local disposable database." >&2; exit 2
fi
case "$PGURL" in *supabase.co*|*supabase.com*) echo "Refusing Supabase." >&2; exit 2;; esac
DB="$HF_TEST_DB"
q() { psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" -c "$1"; }
server="$(q "select coalesce(host(inet_server_addr()),'socket')")"
case "$server" in socket|127.*|::1) ;; *) echo "Refusing non-local server." >&2; exit 2;; esac
OUT="$(mktemp -d "${TMPDIR:-$PWD}/.goal-spend-concurrency.XXXXXX")"
FAMILY=""
cleanup() {
 if [[ -n "$FAMILY" ]]; then
  q "delete from public.transactions where family_id='$FAMILY'; delete from public.goals where bank_account_id in (select id from public.bank_accounts where family_id='$FAMILY'); delete from public.families where id='$FAMILY';" >/dev/null
 fi
 rm -rf "$OUT"
}
trap cleanup EXIT
USER_ID="$(q 'select id from auth.users order by email limit 1')"
FAMILY="$(q "insert into public.families(name) values('Goal spend concurrency') returning id")"
q "insert into public.family_members(family_id,user_id,name,role,kind) values('$FAMILY','$USER_ID','Tester','owner','human')" >/dev/null
ACCOUNT="$(q "insert into public.bank_accounts(family_id,name,balance) values('$FAMILY','Conjunta',200) returning id")"
GOAL="$(q "insert into public.goals(bank_account_id,name,target_amount,current_amount) values('$ACCOUNT','Fundo',1000,100) returning id")"
CATEGORY="$(q "insert into public.categories(family_id,name,type,affects_loan) values('$FAMILY','Loan expense','expense',true) returning id")"
LOAN="$(q "insert into public.loans(family_id,bank_account_id,name,total_amount,remaining_amount,monthly_payment) values('$FAMILY','$ACCOUNT','Loan',100,30,10) returning id")"
create_spend() { q "select public.apply_goal_movement_v1(gen_random_uuid(),'$FAMILY','$GOAL','$ACCOUNT','$USER_ID','spend',5000,'2027-01-05','Concurrent spend','$CATEGORY','$LOAN',null)->>'transaction_id'"; }
TX="$(create_spend)"
pids=()
for i in 1 2; do
 q "select public.mutate_goal_spend_v1('$USER_ID','$FAMILY','$TX',null)" >"$OUT/delete.$i" 2>&1 & pids+=("$!")
done
success=0
for pid in "${pids[@]}"; do if wait "$pid"; then success=$((success+1)); fi; done
if [[ "$success" != 1 || "$(cat "$OUT"/delete.* | grep -c transaction_not_found || true)" != 1 ||
 "$(q "select (select current_amount from public.goals where id='$GOAL')||'/'||(select balance from public.bank_accounts where id='$ACCOUNT')||'/'||(select remaining_amount from public.loans where id='$LOAN')")" != '100.00/200.00/30.00' ]]; then
 echo "FAILED: concurrent deletion refunded incorrectly";cat "$OUT"/delete.*;exit 1
fi
TX="$(create_spend)"
expected="$(q "select to_jsonb(t)::text from public.transactions t where id='$TX'")"
escaped_expected="${expected//\'/\'\'}"
pids=()
for amount in 20 40; do
 q "select public.mutate_goal_spend_v1('$USER_ID','$FAMILY','$TX',jsonb_build_object('kind','goal_move','move_type','spend','goal_id','$GOAL','bank_account_id','$ACCOUNT','amount',$amount,'date','2027-01-06','description','Edited','category_id','$CATEGORY','loan_id','$LOAN','assigned_to',null,'member_ids','[]'::jsonb,'goal_tags','[goal:$GOAL] [goal-move:spend]','expected','$escaped_expected'::jsonb))" >"$OUT/edit.$amount" 2>&1 & pids+=("$!")
done
success=0
for pid in "${pids[@]}"; do if wait "$pid"; then success=$((success+1)); fi; done
if [[ "$success" != 1 || "$(cat "$OUT"/edit.* | grep -c transaction_changed || true)" != 1 ]]; then
 echo "FAILED: stale edit wasn't rejected";cat "$OUT"/edit.*;exit 1
fi
q "select public.mutate_goal_spend_v1('$USER_ID','$FAMILY','$TX',null)" >/dev/null
if [[ "$(q "select (select current_amount from public.goals where id='$GOAL')||'/'||(select balance from public.bank_accounts where id='$ACCOUNT')||'/'||(select remaining_amount from public.loans where id='$LOAN')")" != '100.00/200.00/30.00' ||
 "$(q "select count(*) from public.goal_spend_mutation_audit where family_id='$FAMILY'")" != 3 ]]; then
 echo "FAILED: final goal/account/loan/audit state";exit 1
fi
echo 'goal-spend-concurrency: delete refunds once; stale edit rejected; clamped loan effect restored exactly'
