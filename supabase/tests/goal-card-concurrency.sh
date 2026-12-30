#!/usr/bin/env bash
# Disposable local PostgreSQL only. Called by run.sh; same-key retries and concurrent overpayment.
set -euo pipefail
if [[ -z "${PGURL:-}" || ! "${HF_TEST_DB:-}" =~ ^homefund_test_[0-9_]+$ ]]; then
  echo "goal-card-concurrency.sh: run through run.sh on a local disposable database." >&2; exit 2
fi
case "$PGURL" in *supabase.co*|*supabase.com*) echo "Refusing Supabase." >&2; exit 2;; esac
DB="$HF_TEST_DB"
q() { psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -c "\\connect $DB" -c "$1"; }
server="$(q "select coalesce(host(inet_server_addr()),'socket')")"
case "$server" in socket|127.*|::1) ;; *) echo "Refusing non-local server." >&2; exit 2;; esac
OUT="$(mktemp -d)"
FAMILY=""
cleanup() {
  if [[ -n "$FAMILY" ]]; then
    q "delete from public.goal_card_movements where goal_id in (select g.id from public.goals g join public.bank_accounts ba on ba.id=g.bank_account_id where ba.family_id='$FAMILY');
       delete from public.goals where bank_account_id in (select id from public.bank_accounts where family_id='$FAMILY');
       delete from public.families where id='$FAMILY';" >/dev/null
  fi
  rm -rf "$OUT"
}
trap cleanup EXIT
USER_ID="$(q "select id from auth.users order by email limit 1")"
FAMILY="$(q "insert into public.families(name) values('Card concurrency') returning id")"
q "insert into public.family_members(family_id,user_id,name,role,kind) values('$FAMILY','$USER_ID','Card tester','owner','human')" >/dev/null
ACCOUNT="$(q "insert into public.bank_accounts(family_id,name,balance) values('$FAMILY','Conjunta card test',0) returning id")"
GOAL="$(q "insert into public.goals(bank_account_id,name,target_amount,current_amount,card_pending_amount,tracks_card) values('$ACCOUNT','Card test',1000,0,200,true) returning id")"
operation="$(q 'select gen_random_uuid()')"
call="select public.apply_goal_card_repayment_v1('$USER_ID','$FAMILY','$GOAL','$operation',10000,'2027-01-05','Concurrent',null)"
pids=()
for i in 1 2; do
  q "$call" >"$OUT/same.$i" 2>&1 & pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
if [[ "$(q "select current_amount || '/' || card_pending_amount from public.goals where id='$GOAL'")" != "100.00/100.00" ||
      "$(q "select count(*) from public.goal_card_movements where goal_id='$GOAL'")" != "1" ]]; then
  echo "FAILED: same-key repayment duplicated"; exit 1
fi
if [[ "$(cat "$OUT"/same.* | grep -c '"replayed": true' || true)" != "1" ]]; then
  echo "FAILED: replay response missing"; exit 1
fi
# Only 100 remains. Two different requests for 100 can apply exactly once.
pids=()
for i in 1 2; do
  operation="$(q 'select gen_random_uuid()')"
  q "select public.apply_goal_card_repayment_v1('$USER_ID','$FAMILY','$GOAL','$operation',10000,'2027-01-06','Race',null)" >"$OUT/race.$i" 2>&1 & pids+=("$!")
done
success=0
for pid in "${pids[@]}"; do if wait "$pid"; then success=$((success+1)); fi; done
if [[ "$success" != "1" || "$(cat "$OUT"/race.* | grep -c 'insufficient_card_pending' || true)" != "1" ||
      "$(q "select current_amount || '/' || card_pending_amount from public.goals where id='$GOAL'")" != "200.00/0.00" ||
      "$(q "select count(*) from public.goal_card_movements where goal_id='$GOAL'")" != "2" ||
      "$(q "select balance from public.bank_accounts where id='$ACCOUNT'")" != "0.00" ]]; then
  echo "FAILED: concurrent overpayment"; cat "$OUT"/race.*; exit 1
fi
echo "goal-card-concurrency: same key applies once; overpayment race applies once; account free balance unchanged"
