-- SQL 27 (T701): monthly close schema, owner accounts, reference month back-fill.
-- DISPOSABLE local database only. Needs the fixtures of 10_finance_rpc_test.sql (family F1, user
-- 1111…, member a1…01) and 27 applied. Leaves the database with its own rows removed.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ============================================================================ schema
do $$
declare t text;
begin
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bank_accounts'
                  and column_name = 'owner_member_id' and data_type = 'uuid' and is_nullable = 'YES'), 'owner_member_id';
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bank_accounts'
                  and column_name = 'archived_at' and data_type = 'timestamp with time zone' and is_nullable = 'YES'), 'archived_at';
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'transactions'
                  and column_name = 'reference_month' and data_type = 'date' and is_nullable = 'YES'), 'reference_month';
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'goals'
                  and column_name = 'is_annual' and data_type = 'boolean' and is_nullable = 'NO'), 'is_annual';
  foreach t in array array['monthly_close_settings', 'monthly_close_account_rules', 'monthly_close_goal_rules',
                           'monthly_close_events', 'monthly_closes', 'monthly_close_lines'] loop
    assert to_regclass('public.' || t) is not null, t || ' missing';
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), t || ': RLS not enabled';
    assert not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t), t || ': has a policy';
  end loop;
  assert exists (select 1 from pg_indexes where indexname = 'monthly_closes_confirmed_uidx'), 'partial unique index';
  raise notice 'ok   27: columns and 6 tables exist, RLS enabled, 0 policies';
end $$;

-- ============================================================================ reference month back-fill
insert into public.bank_accounts (id, family_id, name, balance, owner_member_id) values
  ('b9000000-0000-0000-0000-0000000000a1', 'f1000000-0000-0000-0000-000000000001', 'Conta T701', 0, 'a1000000-0000-0000-0000-000000000001');

insert into public.transactions (id, family_id, bank_account_id, created_by, amount, type, description, date) values
  ('d9000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', 'b9000000-0000-0000-0000-0000000000a1',
   '11111111-1111-1111-1111-111111111111', 100, 'income', 't701', '2026-11-27'),
  ('d9000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001', 'b9000000-0000-0000-0000-0000000000a1',
   '11111111-1111-1111-1111-111111111111', 100, 'income', 't701', '2026-12-01'),
  ('d9000000-0000-0000-0000-000000000003', 'f1000000-0000-0000-0000-000000000001', 'b9000000-0000-0000-0000-0000000000a1',
   '11111111-1111-1111-1111-111111111111', 100, 'income', 't701', '2026-12-19'),
  ('d9000000-0000-0000-0000-000000000004', 'f1000000-0000-0000-0000-000000000001', 'b9000000-0000-0000-0000-0000000000a1',
   '11111111-1111-1111-1111-111111111111', 100, 'income', 't701', '2026-12-20'),
  ('d9000000-0000-0000-0000-000000000005', 'f1000000-0000-0000-0000-000000000001', 'b9000000-0000-0000-0000-0000000000a1',
   '11111111-1111-1111-1111-111111111111', 30, 'expense', 't701', '2026-11-27');

-- Re-apply 27 (idempotent): it back-fills the incomes inserted above.
\ir ../sql/27_monthly_close_schema.sql

do $$
begin
  assert (select reference_month from public.transactions where id = 'd9000000-0000-0000-0000-000000000001') = date '2026-12-01', '27/11 -> 01/12';
  assert (select reference_month from public.transactions where id = 'd9000000-0000-0000-0000-000000000002') = date '2026-12-01', '01/12 -> 01/12';
  assert (select reference_month from public.transactions where id = 'd9000000-0000-0000-0000-000000000003') = date '2026-12-01', '19/12 -> 01/12';
  assert (select reference_month from public.transactions where id = 'd9000000-0000-0000-0000-000000000004') = date '2027-01-01', '20/12 -> 01/01';
  assert (select reference_month from public.transactions where id = 'd9000000-0000-0000-0000-000000000005') is null, 'expense must stay null';
  raise notice 'ok   27: reference_month back-fill (27/11 and 01/12 -> 2026-12-01, day 20 -> next month), expense stays null';
end $$;

do $$
begin
  begin
    update public.transactions set reference_month = '2026-12-15' where id = 'd9000000-0000-0000-0000-000000000001';
    assert false, 'reference_month with day <> 1 accepted';
  exception when check_violation then null;
  end;
  raise notice 'ok   27: reference_month must be the first day of a month';
end $$;

-- ============================================================================ closes
do $$
declare v_f uuid := 'f1000000-0000-0000-0000-000000000001'; v_id uuid;
begin
  insert into public.monthly_closes (family_id, month, created_by) values (v_f, '2026-12-01', '11111111-1111-1111-1111-111111111111');
  begin
    insert into public.monthly_closes (family_id, month, created_by) values (v_f, '2026-12-01', '11111111-1111-1111-1111-111111111111');
    assert false, 'second confirmed close accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into public.monthly_closes (family_id, month, created_by) values (v_f, '2026-12-15', '11111111-1111-1111-1111-111111111111');
    assert false, 'month with day <> 1 accepted';
  exception when check_violation then null;
  end;
  -- Voided one plus a new confirmed one is allowed.
  update public.monthly_closes set status = 'voided', voided_at = now(), voided_by = '11111111-1111-1111-1111-111111111111'
   where family_id = v_f and month = '2026-12-01';
  insert into public.monthly_closes (family_id, month, created_by) values (v_f, '2026-12-01', '11111111-1111-1111-1111-111111111111')
  returning id into v_id;
  assert (select count(*) from public.monthly_closes where family_id = v_f and month = '2026-12-01') = 2, 'voided + confirmed';
  insert into public.monthly_close_lines (close_id, position, kind, label, final_amount) values (v_id, 1, 'income', 't701', 10);
  begin
    insert into public.monthly_close_lines (close_id, position, kind, label, final_amount) values (v_id, 2, 'bogus', 't701', 10);
    assert false, 'bad kind accepted';
  exception when check_violation then null;
  end;
  delete from public.monthly_closes where id = v_id;
  assert not exists (select 1 from public.monthly_close_lines where close_id = v_id), 'lines must cascade';
  raise notice 'ok   27: one confirmed close per (family, month); voided + confirmed allowed; lines cascade';
end $$;

-- ============================================================================ owner account + deny-all
do $$
begin
  assert (select owner_member_id from public.bank_accounts where id = 'b9000000-0000-0000-0000-0000000000a1') = 'a1000000-0000-0000-0000-000000000001';
  insert into public.monthly_close_account_rules (bank_account_id, family_id, fixed_amount)
  values ('b9000000-0000-0000-0000-0000000000a1', 'f1000000-0000-0000-0000-000000000001', 150);
  begin
    update public.monthly_close_account_rules set fixed_amount = -1;
    assert false, 'negative fixed amount accepted';
  exception when check_violation then null;
  end;
  set local role authenticated;
  assert (select count(*) from public.monthly_close_account_rules) = 0, 'authenticated reads rules';
  reset role;
  raise notice 'ok   27: owner_member_id set, fixed_amount >= 0, authenticated reads 0 rows';
end $$;

-- ============================================================================ clean up
delete from public.monthly_closes where family_id = 'f1000000-0000-0000-0000-000000000001';
delete from public.monthly_close_account_rules where bank_account_id = 'b9000000-0000-0000-0000-0000000000a1';
delete from public.transactions where description = 't701';
delete from public.bank_accounts where id = 'b9000000-0000-0000-0000-0000000000a1';

\echo 49_monthly_close_schema_test: all assertions passed
