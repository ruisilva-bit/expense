-- Rollback of supabase/sql/21_transaction_metadata_columns.sql (T401). Idempotent.
-- Drops the 4 indexes, the 2 checks and the 7 columns (the tags in description were never touched,
-- so no data is lost: the columns can be rebuilt by re-running 21).
--
-- ONLY SAFE WHILE NO CODE USES THE COLUMNS. Once T402/T403 are deployed (they write/read
-- goal_id, transfer_id, ... and the SQL of T402 references them), first `git revert` those PRs
-- (and roll back any later SQL that depends on them: rollback/21b_rpc_dual_write.sql FIRST — its
-- function bodies reference these columns — and e.g. 22 unique index), THEN run this file.

drop index if exists public.transactions_transfer_id_idx;
drop index if exists public.transactions_goal_id_idx;
drop index if exists public.transactions_loan_id_idx;
drop index if exists public.transactions_recurring_idx;

alter table public.transactions drop constraint if exists transactions_goal_move_type_check;
alter table public.transactions drop constraint if exists transactions_transfer_side_check;

alter table public.transactions drop column if exists goal_id;
alter table public.transactions drop column if exists goal_move_type;
alter table public.transactions drop column if exists transfer_id;
alter table public.transactions drop column if exists transfer_side;
alter table public.transactions drop column if exists loan_id;
alter table public.transactions drop column if exists recurring_id;
alter table public.transactions drop column if exists recurring_occurrence_date;
