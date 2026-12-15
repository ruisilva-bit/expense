-- SQL 25 (T602): category_budgets (constraints, RLS deny-all) and category_spend_v1 (what counts as
-- spend, account/date/family scoping, more than 1000 rows, EXECUTE only for service_role).
-- DISPOSABLE local database only. Needs the fixtures of 10_finance_rpc_test.sql (families F1/F2, users,
-- accounts A/B/C in F1, X in F2, categories Food/Mortgage/Salary in F1, Food X in F2) and 25 applied.
-- Leaves the database with its own rows removed.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ============================================================================ schema
do $$
begin
  assert to_regclass('public.category_budgets') is not null, 'table missing';
  assert (select relrowsecurity from pg_class where oid = 'public.category_budgets'::regclass), 'RLS not enabled';
  assert not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'category_budgets'), 'policy on category_budgets';
  assert exists (select 1 from pg_constraint where conrelid = 'public.category_budgets'::regclass and contype = 'u'), 'unique (category_id) missing';
  raise notice 'ok   category_budgets exists, RLS enabled, no policy, unique (category_id)';
end $$;

-- Constraints: amount > 0, one budget per category, cascades with the category.
insert into public.categories (id, family_id, name, type, affects_loan) values
  ('c7000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', 'T602 Casa', 'expense', false),
  ('c7000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001', 'T602 Lazer', 'expense', false),
  ('c7000000-0000-0000-0000-000000000003', 'f1000000-0000-0000-0000-000000000001', 'T602 Temp', 'expense', false);

do $$
begin
  insert into public.category_budgets (family_id, category_id, monthly_amount)
  values ('f1000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001', 250.50);
  begin
    insert into public.category_budgets (family_id, category_id, monthly_amount)
    values ('f1000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000002', 0);
    assert false, 'zero amount accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.category_budgets (family_id, category_id, monthly_amount)
    values ('f1000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001', 10);
    assert false, 'second budget for the same category accepted';
  exception when unique_violation then null;
  end;
  insert into public.category_budgets (family_id, category_id, monthly_amount)
  values ('f1000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000003', 5);
  delete from public.categories where id = 'c7000000-0000-0000-0000-000000000003';
  assert not exists (select 1 from public.category_budgets where category_id = 'c7000000-0000-0000-0000-000000000003'), 'budget not removed with its category';
  raise notice 'ok   amount > 0, unique per category, ON DELETE CASCADE from categories';
end $$;

-- ============================================================================ category_spend_v1 data
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b7000000-0000-0000-0000-0000000000a1', 'f1000000-0000-0000-0000-000000000001', 'Conta T602 A', 0),
  ('b7000000-0000-0000-0000-0000000000a2', 'f1000000-0000-0000-0000-000000000001', 'Conta T602 B', 0),
  ('b7000000-0000-0000-0000-0000000000a3', 'f2000000-0000-0000-0000-000000000002', 'Conta T602 X', 0);

create function pg_temp.tx(p_account uuid, p_family uuid, p_amount numeric, p_type text, p_category uuid,
                           p_date date, p_transfer uuid default null, p_goal_move text default null)
returns void language sql as $$
  insert into public.transactions (family_id, bank_account_id, created_by, amount, type, category_id,
                                   description, date, transfer_id, goal_move_type)
  values (p_family, p_account, '11111111-1111-1111-1111-111111111111', p_amount, p_type::transaction_kind, p_category,
          't602', p_date, p_transfer, p_goal_move)
$$;

do $$
declare
  f1 constant uuid := 'f1000000-0000-0000-0000-000000000001';
  f2 constant uuid := 'f2000000-0000-0000-0000-000000000002';
  a1 constant uuid := 'b7000000-0000-0000-0000-0000000000a1';
  a2 constant uuid := 'b7000000-0000-0000-0000-0000000000a2';
  ax constant uuid := 'b7000000-0000-0000-0000-0000000000a3';
  casa constant uuid := 'c7000000-0000-0000-0000-000000000001';
  lazer constant uuid := 'c7000000-0000-0000-0000-000000000002';
  salary constant uuid := 'c0000000-0000-0000-0000-000000000003';
  v_spent numeric;
  v_rows int;
