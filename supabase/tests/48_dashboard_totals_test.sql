-- SQL 26 (T604): dashboard_totals_v1 — parity with the row-based dashboard totals.
-- The rows below are EXACTLY the fixture of src/lib/dashboard-totals.test.ts (same ids, amounts, columns,
-- descriptions) and the expected values are the ones that test asserts for the TypeScript reference
-- (rowBasedDashboardTotals = the pre-T604 /api/dashboard + financial-totals.ts path). Change both together.
-- DISPOSABLE local database only. Needs the fixtures of 10_finance_rpc_test.sql (family F1/F2, members
-- Alice a1…01 / Bob a2…02, user alice) and 26 applied. Leaves the database with its own rows removed.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

insert into public.bank_accounts (id, family_id, name, balance) values
  ('b8000000-0000-0000-0000-0000000000a1', 'f1000000-0000-0000-0000-000000000001', 'Conta T604 A', 0),
  ('b8000000-0000-0000-0000-0000000000a2', 'f1000000-0000-0000-0000-000000000001', 'Conta T604 B', 0),
  ('b8000000-0000-0000-0000-0000000000a3', 'f1000000-0000-0000-0000-000000000001', 'Conta T604 fora da lista', 0),
  ('b8000000-0000-0000-0000-0000000000f2', 'f2000000-0000-0000-0000-000000000002', 'Conta T604 F2', 0);
insert into public.transfers (id, family_id, source_account_id, dest_account_id, amount, date) values
  ('e8000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001',
   'b8000000-0000-0000-0000-0000000000a1', 'b8000000-0000-0000-0000-0000000000a2', 100, '2026-03-15');

create function pg_temp.tx(p_account text, p_amount numeric, p_type text, p_date date,
                           p_description text default 't604',
                           p_assigned text default 'a1000000-0000-0000-0000-000000000001',
                           p_goal_id uuid default null, p_goal_move text default null,
                           p_transfer_id uuid default null, p_transfer_side text default null,
                           p_loan_id uuid default null,
                           p_family uuid default 'f1000000-0000-0000-0000-000000000001')
returns void language sql as $$
  insert into public.transactions (family_id, bank_account_id, created_by, amount, type, description, date,
                                   assigned_to, goal_id, goal_move_type, transfer_id, transfer_side, loan_id)
  values (p_family, ('b8000000-0000-0000-0000-0000000000' || p_account)::uuid, '11111111-1111-1111-1111-111111111111',
          p_amount, p_type::transaction_kind, p_description, p_date, p_assigned::uuid,
          p_goal_id, p_goal_move, p_transfer_id, p_transfer_side, p_loan_id)
$$;

-- Fixture (numbering = src/lib/dashboard-totals.test.ts).
select pg_temp.tx('a1', 1000, 'income', '2026-03-05');                                                       -- 1
select pg_temp.tx('a1', 200.10, 'expense', '2026-03-10');                                                    -- 2
select pg_temp.tx('a2', 50, 'expense', '2026-04-02', 't604 [members:a2000000-0000-0000-0000-000000000002]'); -- 3
select pg_temp.tx('a1', 100, 'transfer', '2026-03-15', p_transfer_id => 'e8000000-0000-0000-0000-000000000001',
                  p_transfer_side => 'source');                                                              -- 4
select pg_temp.tx('a2', 100, 'transfer', '2026-03-15', 't604 [transfer:e8000000-0000-0000-0000-000000000001:dest]'); -- 5
select pg_temp.tx('a1', 30, 'transfer', '2026-04-01', p_transfer_id => 'e8000000-0000-0000-0000-000000000001'); -- 6
select pg_temp.tx('a2', 40, 'transfer', '2026-04-01', 't604 Transfer from A');                              -- 7
select pg_temp.tx('a1', 25, 'transfer', '2026-04-03', p_goal_id => 'd8000000-0000-0000-0000-000000000001',
                  p_goal_move => 'allocate');                                                                -- 8
select pg_temp.tx('a1', 15, 'expense', '2026-04-04',
                  't604 [goal:d8000000-0000-0000-0000-000000000001] [goal-move:release]');                  -- 9
