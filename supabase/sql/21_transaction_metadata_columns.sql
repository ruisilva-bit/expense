-- SQL 21 (T401): real columns for the metadata that transactions keep today as text tags in
-- `description`, plus indexes, an idempotent backfill and a read-only duplicates report.
--
-- PART A ONLY (this file): columns + checks + indexes + backfill. The RPC functions of SQL 17-20
-- are NOT touched here. Making them (and the API routes) write the columns is T402; if that needs
-- SQL it goes in its own file (e.g. 21b_transaction_metadata_rpc.sql), applied after this one.
--
-- Columns (all NULL, no NOT NULL, NO foreign keys in this phase - decide FKs after CP3):
--   goal_id uuid                       <- [goal:<uuid>]                         (src/lib/goal-moves.ts)
--   goal_move_type text                <- [goal-move:allocate|release|spend]
--   transfer_id uuid                   <- [transfer:<uuid>] / [transfer:<uuid>:source|dest]
--   transfer_side text                 <-   side of the tag; stays NULL for legacy tags without side
--   loan_id uuid                       <- [loan:<uuid>]                         (src/server/transactions/payload.ts)
--   recurring_id uuid                  <- [recurring:<uuid>:<YYYY-MM-DD>]       (api/recurring-transactions/route.ts)
--   recurring_occurrence_date date     <-   the date of that tag
-- The tags in `description` are NOT removed or changed. [members:...] is out of scope.
--
-- The regexes are the ones the code uses (same tag names, case-SENSITIVE like the JS regexes, UUID
-- hex digits in either case), made a little stricter on the UUID shape so that the uuid cast can
-- never fail; when several tags of one kind exist the FIRST one wins (as String.match does).
--
-- Idempotent: every UPDATE only touches rows whose target column is still NULL, so a second run
-- changes 0 rows. Safe to re-run; rows written later by old code (tag only) are picked up by a re-run.
--
-- Prerequisites: CP2 done, SQL 15-20 applied. Run off-peak: the UPDATEs rewrite matching rows of a
-- possibly large table and take a ROW EXCLUSIVE lock; CREATE INDEX (not CONCURRENTLY, so the whole
-- file works in the SQL Editor's single transaction) blocks writes while it builds.
--
-- Rollback: supabase/sql/rollback/21_transaction_metadata_columns.sql

-- ---------------------------------------------------------------------------- 1. columns
alter table public.transactions add column if not exists goal_id uuid;
alter table public.transactions add column if not exists goal_move_type text;
alter table public.transactions add column if not exists transfer_id uuid;
alter table public.transactions add column if not exists transfer_side text;
alter table public.transactions add column if not exists loan_id uuid;
alter table public.transactions add column if not exists recurring_id uuid;
alter table public.transactions add column if not exists recurring_occurrence_date date;

-- ---------------------------------------------------------------------------- 2. light checks
-- Added NOT VALID, then validated separately (validation only takes a SHARE UPDATE EXCLUSIVE lock).
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.transactions'::regclass and conname = 'transactions_goal_move_type_check') then
    alter table public.transactions
      add constraint transactions_goal_move_type_check
      check (goal_move_type is null or goal_move_type in ('allocate', 'release', 'spend')) not valid;
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.transactions'::regclass and conname = 'transactions_transfer_side_check') then
    alter table public.transactions
      add constraint transactions_transfer_side_check
      check (transfer_side is null or transfer_side in ('source', 'dest')) not valid;
  end if;
end $$;

alter table public.transactions validate constraint transactions_goal_move_type_check;
alter table public.transactions validate constraint transactions_transfer_side_check;

-- ---------------------------------------------------------------------------- 3. backfill
-- Helper (dropped at the end): a tag date that is not a real calendar date (e.g. 2026-02-30)
-- yields NULL instead of aborting the whole file.
create or replace function public._t401_safe_date(p text) returns date
language plpgsql immutable as $$
begin
  return p::date;
exception when others then
  return null;
end $$;

-- goal_id: [goal:<uuid>]
update public.transactions
   set goal_id = ((regexp_match(description, '\[goal:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]'))[1])::uuid
 where goal_id is null
   and description ~ '\[goal:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\]';

-- goal_move_type: [goal-move:allocate|release|spend]
update public.transactions
   set goal_move_type = (regexp_match(description, '\[goal-move:(allocate|release|spend)\]'))[1]
 where goal_move_type is null
   and description ~ '\[goal-move:(allocate|release|spend)\]';

-- transfer_id: [transfer:<uuid>] with or without ":source" / ":dest"
update public.transactions
   set transfer_id = ((regexp_match(description, '\[transfer:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?::(?:source|dest))?\]'))[1])::uuid
 where transfer_id is null
   and description ~ '\[transfer:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?::(?:source|dest))?\]';

-- transfer_side: only when the tag has one (legacy [transfer:<uuid>] keeps NULL)
update public.transactions
   set transfer_side = (regexp_match(description, '\[transfer:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:(source|dest)\]'))[1]
 where transfer_side is null
   and description ~ '\[transfer:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:(source|dest)\]';

-- loan_id: [loan:<uuid>]
update public.transactions
   set loan_id = ((regexp_match(description, '\[loan:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]'))[1])::uuid
 where loan_id is null
   and description ~ '\[loan:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\]';

-- recurring_id + recurring_occurrence_date: [recurring:<uuid>:<YYYY-MM-DD>]
-- The id is only filled when the date is a valid date too, so the pair is always consistent.
update public.transactions
   set recurring_id = ((regexp_match(description, '\[recurring:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):(\d{4}-\d{2}-\d{2})\]'))[1])::uuid
 where recurring_id is null
   and description ~ '\[recurring:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:\d{4}-\d{2}-\d{2}\]'
   and public._t401_safe_date((regexp_match(description, '\[recurring:[0-9a-fA-F-]{36}:(\d{4}-\d{2}-\d{2})\]'))[1]) is not null;

update public.transactions
   set recurring_occurrence_date = public._t401_safe_date((regexp_match(description, '\[recurring:[0-9a-fA-F-]{36}:(\d{4}-\d{2}-\d{2})\]'))[1])
 where recurring_occurrence_date is null
   and recurring_id is not null
   and description ~ '\[recurring:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:\d{4}-\d{2}-\d{2}\]'
   and public._t401_safe_date((regexp_match(description, '\[recurring:[0-9a-fA-F-]{36}:(\d{4}-\d{2}-\d{2})\]'))[1]) is not null;

drop function public._t401_safe_date(text);

-- ---------------------------------------------------------------------------- 4. indexes
-- NOT unique here: the unique index on (recurring_id, recurring_occurrence_date) is T404, after
-- the duplicates reported below are resolved by a human.
create index if not exists transactions_transfer_id_idx on public.transactions (transfer_id);
create index if not exists transactions_goal_id_idx on public.transactions (goal_id);
create index if not exists transactions_loan_id_idx on public.transactions (loan_id);
create index if not exists transactions_recurring_idx on public.transactions (recurring_id, recurring_occurrence_date);

-- ---------------------------------------------------------------------------- 5. reports (read-only, for CP3)
-- Nothing below is executed by this file. Run each by hand in staging/production.
--
-- 5a. Recurring duplicates: same occurrence materialised more than once. DELETES NOTHING; a human
--     decides which row to keep before T404 creates the unique index.
--
--   select recurring_id, recurring_occurrence_date, count(*) as copies,
--          array_agg(id order by created_at, id) as transaction_ids,
--          array_agg(bank_account_id order by created_at, id) as account_ids
--     from public.transactions
--    where recurring_id is not null
--    group by recurring_id, recurring_occurrence_date
--   having count(*) > 1
--    order by recurring_occurrence_date desc, recurring_id;
--
-- 5b. Coverage: rows that still have the tag but a NULL column. Every row must be 0 after the
--     backfill (rows with a malformed tag, e.g. an impossible date, are the only legitimate exceptions).
--
--   select
--     count(*) filter (where description ~ '\[goal:[0-9a-fA-F-]{36}\]'                         and goal_id is null)        as goal_id_missing,
--     count(*) filter (where description ~ '\[goal-move:(allocate|release|spend)\]'            and goal_move_type is null) as goal_move_type_missing,
--     count(*) filter (where description ~ '\[transfer:[0-9a-fA-F-]{36}(:(source|dest))?\]'    and transfer_id is null)    as transfer_id_missing,
--     count(*) filter (where description ~ '\[transfer:[0-9a-fA-F-]{36}:(source|dest)\]'       and transfer_side is null)  as transfer_side_missing,
--     count(*) filter (where description ~ '\[loan:[0-9a-fA-F-]{36}\]'                         and loan_id is null)        as loan_id_missing,
--     count(*) filter (where description ~ '\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]'  and recurring_id is null)   as recurring_id_missing,
--     count(*) filter (where description ~ '\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]'  and recurring_occurrence_date is null) as recurring_date_missing
--   from public.transactions;
--
-- 5c. Compare counts (tag vs column), e.g. for goals:
--   select count(*) filter (where description like '%[goal:%') as tagged,
--          count(*) filter (where goal_id is not null)        as with_column
--     from public.transactions;
