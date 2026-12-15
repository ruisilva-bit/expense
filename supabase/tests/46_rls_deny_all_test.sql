-- SQL 24 (T408): RLS deny-all. DISPOSABLE local database only. Needs the fixtures of
-- 10_finance_rpc_test.sql (users, family F1) and 24 applied (run.sh applies it before the tests).
-- Leaves the database in the "24 applied" state with none of its own rows.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ============================================================================ catalog state
do $$
begin
  assert not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace
                      and c.relkind in ('r', 'p') and not c.relrowsecurity),
    'a public table without RLS: ' || (select string_agg(relname, ', ') from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity);
  assert (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace
           and c.relkind in ('r', 'p') and c.relrowsecurity) >= 10, 'expected the app tables';
  assert not exists (select 1 from pg_policies where schemaname = 'public'), 'policies left in public';
  -- T602: category_budgets (SQL 25) is created with RLS enabled and no policy.
  assert (select relrowsecurity from pg_class where oid = 'public.category_budgets'::regclass), 'category_budgets without RLS';
  raise notice 'ok   after 24: every public table has RLS enabled, zero policies in public';
end $$;

-- A table created later is picked up when 24 is re-applied (dynamic block).
create table public.t408_later (id int primary key, v text);
insert into public.t408_later values (1, 'x');
create policy t408_p on public.t408_later for select using (true);
\ir ../sql/24_rls_deny_all.sql
do $$
begin
  assert (select relrowsecurity from pg_class where oid = 'public.t408_later'::regclass), 'new table: RLS on';
  assert not exists (select 1 from pg_policies where schemaname = 'public'), 'new table: policy dropped';
  raise notice 'ok   re-running 24 covers tables created later and is idempotent';
end $$;

-- ============================================================================ roles
-- Rows to look at (as the table owner, who bypasses RLS).
do $$
begin
  assert (select count(*) from public.t408_later) = 1;
  assert (select count(*) from public.transactions) >= 0;
end $$;

grant select, insert, update, delete on public.t408_later to anon, authenticated, service_role;

-- anon and authenticated: reads give 0 rows, writes are rejected or touch 0 rows.
do $$
declare
  v_role text;
  v_n bigint;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    execute format('set local role %I', v_role);
    perform set_config('request.jwt.claim.sub', 'a4000000-0000-0000-0000-000000000001', true);
    assert (select count(*) from public.t408_later) = 0, v_role || ' sees t408_later rows';
    assert (select count(*) from public.families) = 0, v_role || ' sees families';
    assert (select count(*) from public.transactions) = 0, v_role || ' sees transactions';
    assert (select count(*) from public.family_members) = 0, v_role || ' sees family_members';
    begin
      insert into public.t408_later values (2, v_role);
      assert false, v_role || ' insert should have failed';
    exception when insufficient_privilege then null;
    end;
    update public.t408_later set v = v_role;
    get diagnostics v_n = row_count;
    assert v_n = 0, v_role || ' updated rows';
    delete from public.t408_later;
    get diagnostics v_n = row_count;
    assert v_n = 0, v_role || ' deleted rows';
    reset role;
  end loop;
  assert (select count(*) from public.t408_later) = 1, 'row still there for the owner';
  raise notice 'ok   anon / authenticated: select returns 0 rows, insert fails, update/delete touch 0 rows';
end $$;

-- service_role (BYPASSRLS) keeps full access, including the app tables.
do $$
declare
  v_n bigint;
begin
  assert (select rolbypassrls from pg_roles where rolname = 'service_role'), 'service_role must bypass RLS';
  set local role service_role;
  assert (select count(*) from public.t408_later) = 1, 'service_role cannot read';
  insert into public.t408_later values (3, 'service');
  update public.t408_later set v = 'service2' where id = 3;
  get diagnostics v_n = row_count;
  assert v_n = 1, 'service_role cannot update';
  delete from public.t408_later where id = 3;
  get diagnostics v_n = row_count;
  assert v_n = 1, 'service_role cannot delete';
  assert (select count(*) from public.transactions) >= 0;
  assert (select count(*) from public.families) >= 1, 'service_role does not see the fixture family';
  reset role;
  raise notice 'ok   service_role: select / insert / update / delete still work (BYPASSRLS)';
end $$;

drop table public.t408_later;

\echo 46_rls_deny_all_test: all assertions passed
