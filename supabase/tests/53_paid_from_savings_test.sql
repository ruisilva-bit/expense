-- SQL 31: transactions.paid_from_savings (column, deny-all back-fill table) and the back-fill of the
-- categories 'Terreno 🏡' / 'Manutenção Carro' (expenses only, goal movements untouched, once per family).
-- DISPOSABLE local database only. Uses its own families F531/F532 and leaves the database without their rows.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ============================================================================ schema and privileges
do $$
begin
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'transactions'
                  and column_name = 'paid_from_savings' and data_type = 'boolean' and is_nullable = 'NO'
                  and column_default = 'false'), 'paid_from_savings boolean not null default false';
  assert (select relrowsecurity from pg_class where oid = 'public.paid_from_savings_backfill'::regclass), 'backup table RLS';
  assert not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'paid_from_savings_backfill'), 'no policy';
  assert not has_table_privilege('anon', 'public.paid_from_savings_backfill', 'select'), 'anon can read backup';
  assert not has_table_privilege('authenticated', 'public.paid_from_savings_backfill', 'select'), 'authenticated can read backup';
  raise notice 'ok   31: paid_from_savings column; backup table deny-all';
end $$;

-- ============================================================================ fixtures (families F531, F532)
insert into auth.users (id, email, raw_app_meta_data) values
  ('53100000-0000-0000-0000-000000000001', 'owner531@example.test', '{}');
insert into public.families (id, name) values
  ('f5310000-0000-0000-0000-000000000531', 'F531 SQL 31'),
  ('f5320000-0000-0000-0000-000000000532', 'F532 SQL 31 (sem categorias)');
insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a5310000-0000-0000-0000-000000000001', 'f5310000-0000-0000-0000-000000000531', '53100000-0000-0000-0000-000000000001', 'Dono', 'owner', 'human');
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b5310000-0000-0000-0000-0000000000a1', 'f5310000-0000-0000-0000-000000000531', 'Conjunta 531', 1000),
  ('b5320000-0000-0000-0000-0000000000a1', 'f5320000-0000-0000-0000-000000000532', 'Conta 532', 0);
insert into public.categories (id, family_id, name, type) values
  ('c5310000-0000-0000-0000-000000000001', 'f5310000-0000-0000-0000-000000000531', 'Terreno 🏡', 'expense'),
  ('c5310000-0000-0000-0000-000000000002', 'f5310000-0000-0000-0000-000000000531', 'Manutenção Carro', 'expense'),
  ('c5310000-0000-0000-0000-000000000003', 'f5310000-0000-0000-0000-000000000531', 'Supermercado', 'expense'),
  ('c5310000-0000-0000-0000-000000000004', 'f5310000-0000-0000-0000-000000000531', 'Terreno', 'expense'),
  ('c5320000-0000-0000-0000-000000000003', 'f5320000-0000-0000-0000-000000000532', 'Supermercado', 'expense'),
  -- same name in another family: flagged by that family's own pass
  ('c5320000-0000-0000-0000-000000000001', 'f5320000-0000-0000-0000-000000000532', 'Manutenção Carro', 'expense');

-- Rows as they are before 31 (paid_from_savings = default false). These families are new, so the
-- migrations pass never processed them: the next \ir is their first back-fill.
insert into public.transactions (id, family_id, bank_account_id, amount, type, category_id, date, goal_id, goal_move_type) values
  ('d5310000-0000-0000-0000-000000000001', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 500, 'expense', 'c5310000-0000-0000-0000-000000000001', '2026-10-05', null, null),
  ('d5310000-0000-0000-0000-000000000002', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 300, 'expense', 'c5310000-0000-0000-0000-000000000001', '2026-11-05', null, null),
  -- goal spend in Terreno: left as it is (already savings-paid through the goal)
  ('d5310000-0000-0000-0000-000000000003', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 200, 'expense', 'c5310000-0000-0000-0000-000000000001', '2026-11-06', '95310000-0000-0000-0000-000000000001', 'spend'),
  ('d5310000-0000-0000-0000-000000000004', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 80, 'expense', 'c5310000-0000-0000-0000-000000000002', '2026-09-01', null, null),
  -- income in a flagged category name: not an expense, untouched
  ('d5310000-0000-0000-0000-000000000005', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 50, 'income', 'c5310000-0000-0000-0000-000000000002', '2026-09-02', null, null),
  -- other categories (including a near-miss name): untouched
  ('d5310000-0000-0000-0000-000000000006', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 40, 'expense', 'c5310000-0000-0000-0000-000000000003', '2026-11-07', null, null),
  ('d5310000-0000-0000-0000-000000000007', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 40, 'expense', 'c5310000-0000-0000-0000-000000000004', '2026-11-07', null, null),
  ('d5320000-0000-0000-0000-000000000001', 'f5320000-0000-0000-0000-000000000532', 'b5320000-0000-0000-0000-0000000000a1', 60, 'expense', 'c5320000-0000-0000-0000-000000000001', '2026-11-08', null, null),
  ('d5320000-0000-0000-0000-000000000002', 'f5320000-0000-0000-0000-000000000532', 'b5320000-0000-0000-0000-0000000000a1', 60, 'expense', 'c5320000-0000-0000-0000-000000000003', '2026-11-08', null, null);

