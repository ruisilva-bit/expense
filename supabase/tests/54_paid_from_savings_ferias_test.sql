-- SQL 32: back-fill of the category 'Férias 🏖️✈️' as paid from savings (expenses only, once per family).
-- DISPOSABLE local database only. Uses its own families F541/F542 and removes their rows at the end.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

insert into auth.users (id, email, raw_app_meta_data) values
  ('54100000-0000-0000-0000-000000000001', 'owner541@example.test', '{}');
insert into public.families (id, name) values
  ('f5410000-0000-0000-0000-000000000541', 'F541 SQL 32'),
  ('f5420000-0000-0000-0000-000000000542', 'F542 SQL 32 (sem Férias)');
insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a5410000-0000-0000-0000-000000000001', 'f5410000-0000-0000-0000-000000000541', '54100000-0000-0000-0000-000000000001', 'Dono', 'owner', 'human');
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b5410000-0000-0000-0000-0000000000a1', 'f5410000-0000-0000-0000-000000000541', 'Conjunta 541', 1000),
  ('b5420000-0000-0000-0000-0000000000a1', 'f5420000-0000-0000-0000-000000000542', 'Conta 542', 0);
insert into public.categories (id, family_id, name, type) values
  ('c5410000-0000-0000-0000-000000000001', 'f5410000-0000-0000-0000-000000000541', 'Férias 🏖️✈️', 'expense'),
  ('c5410000-0000-0000-0000-000000000002', 'f5410000-0000-0000-0000-000000000541', 'Férias', 'expense'),
  ('c5420000-0000-0000-0000-000000000003', 'f5420000-0000-0000-0000-000000000542', 'Supermercado', 'expense');

insert into public.transactions (id, family_id, bank_account_id, amount, type, category_id, date, goal_id, goal_move_type, paid_from_savings) values
  ('d5410000-0000-0000-0000-000000000001', 'f5410000-0000-0000-0000-000000000541', 'b5410000-0000-0000-0000-0000000000a1', 500, 'expense', 'c5410000-0000-0000-0000-000000000001', '2026-07-05', null, null, false),
  ('d5410000-0000-0000-0000-000000000002', 'f5410000-0000-0000-0000-000000000541', 'b5410000-0000-0000-0000-0000000000a1', 300, 'expense', 'c5410000-0000-0000-0000-000000000001', '2026-08-05', null, null, false),
  -- goal spend: untouched
  ('d5410000-0000-0000-0000-000000000003', 'f5410000-0000-0000-0000-000000000541', 'b5410000-0000-0000-0000-0000000000a1', 200, 'expense', 'c5410000-0000-0000-0000-000000000001', '2026-08-06', '95410000-0000-0000-0000-000000000001', 'spend', false),
  -- income: untouched
  ('d5410000-0000-0000-0000-000000000004', 'f5410000-0000-0000-0000-000000000541', 'b5410000-0000-0000-0000-0000000000a1', 50, 'income', 'c5410000-0000-0000-0000-000000000001', '2026-08-07', null, null, false),
  -- already flagged (e.g. by hand): stays flagged, not recorded
  ('d5410000-0000-0000-0000-000000000005', 'f5410000-0000-0000-0000-000000000541', 'b5410000-0000-0000-0000-0000000000a1', 70, 'expense', 'c5410000-0000-0000-0000-000000000001', '2026-08-08', null, null, true),
  -- near-miss category name: untouched
  ('d5410000-0000-0000-0000-000000000006', 'f5410000-0000-0000-0000-000000000541', 'b5410000-0000-0000-0000-0000000000a1', 40, 'expense', 'c5410000-0000-0000-0000-000000000002', '2026-08-09', null, null, false),
  ('d5420000-0000-0000-0000-000000000001', 'f5420000-0000-0000-0000-000000000542', 'b5420000-0000-0000-0000-0000000000a1', 60, 'expense', 'c5420000-0000-0000-0000-000000000003', '2026-08-09', null, null, false);

