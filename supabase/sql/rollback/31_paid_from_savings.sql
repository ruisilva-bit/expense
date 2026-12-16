-- Rollback of SQL 31. Idempotent. Drops transactions.paid_from_savings and the back-fill table
-- public.paid_from_savings_backfill. Every flag is LOST (the back-filled ones and the ones set in the
-- app); re-applying 31 runs the back-fill again. Balances are never touched by 31, so not here either.
--
-- Order: revert the application code that selects/writes paid_from_savings FIRST (/api/dashboard and
-- /api/transactions would fail on the missing column), then run this file, then rollback/30 if needed.

alter table public.transactions drop column if exists paid_from_savings;
drop table if exists public.paid_from_savings_backfill;
