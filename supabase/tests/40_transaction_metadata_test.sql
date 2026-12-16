-- SQL 21 (T401) with data: backfill of the metadata columns from the description tags,
-- idempotency, rows without tags staying NULL, malformed tags, the duplicates report and the
-- coverage query. Removes 21, inserts rows with tags (as old code wrote them), re-applies 21.
-- DISPOSABLE local database only. Needs the fixtures of 10_finance_rpc_test.sql.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

\ir ../sql/rollback/21_transaction_metadata_columns.sql

create temp table t401_expect (n text primary key, goal_id uuid, goal_move_type text, transfer_id uuid, transfer_side text,
                               loan_id uuid, recurring_id uuid, recurring_occurrence_date date);

-- helper: one transaction per case, id derived from the case number (d4010000-...-0000000000NN)
create function pg_temp.mk(p_n int, p_desc text) returns void language sql as $$
  insert into public.transactions (id, family_id, bank_account_id, account_id, created_by, user_id,
                                   amount, type, category, description, date)
  values (('d4010000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid,
          'f1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a',
          'b0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111',
          '11111111-1111-1111-1111-111111111111', 1, 'expense', 'T401', p_desc, '2026-02-01')
$$;

select pg_temp.mk(1,  'Goal x [goal:e1000000-0000-0000-0000-000000000001] [goal-move:allocate]');
select pg_temp.mk(2,  '[goal:E1000000-0000-0000-0000-00000000000A] [goal-move:release]');           -- upper-case hex
select pg_temp.mk(3,  'spend [goal:e1000000-0000-0000-0000-000000000003] [goal-move:spend]');
select pg_temp.mk(4,  'Transfer to B [members:a1000000-0000-0000-0000-000000000001] [transfer:70000000-0000-0000-0000-000000000004:source]');
select pg_temp.mk(5,  'Transfer from A [transfer:70000000-0000-0000-0000-000000000004:dest]');
select pg_temp.mk(6,  'legacy transfer [transfer:70000000-0000-0000-0000-000000000006]');             -- no side
select pg_temp.mk(7,  'Loan payment [loan:10000000-0000-0000-0000-000000000007]');
select pg_temp.mk(8,  'Rent [recurring:c0000000-0000-0000-0000-000000000008:2026-01-05]');
select pg_temp.mk(9,  'Rent [members:a1000000-0000-0000-0000-000000000001] [recurring:C0000000-0000-0000-0000-000000000008:2026-02-05]');
select pg_temp.mk(10, 'Plain description');
select pg_temp.mk(11, null);
select pg_temp.mk(12, '');
select pg_temp.mk(13, '[members:a1000000-0000-0000-0000-000000000001]');                             -- members tag only
select pg_temp.mk(14, '[GOAL:e1000000-0000-0000-0000-000000000014] [Goal-Move:allocate] [TRANSFER:70000000-0000-0000-0000-000000000014] [LOAN:10000000-0000-0000-0000-000000000014]'); -- tag names are case-sensitive in the code
select pg_temp.mk(15, 'bad [goal:not-a-uuid-not-a-uuid-not-a-uuid-123] [goal-move:other] [transfer:70000000-0000-0000-0000-000000000015:middle]');
select pg_temp.mk(16, 'bad date [recurring:c0000000-0000-0000-0000-000000000016:2026-02-30]');
select pg_temp.mk(17, 'two goals [goal:e1000000-0000-0000-0000-000000000017] [goal:e1000000-0000-0000-0000-000000000018] [loan:10000000-0000-0000-0000-000000000017]');
select pg_temp.mk(18, 'nothing [recurring:c0000000-0000-0000-0000-000000000018]');                  -- no date: not a recurring tag
select pg_temp.mk(19, 'Rent dup [recurring:c0000000-0000-0000-0000-000000000008:2026-01-05]');       -- duplicate of case 8

insert into t401_expect values
  ('01', 'e1000000-0000-0000-0000-000000000001', 'allocate', null, null, null, null, null),
  ('02', 'e1000000-0000-0000-0000-00000000000a', 'release',  null, null, null, null, null),
  ('03', 'e1000000-0000-0000-0000-000000000003', 'spend',    null, null, null, null, null),
  ('04', null, null, '70000000-0000-0000-0000-000000000004', 'source', null, null, null),
  ('05', null, null, '70000000-0000-0000-0000-000000000004', 'dest',   null, null, null),
  ('06', null, null, '70000000-0000-0000-0000-000000000006', null,     null, null, null),
  ('07', null, null, null, null, '10000000-0000-0000-0000-000000000007', null, null),
  ('08', null, null, null, null, null, 'c0000000-0000-0000-0000-000000000008', '2026-01-05'),
  ('09', null, null, null, null, null, 'c0000000-0000-0000-0000-000000000008', '2026-02-05'),
  ('10', null, null, null, null, null, null, null),
  ('11', null, null, null, null, null, null, null),
  ('12', null, null, null, null, null, null, null),
  ('13', null, null, null, null, null, null, null),
  ('14', null, null, null, null, null, null, null),
  ('15', null, null, null, null, null, null, null),
  ('16', null, null, null, null, null, null, null),
  ('17', 'e1000000-0000-0000-0000-000000000017', null, null, null, '10000000-0000-0000-0000-000000000017', null, null),
  ('18', null, null, null, null, null, null, null),
  ('19', null, null, null, null, null, 'c0000000-0000-0000-0000-000000000008', '2026-01-05');

-- Snapshot of everything that must NOT change (description, amount, ...) and of the whole table.
create temp table t401_before as select id, description, amount, type, date from public.transactions;

\ir ../sql/21_transaction_metadata_columns.sql

-- Compares each case with its expectation (IS NOT DISTINCT FROM, so NULLs must be NULL).
create function pg_temp.mismatches() returns text language sql as $$
  select coalesce(string_agg(e.n, ','), '')
    from t401_expect e
    join public.transactions t on t.id = ('d4010000-0000-0000-0000-0000000000' || e.n)::uuid
   where (t.goal_id, t.goal_move_type, t.transfer_id, t.transfer_side, t.loan_id, t.recurring_id, t.recurring_occurrence_date)
         is distinct from
         (e.goal_id, e.goal_move_type, e.transfer_id, e.transfer_side, e.loan_id, e.recurring_id, e.recurring_occurrence_date)
$$;

do $$
begin
  assert pg_temp.mismatches() = '', 'backfill mismatches in cases: ' || pg_temp.mismatches();
  -- rows of 10_finance_rpc_test.sql that carry tags (goal/transfer/loan) were backfilled as well
  assert (select count(*) from public.transactions where transfer_id is not null) >= 3, 'transfer ids backfilled';
  -- descriptions and amounts untouched (tags are NOT removed)
  assert not exists (select 1 from t401_before b join public.transactions t using (id)
                      where t.description is distinct from b.description or t.amount is distinct from b.amount
                         or t.type is distinct from b.type or t.date is distinct from b.date), 'descriptions untouched';
  assert (select count(*) from public.transactions) = (select count(*) from t401_before), 'no row added or removed';
  -- rows without any (valid) tag stay NULL in all 7 columns
  assert (select count(*) from public.transactions
           where id::text like 'd4010000-%' and description is not distinct from 'Plain description'
             and (goal_id, goal_move_type, transfer_id, transfer_side, loan_id, recurring_id, recurring_occurrence_date)
                 is distinct from (null, null, null, null, null, null, null)) = 0, 'untagged rows stay NULL';
  raise notice 'ok   SQL 21 backfill: goal, goal-move, transfer (with and without side), loan, recurring; malformed/upper-case-name tags stay NULL';
end $$;

-- Idempotency: a second run changes nothing (no row version changes: compare xmin) and 0 rows are updated.
create temp table t401_xmin as select id, xmin::text as x, to_jsonb(t) as j from public.transactions t;
\ir ../sql/21_transaction_metadata_columns.sql
do $$
begin
  assert not exists (select 1 from t401_xmin a join public.transactions t using (id) where t.xmin::text <> a.x),
    'second run rewrote rows (not idempotent)';
  assert not exists (select 1 from t401_xmin a join public.transactions t using (id) where to_jsonb(t) <> a.j),
    'second run changed data';
  assert pg_temp.mismatches() = '', 'still correct after the 2nd run';
  raise notice 'ok   SQL 21 idempotent: 2nd run rewrites 0 rows';
end $$;

-- Rows written later by old code (tag only) are picked up by a re-run; existing values are never overwritten.
select pg_temp.mk(20, 'late [goal:e1000000-0000-0000-0000-000000000020] [goal-move:spend]');
update public.transactions set goal_id = 'e1000000-0000-0000-0000-0000000000ee'
 where id = 'd4010000-0000-0000-0000-000000000001';       -- a column that disagrees with the tag
\ir ../sql/21_transaction_metadata_columns.sql
do $$
begin
  assert (select goal_id from public.transactions where id = 'd4010000-0000-0000-0000-000000000020') = 'e1000000-0000-0000-0000-000000000020', 'late row backfilled';
  assert (select goal_id from public.transactions where id = 'd4010000-0000-0000-0000-000000000001') = 'e1000000-0000-0000-0000-0000000000ee', 'existing column value not overwritten';
  raise notice 'ok   SQL 21 re-run backfills new tag-only rows and never overwrites columns';
end $$;

-- Checks, indexes and the (non-unique) recurring index.
do $$
begin
  assert (select bool_and(convalidated) from pg_constraint where conname in ('transactions_goal_move_type_check', 'transactions_transfer_side_check')), 'checks validated';
  begin
    update public.transactions set goal_move_type = 'bogus' where id = 'd4010000-0000-0000-0000-000000000010';
    assert false, 'goal_move_type check not enforced';
  exception when check_violation then null; end;
  begin
    update public.transactions set transfer_side = 'middle' where id = 'd4010000-0000-0000-0000-000000000010';
    assert false, 'transfer_side check not enforced';
  exception when check_violation then null; end;
  assert to_regclass('public.transactions_transfer_id_idx') is not null;
  assert to_regclass('public.transactions_goal_id_idx') is not null;
  assert to_regclass('public.transactions_loan_id_idx') is not null;
  assert to_regclass('public.transactions_recurring_idx') is not null;
  assert not (select indisunique from pg_index where indexrelid = 'public.transactions_recurring_idx'::regclass), 'recurring index is NOT unique (T404)';
  assert (select count(*) from pg_constraint where conrelid = 'public.transactions'::regclass and contype = 'f'
            and conname ~ 'goal_id|transfer_id|loan_id|recurring') = 0, 'no FK on the new columns';
  raise notice 'ok   SQL 21 checks enforced, 4 indexes created, recurring index not unique, no FK';
end $$;

-- Duplicates report (query of the comment in 5a) and coverage query (5b); nothing is deleted.
do $$
declare v_dup record; v_cov record; v_before bigint := (select count(*) from public.transactions);
begin
  select recurring_id, recurring_occurrence_date, count(*) as copies into v_dup
    from public.transactions where recurring_id is not null
   group by recurring_id, recurring_occurrence_date having count(*) > 1;
  assert v_dup.recurring_id = 'c0000000-0000-0000-0000-000000000008' and v_dup.recurring_occurrence_date = '2026-01-05' and v_dup.copies = 2,
    'duplicates report finds the duplicated occurrence';
  select
    count(*) filter (where description ~ '\[goal:[0-9a-fA-F-]{36}\]' and goal_id is null) as g,
    count(*) filter (where description ~ '\[goal-move:(allocate|release|spend)\]' and goal_move_type is null) as gm,
    count(*) filter (where description ~ '\[transfer:[0-9a-fA-F-]{36}(:(source|dest))?\]' and transfer_id is null) as t,
    count(*) filter (where description ~ '\[transfer:[0-9a-fA-F-]{36}:(source|dest)\]' and transfer_side is null) as ts,
    count(*) filter (where description ~ '\[loan:[0-9a-fA-F-]{36}\]' and loan_id is null) as l,
    count(*) filter (where description ~ '\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]' and recurring_id is null) as r
    into v_cov from public.transactions;
  -- only the impossible date of case 16 is uncovered (case 15 is not a 36-hex tag, so it is not counted)
  assert v_cov.g = 0 and v_cov.gm = 0 and v_cov.t = 0 and v_cov.ts = 0 and v_cov.l = 0 and v_cov.r = 1,
    format('coverage query: %s', v_cov);
  assert (select count(*) from public.transactions) = v_before, 'reports delete nothing';
  raise notice 'ok   SQL 21 duplicates report and coverage query';
end $$;

\echo 40_transaction_metadata_test: all assertions passed