begin
  -- counted: expenses in the month on a1 (casa 10.10 + 20.20 + 5), a2 (casa 100), lazer 7.77.
  perform pg_temp.tx(a1, f1, 10.10, 'expense', casa, '2026-05-01');
  perform pg_temp.tx(a1, f1, 20.20, 'expense', casa, '2026-05-31');
  perform pg_temp.tx(a1, f1, 5, 'expense', casa, '2026-05-15', null, 'spend');
  perform pg_temp.tx(a2, f1, 100, 'expense', casa, '2026-05-10');
  perform pg_temp.tx(a1, f1, 7.77, 'expense', lazer, '2026-05-02');
  -- not counted: outside the month, income, transfers, goal allocate / release, no category, other family.
  perform pg_temp.tx(a1, f1, 999, 'expense', casa, '2026-04-30');
  perform pg_temp.tx(a1, f1, 999, 'expense', casa, '2026-06-01');
  perform pg_temp.tx(a1, f1, 999, 'income', salary, '2026-05-10');
  perform pg_temp.tx(a1, f1, 999, 'transfer', casa, '2026-05-10', 'e7000000-0000-0000-0000-000000000001');
  perform pg_temp.tx(a1, f1, 999, 'expense', casa, '2026-05-10', 'e7000000-0000-0000-0000-000000000002');
  perform pg_temp.tx(a1, f1, 999, 'transfer', casa, '2026-05-10', null, 'allocate');
  perform pg_temp.tx(a1, f1, 999, 'expense', casa, '2026-05-10', null, 'release');
  perform pg_temp.tx(a1, f1, 999, 'expense', null, '2026-05-10');
  perform pg_temp.tx(ax, f2, 999, 'expense', 'c0000000-0000-0000-0000-0000000000ff', '2026-05-10');

  select spent into v_spent from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', array[a1, a2]) where category_id = casa;
  assert v_spent = 135.30, 'casa (a1 + a2): ' || coalesce(v_spent::text, 'null');
  select spent into v_spent from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', array[a1, a2]) where category_id = lazer;
  assert v_spent = 7.77, 'lazer: ' || coalesce(v_spent::text, 'null');
  select count(*) into v_rows from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', array[a1, a2]);
  assert v_rows = 2, 'only expense categories with spend: ' || v_rows;
  raise notice 'ok   category_spend_v1 counts only expenses (incl. goal spend) in the period, inclusive bounds';

  -- visibility: only the given accounts.
  select spent into v_spent from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', array[a2]) where category_id = casa;
  assert v_spent = 100, 'casa on a2 only: ' || coalesce(v_spent::text, 'null');
  assert not exists (select 1 from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', array[a2]) where category_id = lazer), 'lazer is on a1 only';
  assert not exists (select 1 from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', '{}')), 'empty account list';
  assert not exists (select 1 from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', null)), 'null account list';
  -- an account of another family never leaks into the family.
  assert not exists (select 1 from public.category_spend_v1(f1, '2026-05-01', '2026-05-31', array[ax])), 'foreign account';
  assert (select spent from public.category_spend_v1(f2, '2026-05-01', '2026-05-31', array[ax])) = 999, 'family F2 own spend';
  raise notice 'ok   category_spend_v1 only reads the given accounts of the given family';
end $$;

-- ============================================================================ > 1000 rows
do $$
declare
  f1 constant uuid := 'f1000000-0000-0000-0000-000000000001';
  a1 constant uuid := 'b7000000-0000-0000-0000-0000000000a1';
  lazer constant uuid := 'c7000000-0000-0000-0000-000000000002';
  v_spent numeric;
begin
  insert into public.transactions (family_id, bank_account_id, created_by, amount, type, category_id, description, date)
  select f1, a1, '11111111-1111-1111-1111-111111111111', 1.25, 'expense', lazer, 't602 bulk', '2026-07-01'::date + (g % 28)
    from generate_series(1, 2500) g;
  select spent into v_spent from public.category_spend_v1(f1, '2026-07-01', '2026-07-31', array[a1]) where category_id = lazer;
  assert v_spent = 3125.00, '2500 rows × 1.25: ' || coalesce(v_spent::text, 'null');
  raise notice 'ok   category_spend_v1 sums 2500 rows (no 1000-row limit)';
end $$;

-- ============================================================================ privileges
do $$
declare
  v_fn constant text := 'public.category_spend_v1(uuid, date, date, uuid[])';
begin
  assert not has_function_privilege('anon', v_fn, 'EXECUTE'), 'anon can execute';
  assert not has_function_privilege('authenticated', v_fn, 'EXECUTE'), 'authenticated can execute';
  assert has_function_privilege('service_role', v_fn, 'EXECUTE'), 'service_role cannot execute';
  assert exists (select 1 from pg_proc p where p.oid = v_fn::regprocedure and p.prosecdef
                   and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')), 'not security definer with search_path';
  raise notice 'ok   category_spend_v1: EXECUTE only for service_role, security definer with search_path';
end $$;

-- RLS: anon / authenticated read nothing from the table; service_role does.
grant select, insert, update, delete on public.category_budgets to anon, authenticated, service_role;
do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    execute format('set local role %I', v_role);
    assert (select count(*) from public.category_budgets) = 0, v_role || ' sees budgets';
    reset role;
  end loop;
  set local role service_role;
  assert (select count(*) from public.category_budgets) = 1, 'service_role does not see the budget';
  reset role;
  raise notice 'ok   category_budgets: anon / authenticated read 0 rows, service_role reads them';
end $$;

-- ============================================================================ clean up
delete from public.transactions where description like 't602%';
delete from public.category_budgets where category_id in ('c7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000002');
delete from public.categories where id::text like 'c7000000-%';
delete from public.bank_accounts where id::text like 'b7000000-%';

\echo 47_category_budgets_test: all assertions passed
