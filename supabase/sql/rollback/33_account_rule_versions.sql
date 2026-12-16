-- Rollback of SQL 33. Idempotent. Drops public.monthly_close_account_rule_versions: the history of the
-- fixed amounts per month is LOST. monthly_close_account_rules (kept by 33, and updated by the app with
-- the value in force in the current month) is what the previous code reads again.
--
-- Order: revert the application code that reads/writes the versions FIRST (/api/dashboard,
-- /api/monthly-close and /api/monthly-close/rules would fail on the missing table), then run this file,
-- then rollback/32 if needed.

drop table if exists public.monthly_close_account_rule_versions;
