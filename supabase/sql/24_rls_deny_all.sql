-- SQL 24 (T408): RLS deny-all. Every table in schema public gets row level security ENABLED and
-- every policy on public tables is DROPPED. No policy is created: anon / authenticated can read
-- and write nothing; only the Next.js server (service_role, which has BYPASSRLS) reaches the data.
-- Idempotent (enable RLS and drop policy if exists can be repeated).
--
-- DEPLOY: apply ONLY after (1) the CP0 dump of the live schema/policies is saved (it is the
-- authoritative source for rolling back) and (2) the T107 code (browser only uses auth.*, no
-- .from()/.rpc()) is deployed. Then smoke test: login, refresh, every page. Rollback:
-- supabase/sql/rollback/24_rls_deny_all.sql.
--
-- The block is dynamic on purpose, so tables added later (e.g. category_budgets, T602) are not
-- forgotten; it RAISEs a NOTICE for every table and policy it touches, for review. Tables known
-- in the repo SQL (02, 07, 14, 21+, 22): accounts, account_members, transactions, goals, loans,
-- loan_payments, families, family_members, bank_accounts, categories, transfers,
-- recurring_transactions, goal_movement_operations (and whatever CP0 lists beyond these).
-- Tables owned by extensions are skipped. FORCE ROW LEVEL SECURITY is not used: the table owner
-- (postgres, used by SECURITY DEFINER RPCs and the SQL Editor) keeps bypassing RLS as before.

do $$
declare
  r record;
begin
  -- 1. drop every existing policy on public tables
  for r in
    select schemaname, tablename, policyname
      from pg_policies
     where schemaname = 'public'
     order by tablename, policyname
  loop
    execute format('drop policy if exists %I on %I.%I', r.policyname, r.schemaname, r.tablename);
    raise notice 'SQL 24: dropped policy % on %.%', r.policyname, r.schemaname, r.tablename;
  end loop;

  -- 2. enable RLS on every ordinary / partitioned table in public
  for r in
    select n.nspname, c.relname, c.relrowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
     order by c.relname
  loop
    execute format('alter table %I.%I enable row level security', r.nspname, r.relname);
    raise notice 'SQL 24: RLS enabled on %.% (was %)', r.nspname, r.relname,
      case when r.relrowsecurity then 'already on' else 'off' end;
  end loop;
end
$$;
