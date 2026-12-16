-- Rollback of SQL 18 (T303). Revert the application code FIRST (DELETE /api/transactions
-- calls delete_transaction_v1), then run this. SQL 16 and SQL 17 are left in place.
drop function if exists public.delete_transaction_v1(uuid, uuid, uuid, uuid);
drop function if exists public.delete_transaction_v1(uuid, uuid, uuid);

notify pgrst, 'reload schema';