select pg_temp.tx('a1', 12, 'income', '2026-04-05', p_goal_id => 'd8000000-0000-0000-0000-000000000001',
                  p_goal_move => 'spend');                                                                   -- 10
select pg_temp.tx('a1', 7, 'transfer', '2026-04-06', p_goal_move => 'allocate');                            -- 11
select pg_temp.tx('a1', 9, 'transfer', '2026-04-07', 't604 transfer to B', p_transfer_side => 'dest');      -- 12
select pg_temp.tx('a1', 999, 'expense', '2026-02-28');                                                       -- 13
select pg_temp.tx('a3', 999, 'expense', '2026-03-10');                                                       -- 14
select pg_temp.tx('a1', 300, 'expense', '2026-03-20', 't604 [loan:98000000-0000-0000-0000-000000000001]',
                  p_loan_id => '98000000-0000-0000-0000-000000000001');                                      -- 15
select pg_temp.tx('a2', 5, 'expense', '2026-03-25', p_assigned => null);                                     -- 16
select pg_temp.tx('a2', 60, 'income', '2026-04-10',
                  't604 [members:a1000000-0000-0000-0000-000000000001, a2000000-0000-0000-0000-000000000002]',
                  p_assigned => null);                                                                       -- 17
select pg_temp.tx('a1', 999, 'income', '2026-05-01');                                                        -- 18
-- Not in the TS fixture: another family (never visible to F1, even with its account id in the list).
select pg_temp.tx('f2', 999, 'expense', '2026-03-10', p_assigned => 'a3000000-0000-0000-0000-000000000003',
                  p_family => 'f2000000-0000-0000-0000-000000000002');

-- Totals as a comparable record (the six FinancialTotals buckets).
create function pg_temp.t(p jsonb) returns text language sql as $$
  select format('%s|%s|%s|%s|%s|%s', trim_scale((p->>'income')::numeric), trim_scale((p->>'spent')::numeric),
                trim_scale((p->>'account_transfer_out')::numeric), trim_scale((p->>'account_transfer_in')::numeric),
                trim_scale((p->>'goal_transfer_out')::numeric), trim_scale((p->>'goal_transfer_in')::numeric))
$$;
create function pg_temp.e(i numeric, s numeric, ao numeric, ai numeric, go numeric, gi numeric) returns text
language sql as $$ select format('%s|%s|%s|%s|%s|%s', trim_scale(i), trim_scale(s), trim_scale(ao), trim_scale(ai),
                                trim_scale(go), trim_scale(gi)) $$;

do $$
declare
  f1 constant uuid := 'f1000000-0000-0000-0000-000000000001';
  a constant uuid := 'b8000000-0000-0000-0000-0000000000a1';
  b constant uuid := 'b8000000-0000-0000-0000-0000000000a2';
  fx constant uuid := 'b8000000-0000-0000-0000-0000000000f2';
  v jsonb;