\ir ../sql/32_paid_from_savings_ferias.sql

do $$
begin
  assert (select array_agg(id::text order by id) from public.transactions
           where family_id in ('f5410000-0000-0000-0000-000000000541', 'f5420000-0000-0000-0000-000000000542') and paid_from_savings)
         = array['d5410000-0000-0000-0000-000000000001', 'd5410000-0000-0000-0000-000000000002', 'd5410000-0000-0000-0000-000000000005'],
    'flagged: only Férias 🏖️✈️ expenses (no goal spend, income, near-miss, other family)';
  assert (select count(*) from public.paid_from_savings_backfill
           where family_id = 'f5410000-0000-0000-0000-000000000541' and kind = 'flagged' and category_name = 'Férias 🏖️✈️') = 2,
    '2 recorded (already-flagged row not recorded)';
  assert exists (select 1 from public.paid_from_savings_backfill where kind = 'done'
                  and transaction_id = md5('sql32:f5410000-0000-0000-0000-000000000541')::uuid), 'F541 marker';
  assert (select count(*) from public.paid_from_savings_backfill where family_id = 'f5420000-0000-0000-0000-000000000542') = 1
     and exists (select 1 from public.paid_from_savings_backfill where kind = 'done'
                  and transaction_id = md5('sql32:f5420000-0000-0000-0000-000000000542')::uuid), 'F542 only the marker';
  assert (select balance from public.bank_accounts where id = 'b5410000-0000-0000-0000-0000000000a1') = 1000, 'balances untouched';
  raise notice 'ok   32: back-fill flags exactly the Férias 🏖️✈️ expenses; family without the category gets only the marker';
end $$;

-- the user unmarks one row and a new Férias expense is created; re-applying 32 changes nothing
update public.transactions set paid_from_savings = false where id = 'd5410000-0000-0000-0000-000000000002';
insert into public.transactions (id, family_id, bank_account_id, amount, type, category_id, date) values
  ('d5410000-0000-0000-0000-000000000007', 'f5410000-0000-0000-0000-000000000541', 'b5410000-0000-0000-0000-0000000000a1', 90, 'expense', 'c5410000-0000-0000-0000-000000000001', '2026-12-01');
\ir ../sql/32_paid_from_savings_ferias.sql
do $$
begin
  assert not (select paid_from_savings from public.transactions where id = 'd5410000-0000-0000-0000-000000000002'), 'unmarked stays unmarked';
  assert not (select paid_from_savings from public.transactions where id = 'd5410000-0000-0000-0000-000000000007'), 'new row not flagged';
  assert (select count(*) from public.paid_from_savings_backfill
           where family_id = 'f5410000-0000-0000-0000-000000000541' and kind = 'flagged') = 2, 'still 2 recorded';
  raise notice 'ok   32: re-run is a no-op per family';
end $$;

delete from public.paid_from_savings_backfill
 where family_id in ('f5410000-0000-0000-0000-000000000541', 'f5420000-0000-0000-0000-000000000542');
delete from public.transactions where family_id in ('f5410000-0000-0000-0000-000000000541', 'f5420000-0000-0000-0000-000000000542');
delete from public.categories where family_id in ('f5410000-0000-0000-0000-000000000541', 'f5420000-0000-0000-0000-000000000542');
delete from public.bank_accounts where family_id in ('f5410000-0000-0000-0000-000000000541', 'f5420000-0000-0000-0000-000000000542');
delete from public.family_members where family_id = 'f5410000-0000-0000-0000-000000000541';
delete from public.families where id in ('f5410000-0000-0000-0000-000000000541', 'f5420000-0000-0000-0000-000000000542');
delete from auth.users where id = '54100000-0000-0000-0000-000000000001';
\echo 54_paid_from_savings_ferias_test: all assertions passed
