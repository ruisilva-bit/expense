-- Rollback of SQL 26 (T604). Idempotent. Run BEFORE rolling back SQL 21 (the function reads its columns).
-- Without the function the T604 code falls back to the old row-based totals (PGRST202), so reverting the
-- code first is not required.

drop function if exists public.dashboard_totals_v1(uuid, uuid[], date, date, text[]);

notify pgrst, 'reload schema';