begin
  v := public.dashboard_totals_v1(f1, array[a, b, fx], '2026-03-01', '2026-04-30');
  assert pg_temp.t(v) = pg_temp.e(1060, 567.10, 139, 140, 25, 15), 'all members: ' || v::text;
  assert jsonb_array_length(v->'by_month') = 2, 'two months: ' || (v->'by_month')::text;
  assert pg_temp.t(v->'by_month'->0) = pg_temp.e(1000, 505.10, 100, 100, 0, 0) and v->'by_month'->0->>'month' = '2026-03-01',
         'march: ' || (v->'by_month'->0)::text;
  assert pg_temp.t(v->'by_month'->1) = pg_temp.e(60, 62, 39, 40, 25, 15) and v->'by_month'->1->>'month' = '2026-04-01',
         'april: ' || (v->'by_month'->1)::text;
  raise notice 'ok   period totals + by_month equal the TS reference (goal moves, transfer sides, loans, bounds, other family)';

  v := public.dashboard_totals_v1(f1, array[a, b], '2026-03-01', '2026-03-31');
  assert pg_temp.t(v) = pg_temp.e(1000, 505.10, 100, 100, 0, 0), 'march only: ' || v::text;
  v := public.dashboard_totals_v1(f1, array[b], '2026-03-01', '2026-04-30');
  assert pg_temp.t(v) = pg_temp.e(60, 55, 0, 140, 0, 0), 'account B only: ' || v::text;
  raise notice 'ok   inclusive date bounds and account subset';

  v := public.dashboard_totals_v1(f1, array[a, b], '2026-03-01', '2026-04-30', array['a2000000-0000-0000-0000-000000000002']);
  assert pg_temp.t(v) = pg_temp.e(60, 50, 0, 0, 0, 0), 'member Bob: ' || v::text;
  v := public.dashboard_totals_v1(f1, array[a, b], '2026-03-01', '2026-04-30', array['a1000000-0000-0000-0000-000000000001']);
  assert pg_temp.t(v) = pg_temp.e(1060, 512.10, 139, 140, 25, 15), 'member Alice: ' || v::text;
  v := public.dashboard_totals_v1(f1, array[a, b], '2026-03-01', '2026-04-30', array['not-a-uuid']);
  assert pg_temp.t(v) = pg_temp.e(0, 0, 0, 0, 0, 0), 'malformed member id matches nothing: ' || v::text;
  v := public.dashboard_totals_v1(f1, array[a, b], '2026-03-01', '2026-04-30', '{}');
  assert pg_temp.t(v) = pg_temp.e(1060, 567.10, 139, 140, 25, 15), 'empty member list = all: ' || v::text;
  raise notice 'ok   member filter: [members:] tag wins over assigned_to, empty list = everyone';

  v := public.dashboard_totals_v1(f1, array[a, b], null, null);
  assert pg_temp.t(v) = pg_temp.e(2059, 1566.10, 139, 140, 25, 15), 'open bounds: ' || v::text;
  v := public.dashboard_totals_v1(f1, '{}', null, null);
  assert pg_temp.t(v) = pg_temp.e(0, 0, 0, 0, 0, 0) and v->'by_month' = '[]'::jsonb, 'no accounts: ' || v::text;
  v := public.dashboard_totals_v1(f1, null, null, null);
  assert pg_temp.t(v) = pg_temp.e(0, 0, 0, 0, 0, 0), 'null account list: ' || v::text;
  raise notice 'ok   open bounds; empty / null account list gives zeros';
end $$;

-- ============================================================================ > 1000 rows
do $$
declare
  f1 constant uuid := 'f1000000-0000-0000-0000-000000000001';
  a constant uuid := 'b8000000-0000-0000-0000-0000000000a1';
  v jsonb;
begin
  insert into public.transactions (family_id, bank_account_id, created_by, amount, type, description, date, assigned_to)
  select f1, a, '11111111-1111-1111-1111-111111111111', 1.25, 'expense', 't604 bulk', '2026-07-01'::date + (g % 28),
         'a1000000-0000-0000-0000-000000000001'
    from generate_series(1, 2500) g;
  v := public.dashboard_totals_v1(f1, array[a], '2026-07-01', '2026-07-31');
  assert pg_temp.t(v) = pg_temp.e(0, 3125, 0, 0, 0, 0), '2500 rows × 1.25: ' || v::text;
  raise notice 'ok   dashboard_totals_v1 sums 2500 rows (no 1000-row limit)';
end $$;

-- ============================================================================ privileges
do $$
declare
  v_fn constant text := 'public.dashboard_totals_v1(uuid, uuid[], date, date, text[])';
begin
  assert not has_function_privilege('anon', v_fn, 'EXECUTE'), 'anon can execute';
  assert not has_function_privilege('authenticated', v_fn, 'EXECUTE'), 'authenticated can execute';
  assert has_function_privilege('service_role', v_fn, 'EXECUTE'), 'service_role cannot execute';
  assert exists (select 1 from pg_proc p where p.oid = v_fn::regprocedure and p.prosecdef and p.provolatile = 's'
                   and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')), 'not stable security definer with search_path';
  raise notice 'ok   dashboard_totals_v1: EXECUTE only for service_role, stable security definer with search_path';
end $$;

-- ============================================================================ clean up
delete from public.transactions where description like 't604%';
delete from public.transfers where id = 'e8000000-0000-0000-0000-000000000001';
delete from public.bank_accounts where id::text like 'b8000000-%';

\echo 48_dashboard_totals_test: all assertions passed
