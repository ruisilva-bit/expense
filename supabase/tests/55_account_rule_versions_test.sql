-- SQL 33: fixed amounts per account versioned by month (back-fill, constraints, deny-all, re-run).
-- DISPOSABLE local database only. Uses its own family F551 and removes its rows at the end.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

insert into public.families (id, name) values ('f5510000-0000-0000-0000-000000000551', 'F551 SQL 33');
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b5510000-0000-0000-0000-0000000000a1', 'f5510000-0000-0000-0000-000000000551', 'Conjunta 551', 0),
  ('b5510000-0000-0000-0000-0000000000a2', 'f5510000-0000-0000-0000-000000000551', 'Pessoal 551', 0),
  ('b5510000-0000-0000-0000-0000000000a3', 'f5510000-0000-0000-0000-000000000551', 'Sem regra 551', 0);
insert into public.monthly_close_account_rules (bank_account_id, family_id, fixed_amount) values
  ('b5510000-0000-0000-0000-0000000000a1', 'f5510000-0000-0000-0000-000000000551', 650),
  ('b5510000-0000-0000-0000-0000000000a2', 'f5510000-0000-0000-0000-000000000551', 200);

\ir ../sql/33_account_rule_versions.sql

do $$
begin
  assert (select array_agg(bank_account_id::text || '@' || effective_from::text || '=' || fixed_amount::text order by bank_account_id)
            from public.monthly_close_account_rule_versions where family_id = 'f5510000-0000-0000-0000-000000000551')
         = array['b5510000-0000-0000-0000-0000000000a1@1970-01-01=650.00', 'b5510000-0000-0000-0000-0000000000a2@1970-01-01=200.00'],
    'one 1970 version per account with a rule, none for the account without one';
  assert (select relrowsecurity from pg_class where oid = 'public.monthly_close_account_rule_versions'::regclass), 'RLS on';
  assert not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'monthly_close_account_rule_versions'), 'no policy';
  assert not has_table_privilege('anon', 'public.monthly_close_account_rule_versions', 'select'), 'anon: no select';
  assert not has_table_privilege('authenticated', 'public.monthly_close_account_rule_versions', 'insert'), 'authenticated: no insert';
  raise notice 'ok   33: back-fill of the current fixed amounts as 1970-01-01 versions, deny-all';
end $$;

-- The user's example: 650 until November 2026, 800 only in December 2026, 700 from January 2027.
insert into public.monthly_close_account_rule_versions (bank_account_id, family_id, effective_from, fixed_amount) values
  ('b5510000-0000-0000-0000-0000000000a1', 'f5510000-0000-0000-0000-000000000551', '2026-12-01', 800),
  ('b5510000-0000-0000-0000-0000000000a1', 'f5510000-0000-0000-0000-000000000551', '2027-01-01', 700);
-- Deleted in the app: a re-run must not bring the 1970 version of a2 back once it has another one.
insert into public.monthly_close_account_rule_versions (bank_account_id, family_id, effective_from, fixed_amount) values
  ('b5510000-0000-0000-0000-0000000000a2', 'f5510000-0000-0000-0000-000000000551', '2026-06-01', 250);
delete from public.monthly_close_account_rule_versions
 where bank_account_id = 'b5510000-0000-0000-0000-0000000000a2' and effective_from = '1970-01-01';

\ir ../sql/33_account_rule_versions.sql

do $$
declare
  v numeric;
begin
  assert (select count(*) from public.monthly_close_account_rule_versions where family_id = 'f5510000-0000-0000-0000-000000000551') = 4,
    're-run: nothing added';
  assert not exists (select 1 from public.monthly_close_account_rule_versions
                      where bank_account_id = 'b5510000-0000-0000-0000-0000000000a2' and effective_from = '1970-01-01'),
    're-run: a deleted version is not brought back';
  -- Resolution: greatest effective_from <= month.
  select fixed_amount into v from public.monthly_close_account_rule_versions
   where bank_account_id = 'b5510000-0000-0000-0000-0000000000a1' and effective_from <= '2026-11-01' order by effective_from desc limit 1;
  assert v = 650, 'November 2026: 650';
  select fixed_amount into v from public.monthly_close_account_rule_versions
   where bank_account_id = 'b5510000-0000-0000-0000-0000000000a1' and effective_from <= '2026-12-01' order by effective_from desc limit 1;
  assert v = 800, 'December 2026: 800';
  select fixed_amount into v from public.monthly_close_account_rule_versions
   where bank_account_id = 'b5510000-0000-0000-0000-0000000000a1' and effective_from <= '2027-05-01' order by effective_from desc limit 1;
  assert v = 700, 'May 2027: 700';
  raise notice 'ok   33: re-run is a no-op; the version in force is the latest effective_from <= month';
end $$;

do $$
begin
  begin
    insert into public.monthly_close_account_rule_versions (bank_account_id, family_id, effective_from, fixed_amount)
    values ('b5510000-0000-0000-0000-0000000000a3', 'f5510000-0000-0000-0000-000000000551', '2026-12-15', 10);
    assert false, 'day <> 1 accepted';
  exception when check_violation then null;
  end;
  begin
    insert into public.monthly_close_account_rule_versions (bank_account_id, family_id, effective_from, fixed_amount)
    values ('b5510000-0000-0000-0000-0000000000a3', 'f5510000-0000-0000-0000-000000000551', '2026-12-01', -1);
    assert false, 'negative amount accepted';
  exception when check_violation then null;
  end;
  delete from public.bank_accounts where id = 'b5510000-0000-0000-0000-0000000000a2';
  assert not exists (select 1 from public.monthly_close_account_rule_versions where bank_account_id = 'b5510000-0000-0000-0000-0000000000a2'),
    'versions cascade with the account';
  raise notice 'ok   33: day 1 and amount >= 0 enforced; versions go with the account';
end $$;

delete from public.monthly_close_account_rule_versions where family_id = 'f5510000-0000-0000-0000-000000000551';
delete from public.monthly_close_account_rules where family_id = 'f5510000-0000-0000-0000-000000000551';
delete from public.bank_accounts where family_id = 'f5510000-0000-0000-0000-000000000551';
delete from public.families where id = 'f5510000-0000-0000-0000-000000000551';
\echo 55_account_rule_versions_test: all assertions passed
