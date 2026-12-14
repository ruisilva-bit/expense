-- Run by run.sh after supabase/sql/rollback/20 → 15 (twice). Checks that the rollbacks removed what
-- they own and kept what is additive.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

do $$
begin
  assert to_regprocedure('public.apply_account_balance_delta_v1(uuid, numeric)') is null;
  assert to_regprocedure('public.apply_loan_remaining_delta_v1(uuid, numeric)') is null;
  assert to_regprocedure('public.create_transaction_v1(uuid, uuid, jsonb)') is null;
  assert to_regprocedure('public.delete_transaction_v1(uuid, uuid, uuid, uuid)') is null;
  assert to_regprocedure('public.delete_transaction_v1(uuid, uuid, uuid)') is null;
  assert to_regprocedure('public.update_transaction_v1(uuid, uuid, uuid, jsonb)') is null;
  assert to_regprocedure('public.record_loan_payment_v1(uuid, uuid, uuid, uuid, uuid, numeric, date, text)') is null;
  assert to_regprocedure('public.delete_loan_payment_v1(uuid, uuid, uuid)') is null;
  assert to_regclass('public.transactions_bank_account_date_idx') is null;
  assert to_regclass('public.family_members_family_user_uidx') is null;
  assert not exists (select 1 from pg_constraint where conname = 'family_members_kind_check');
  -- Additive, kept on purpose.
  assert exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'family_members' and column_name = 'kind');
  assert exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'loan_payments' and column_name = 'transaction_id');
  -- SQL 14 is not touched by the rollbacks of 15–20.
  assert to_regprocedure('public.apply_goal_movement_v1(uuid, uuid, uuid, uuid, uuid, text, bigint, date, text, uuid, uuid, uuid)') is not null;
  raise notice 'ok   rollbacks 20 → 15 removed their objects and kept the additive columns';
end $$;

\echo 90_rollback_check: all assertions passed
