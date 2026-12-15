-- Rollback of SQL 25 (T602). Idempotent. Run BEFORE rolling back SQL 21 (the function reads its columns).
-- Drops category_spend_v1 and category_budgets (the budgets are lost). Revert the T602/T603 code first:
-- /api/budgets and the dashboard would answer 503/empty without the table.

drop function if exists public.category_spend_v1(uuid, date, date, uuid[]);
drop table if exists public.category_budgets;

notify pgrst, 'reload schema';
