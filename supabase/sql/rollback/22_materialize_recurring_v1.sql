-- Rollback of SQL 22 (T404). Idempotent. Run BEFORE rollback/21c (and the older rollbacks).
--
-- Removes materialize_recurring_v1, its helpers and the unique index on
-- (recurring_id, recurring_occurrence_date). recurring_transactions.anchor_day (and its check) STAYS:
-- it is additive, and the T404 code reads/writes it (the T404 code does not call the function, so it
-- keeps working after this rollback). Once T405 calls materialize_recurring_v1, `git revert` T405 first.
-- Without the unique index, duplicate occurrences are again prevented only by the application lookups.

drop function if exists public.materialize_recurring_v1(date, uuid);
drop function if exists public.recurring_occurrence_id_v1(uuid, date, uuid);
drop function if exists public.recurrence_next_occurrence_v1(date, text, integer);
drop function if exists public.recurrence_parse_frequency_v1(text);
drop index if exists public.transactions_recurring_occurrence_uidx;

notify pgrst, 'reload schema';