\ir ../sql/31_paid_from_savings.sql

do $$
declare
  v_balance numeric := (select balance from public.bank_accounts where id = 'b5310000-0000-0000-0000-0000000000a1');
begin
  assert (select array_agg(id::text order by id) from public.transactions
           where family_id in ('f5310000-0000-0000-0000-000000000531', 'f5320000-0000-0000-0000-000000000532') and paid_from_savings)
         = array['d5310000-0000-0000-0000-000000000001', 'd5310000-0000-0000-0000-000000000002',
                 'd5310000-0000-0000-0000-000000000004', 'd5320000-0000-0000-0000-000000000001'],
    'flagged: Terreno/Manutenção expenses only (no goal spend, income, other or near-miss categories)';
  assert (select goal_move_type from public.transactions where id = 'd5310000-0000-0000-0000-000000000003') = 'spend', 'goal spend kept';
  assert not exists (select 1 from public.transactions where id in ('d5310000-0000-0000-0000-000000000001', 'd5310000-0000-0000-0000-000000000004')
                      and (goal_id is not null or goal_move_type is not null)), 'flagged rows not linked to a goal';
  assert v_balance = 1000, 'balances untouched';
  assert (select count(*) from public.paid_from_savings_backfill where family_id = 'f5310000-0000-0000-0000-000000000531' and kind = 'flagged') = 3, '3 recorded in F531';
  assert exists (select 1 from public.paid_from_savings_backfill where family_id = 'f5320000-0000-0000-0000-000000000532' and kind = 'done'), 'F532 done marker';
  raise notice 'ok   31: back-fill flags exactly the Terreno 🏡 / Manutenção Carro expenses (goal movements, incomes, other names untouched)';
end $$;

-- ============================================================================ re-run: nothing re-flagged
-- The user unmarks one row in the app and a new Terreno expense is created; re-applying 31 changes nothing.
update public.transactions set paid_from_savings = false where id = 'd5310000-0000-0000-0000-000000000002';
insert into public.transactions (id, family_id, bank_account_id, amount, type, category_id, date) values
  ('d5310000-0000-0000-0000-000000000008', 'f5310000-0000-0000-0000-000000000531', 'b5310000-0000-0000-0000-0000000000a1', 90, 'expense', 'c5310000-0000-0000-0000-000000000001', '2026-12-01');
\ir ../sql/31_paid_from_savings.sql
do $$
begin
  assert not (select paid_from_savings from public.transactions where id = 'd5310000-0000-0000-0000-000000000002'), 'unmarked row stays unmarked';
  assert not (select paid_from_savings from public.transactions where id = 'd5310000-0000-0000-0000-000000000008'), 'new row not flagged by a re-run';
  assert (select count(*) from public.paid_from_savings_backfill where family_id = 'f5310000-0000-0000-0000-000000000531' and kind = 'flagged') = 3, 'still 3 recorded';
  raise notice 'ok   31: re-run is a no-op per family (unmarked rows stay unmarked, new rows untouched)';
end $$;

-- ============================================================================ cleanup
delete from public.paid_from_savings_backfill
 where family_id in ('f5310000-0000-0000-0000-000000000531', 'f5320000-0000-0000-0000-000000000532');
delete from public.transactions where family_id in ('f5310000-0000-0000-0000-000000000531', 'f5320000-0000-0000-0000-000000000532');
delete from public.categories where family_id in ('f5310000-0000-0000-0000-000000000531', 'f5320000-0000-0000-0000-000000000532');
delete from public.bank_accounts where family_id in ('f5310000-0000-0000-0000-000000000531', 'f5320000-0000-0000-0000-000000000532');
delete from public.family_members where family_id = 'f5310000-0000-0000-0000-000000000531';
delete from public.families where id in ('f5310000-0000-0000-0000-000000000531', 'f5320000-0000-0000-0000-000000000532');
delete from auth.users where id = '53100000-0000-0000-0000-000000000001';
\echo 53_paid_from_savings_test: all assertions passed
