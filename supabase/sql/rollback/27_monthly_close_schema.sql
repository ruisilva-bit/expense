-- Rollback of SQL 27 (T701). Idempotent. Drops the close tables and the added columns: the
-- configuration, the closes and the reference months are LOST. Revert the monthly-close code first.

drop table if exists public.monthly_close_lines;
drop table if exists public.monthly_closes;
drop table if exists public.monthly_close_events;
drop table if exists public.monthly_close_goal_rules;
drop table if exists public.monthly_close_account_rules;
drop table if exists public.monthly_close_settings;

alter table public.transactions drop constraint if exists transactions_reference_month_check;
alter table public.transactions drop column if exists reference_month;
alter table public.goals drop column if exists is_annual;
alter table public.bank_accounts drop constraint if exists bank_accounts_owner_member_fk;
alter table public.bank_accounts drop column if exists owner_member_id;
alter table public.bank_accounts drop column if exists archived_at;

notify pgrst, 'reload schema';
