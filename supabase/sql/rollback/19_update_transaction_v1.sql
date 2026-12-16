-- Rollback of SQL 19 (T304). Revert the application code FIRST (PATCH /api/transactions
-- calls update_transaction_v1), then run this. SQL 16, 17 and 18 are left in place.
drop function if exists public.update_transaction_v1(uuid, uuid, uuid, jsonb);

notify pgrst, 'reload schema';
