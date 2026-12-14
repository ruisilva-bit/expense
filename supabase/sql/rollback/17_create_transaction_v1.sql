-- Rollback of SQL 17 (T302). Revert the application code FIRST (POST /api/transactions
-- calls create_transaction_v1), then run this. SQL 16 is left in place.
drop function if exists public.create_transaction_v1(uuid, uuid, jsonb);

notify pgrst, 'reload schema';
