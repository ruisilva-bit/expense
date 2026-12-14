-- Rollback of SQL 16 (T301). Revert the application code FIRST, then run this.
drop function if exists public.apply_account_balance_delta_v1(uuid, numeric);
drop function if exists public.apply_loan_remaining_delta_v1(uuid, numeric);

notify pgrst, 'reload schema';
