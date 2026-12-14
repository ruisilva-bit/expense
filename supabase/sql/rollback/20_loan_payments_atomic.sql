-- Rollback of SQL 20 (T305). Revert the application code FIRST (POST/DELETE /api/loan-payments
-- call record_loan_payment_v1 / delete_loan_payment_v1), then run this. SQL 16 is left in place.
-- loan_payments.transaction_id and idx_loan_payments_transaction are NOT removed (additive; the
-- old code ignores them, and dropping the column would lose the payment ↔ transaction links).
drop function if exists public.record_loan_payment_v1(uuid, uuid, uuid, uuid, uuid, numeric, date, text);
drop function if exists public.delete_loan_payment_v1(uuid, uuid, uuid);

notify pgrst, 'reload schema';
