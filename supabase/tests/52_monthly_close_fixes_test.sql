-- SQL 30 (monthly close, final review fixes): goals.annual_since (column, back-fill, trigger) and
-- materialize_recurring_v1 skipping rules of archived accounts (same signature, security, grants).
-- DISPOSABLE local database only. Uses its own family F530 and leaves the database without its rows.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- Test 43 re-applied 22 + 23b (materialize_recurring_v1 went back to the 23b body): apply 30 again, twice
-- (idempotency), as a deploy would after 29.
\ir ../sql/30_monthly_close_fixes.sql
\ir ../sql/30_monthly_close_fixes.sql

-- ============================================================================ schema and privileges
do $$
declare
  v_fn regprocedure := 'public.materialize_recurring_v1(date, uuid)'::regprocedure;
begin
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'goals'
                  and column_name = 'annual_since' and data_type = 'date' and is_nullable = 'YES'), 'annual_since';
  assert exists (select 1 from pg_trigger where tgname = 'goals_annual_since_trg'
                  and tgrelid = 'public.goals'::regclass and not tgisinternal), 'trigger';
  assert (select prosecdef from pg_proc where oid = v_fn), 'materialize_recurring_v1 must stay security definer';
  assert (select proconfig from pg_proc where oid = v_fn) = array['search_path=pg_catalog, public'], 'search_path';
  assert not has_function_privilege('anon', v_fn, 'execute'), 'anon can execute';
  assert not has_function_privilege('authenticated', v_fn, 'execute'), 'authenticated can execute';
  assert has_function_privilege('service_role', v_fn, 'execute'), 'service_role cannot execute';
  assert not exists (select 1 from pg_proc where oid = v_fn
                      and exists (select 1 from aclexplode(proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')),
    'PUBLIC can execute';
  assert not has_function_privilege('anon', 'public.goals_annual_since_v1()'::regprocedure, 'execute'), 'trigger fn: anon';
  raise notice 'ok   30: annual_since + trigger exist; materialize_recurring_v1 security definer, search_path, grants';
end $$;

-- ============================================================================ fixtures (family F530)
insert into auth.users (id, email, raw_app_meta_data) values
  ('53000000-0000-0000-0000-000000000001', 'owner530@example.test', '{}');
insert into public.families (id, name) values ('f5300000-0000-0000-0000-000000000530', 'F530 SQL 30');
insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a5300000-0000-0000-0000-000000000001', 'f5300000-0000-0000-0000-000000000530', '53000000-0000-0000-0000-000000000001', 'Dono', 'owner', 'human');
insert into public.bank_accounts (id, family_id, name, balance, archived_at) values
  ('b5300000-0000-0000-0000-0000000000a1', 'f5300000-0000-0000-0000-000000000530', 'Ativa 530', 0, null),
  ('b5300000-0000-0000-0000-0000000000a2', 'f5300000-0000-0000-0000-000000000530', 'Arquivada 530', 0, now());

-- ============================================================================ annual_since back-fill
-- Rows as they are before 30 (trigger off): an annual goal without date, one with a date, a normal one.
alter table public.goals disable trigger goals_annual_since_trg;
insert into public.goals (id, user_id, bank_account_id, name, target_amount, current_amount, is_annual, annual_since) values
  ('95300000-0000-0000-0000-000000000001', '53000000-0000-0000-0000-000000000001', 'b5300000-0000-0000-0000-0000000000a1', 'Seguro', 300, 0, true, null),
  ('95300000-0000-0000-0000-000000000002', '53000000-0000-0000-0000-000000000001', 'b5300000-0000-0000-0000-0000000000a1', 'IUC', 100, 0, true, '2026-01-15'),
  ('95300000-0000-0000-0000-000000000003', '53000000-0000-0000-0000-000000000001', 'b5300000-0000-0000-0000-0000000000a1', 'Férias', 900, 0, false, null);
alter table public.goals enable trigger goals_annual_since_trg;
\ir ../sql/30_monthly_close_fixes.sql
do $$
begin
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000001') = current_date, 'annual without date -> today';
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000002') = date '2026-01-15', 'existing date kept';
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000003') is null, 'not annual stays null';
  raise notice 'ok   30: back-fill sets current_date only on annual goals without a date';
end $$;

-- ============================================================================ trigger
update public.goals set is_annual = true where id = '95300000-0000-0000-0000-000000000003';
update public.goals set is_annual = false where id = '95300000-0000-0000-0000-000000000002';
update public.goals set deadline = '2027-09-30' where id = '95300000-0000-0000-0000-000000000001';
insert into public.goals (id, user_id, bank_account_id, name, target_amount, current_amount, is_annual, annual_since) values
  ('95300000-0000-0000-0000-000000000004', '53000000-0000-0000-0000-000000000001', 'b5300000-0000-0000-0000-0000000000a1', 'Inspeção', 50, 0, true, null),
  ('95300000-0000-0000-0000-000000000005', '53000000-0000-0000-0000-000000000001', 'b5300000-0000-0000-0000-0000000000a1', 'Revisão', 50, 0, true, '2025-06-01');
update public.goals set is_annual = true where id = '95300000-0000-0000-0000-000000000005';
do $$
begin
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000003') = current_date, 'false -> true sets today';
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000002') is null, 'true -> false clears';
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000001') = current_date, 'deadline update keeps it';
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000004') = current_date, 'insert annual -> today';
  assert (select annual_since from public.goals where id = '95300000-0000-0000-0000-000000000005') = date '2025-06-01', 'explicit date kept';
  raise notice 'ok   30: trigger keeps annual_since when is_annual changes (and only then)';
end $$;

-- ============================================================================ materialize_recurring_v1 and archived accounts
insert into public.recurring_transactions (id, family_id, bank_account_id, assigned_to, amount, category_id,
                                           frequency, next_execution_date, anchor_day, description, created_by) values
  ('c5300000-0000-0000-0000-000000000001', 'f5300000-0000-0000-0000-000000000530', 'b5300000-0000-0000-0000-0000000000a1',
   'a5300000-0000-0000-0000-000000000001', 10, null, 'monthly', '2026-01-05', 5, 'Ginásio', '53000000-0000-0000-0000-000000000001'),
  ('c5300000-0000-0000-0000-000000000002', 'f5300000-0000-0000-0000-000000000530', 'b5300000-0000-0000-0000-0000000000a2',
   'a5300000-0000-0000-0000-000000000001', 20, null, 'monthly', '2026-01-05', 5, 'Netflix', '53000000-0000-0000-0000-000000000001');

do $$
declare v_created integer;
begin
  v_created := public.materialize_recurring_v1('2026-03-10', 'f5300000-0000-0000-0000-000000000530');
  assert v_created = 3, format('active account: 3 occurrences, got %s', v_created);
  assert (select count(*) from public.transactions where recurring_id = 'c5300000-0000-0000-0000-000000000002') = 0,
    'archived account materialized rows';
  assert (select next_execution_date from public.recurring_transactions where id = 'c5300000-0000-0000-0000-000000000002') = date '2026-01-05',
    'archived rule advanced';
  assert (select balance from public.bank_accounts where id = 'b5300000-0000-0000-0000-0000000000a2') = 0, 'archived balance changed';
  assert (select next_execution_date from public.recurring_transactions where id = 'c5300000-0000-0000-0000-000000000001') = date '2026-04-05',
    'active rule did not advance';
  assert (select balance from public.bank_accounts where id = 'b5300000-0000-0000-0000-0000000000a1') = -30, 'active balance';
  -- Run for every family (the cron's call): still nothing for the archived rule.
  perform public.materialize_recurring_v1('2026-03-10');
  assert (select count(*) from public.transactions where recurring_id = 'c5300000-0000-0000-0000-000000000002') = 0,
    'archived account materialized rows (all families)';
  raise notice 'ok   30: a rule of an archived account materializes nothing and keeps its date; the active one runs';
end $$;

-- Unarchived: the overdue occurrences are created on the next run.
update public.bank_accounts set archived_at = null where id = 'b5300000-0000-0000-0000-0000000000a2';
do $$
begin
  assert public.materialize_recurring_v1('2026-03-10', 'f5300000-0000-0000-0000-000000000530') = 3, 'unarchived: 3 overdue';
  raise notice 'ok   30: once unarchived, the rule catches up';
end $$;

-- ============================================================================ clean up
delete from public.transactions where family_id = 'f5300000-0000-0000-0000-000000000530';
delete from public.recurring_transactions where family_id = 'f5300000-0000-0000-0000-000000000530';
delete from public.goals where bank_account_id in (select id from public.bank_accounts where family_id = 'f5300000-0000-0000-0000-000000000530');
delete from public.bank_accounts where family_id = 'f5300000-0000-0000-0000-000000000530';
delete from public.family_members where family_id = 'f5300000-0000-0000-0000-000000000530';
delete from public.families where id = 'f5300000-0000-0000-0000-000000000530';
delete from auth.users where id = '53000000-0000-0000-0000-000000000001';

\echo 52_monthly_close_fixes_test: all assertions passed
