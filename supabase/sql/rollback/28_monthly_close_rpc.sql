-- Rollback of SQL 28 (T703). Idempotent. Drops confirm/void of the monthly close and the two columns
-- 28 added to monthly_close_lines (key, previous_deadline): the previous deadlines of confirmed closes
-- are LOST (a close confirmed before this rollback can no longer be voided). Revert the code first.

drop function if exists public.void_monthly_close_v1(uuid, uuid, uuid);
drop function if exists public.confirm_monthly_close_v1(uuid, uuid, date, jsonb, jsonb);

alter table if exists public.monthly_close_lines drop column if exists previous_deadline;
alter table if exists public.monthly_close_lines drop column if exists key;

notify pgrst, 'reload schema';
