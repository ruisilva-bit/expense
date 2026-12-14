-- SQL 23 (T406): FKs re-pointed to bank_accounts, legacy columns nullable, orphan guard, rollback.
-- DISPOSABLE local database only. Needs the fixtures of 10_finance_rpc_test.sql (users, family F1).
-- Leaves the database in the "23 applied" state with none of its own rows.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

create function pg_temp.fk_target(p_tbl text, p_col text) returns text language sql as $$
  select string_agg(c.confrelid::regclass::text || case when c.convalidated then '' else ' (not valid)' end, ',')
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey) and a.attname = p_col
   where c.conrelid = ('public.' || p_tbl)::regclass and c.contype = 'f'
     and c.confrelid in ('public.accounts'::regclass, 'public.bank_accounts'::regclass)
$$;
create function pg_temp.nullable(p_tbl text, p_col text) returns boolean language sql as $$
  select is_nullable = 'YES' from information_schema.columns
   where table_schema = 'public' and table_name = p_tbl and column_name = p_col
$$;
create function pg_temp.all_fks(p_target text) returns boolean language sql as $$
  select pg_temp.fk_target('account_members', 'account_id') = p_target
     and pg_temp.fk_target('transactions', 'account_id') = p_target
     and pg_temp.fk_target('goals', 'account_id') = p_target
     and pg_temp.fk_target('loans', 'account_id') = p_target
$$;

-- Test rows: bank account R (also mirrored in accounts), bank account N (bank_accounts only),
-- mirror M (accounts only: an "orphan" for the new FK).
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b0000000-0000-0000-0000-0000000006a1', 'f1000000-0000-0000-0000-000000000001', 'Conta R23', 0),
  ('b0000000-0000-0000-0000-0000000006a2', 'f1000000-0000-0000-0000-000000000001', 'Conta N23', 0);
insert into public.accounts (id, name, type) values
  ('b0000000-0000-0000-0000-0000000006a1', 'Conta R23', 'joint'),
  ('b0000000-0000-0000-0000-0000000006a3', 'Mirror only', 'joint');

-- ============================================================================ state after the migration
do $$
begin
  assert pg_temp.all_fks('bank_accounts'), 'all four FKs reference bank_accounts, validated';
  assert pg_temp.nullable('transactions', 'account_id') and pg_temp.nullable('transactions', 'user_id')
     and pg_temp.nullable('transactions', 'category') and pg_temp.nullable('goals', 'user_id')
     and pg_temp.nullable('loans', 'account_id'), 'legacy columns nullable';
  assert exists (select 1 from pg_constraint where conname = 'account_members_bank_account_fk'), 'spec name';
  raise notice 'ok   SQL 23: FKs on bank_accounts (validated), legacy columns nullable';
end $$;

-- Data not touched by a second application (no row count change).
do $$
declare v_before jsonb; v_after jsonb;
begin
  select jsonb_build_object('t', (select count(*) from public.transactions), 'g', (select count(*) from public.goals),
                            'l', (select count(*) from public.loans), 'm', (select count(*) from public.account_members),
                            'a', (select count(*) from public.accounts)) into v_before;
  perform set_config('hf.before23', v_before::text, false);
end $$;
\ir ../sql/23_legacy_retirement_step1.sql
do $$
begin
  assert current_setting('hf.before23')::jsonb = jsonb_build_object(
    't', (select count(*) from public.transactions), 'g', (select count(*) from public.goals),
    'l', (select count(*) from public.loans), 'm', (select count(*) from public.account_members),
    'a', (select count(*) from public.accounts)), 'no rows changed by re-applying 23';
  assert pg_temp.all_fks('bank_accounts');
  raise notice 'ok   SQL 23 re-applied: idempotent, no row changed';
end $$;

-- ============================================================================ behaviour
-- A transaction without account_id / user_id / category (what T407 will write).
insert into public.transactions (id, amount, type, date, family_id, bank_account_id, created_by)
values ('d0000000-0000-0000-0000-000000000601', 10, 'expense', '2026-01-01',
        'f1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-0000000006a1',
        '11111111-1111-1111-1111-111111111111');
-- goals without user_id, loans without account_id.
insert into public.goals (id, name, target_amount, bank_account_id)
values ('d0000000-0000-0000-0000-000000000602', 'G23', 100, 'b0000000-0000-0000-0000-0000000006a1');
insert into public.loans (id, name, total_amount, monthly_payment, family_id)
values ('d0000000-0000-0000-0000-000000000603', 'L23', 100, 10, 'f1000000-0000-0000-0000-000000000001');
do $$
begin
  assert (select account_id is null and user_id is null and category is null
            from public.transactions where id = 'd0000000-0000-0000-0000-000000000601');
  raise notice 'ok   insert in transactions/goals/loans without account_id/user_id/category succeeds';
end $$;

-- FK now targets bank_accounts: an id only in bank_accounts is accepted, one only in accounts is refused.
insert into public.account_members (id, account_id, user_id, role)
values ('d0000000-0000-0000-0000-000000000604', 'b0000000-0000-0000-0000-0000000006a2',
        '11111111-1111-1111-1111-111111111111', 'owner');
insert into public.transactions (id, account_id, amount, type, date, family_id)
values ('d0000000-0000-0000-0000-000000000605', 'b0000000-0000-0000-0000-0000000006a2', 1, 'income', '2026-01-02',
        'f1000000-0000-0000-0000-000000000001');
insert into public.loans (id, account_id, name, total_amount, monthly_payment)
values ('d0000000-0000-0000-0000-000000000606', 'b0000000-0000-0000-0000-0000000006a2', 'L23b', 100, 10);
insert into public.goals (id, account_id, name, target_amount)
values ('d0000000-0000-0000-0000-000000000607', 'b0000000-0000-0000-0000-0000000006a2', 'G23b', 100);
do $$
begin
  begin
    insert into public.account_members (account_id, user_id) values ('b0000000-0000-0000-0000-0000000006a3', '22222222-2222-2222-2222-222222222222');
    assert false, 'account_members: id only in accounts refused';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.transactions (account_id, amount, type, date) values ('b0000000-0000-0000-0000-0000000006a3', 1, 'income', '2026-01-02');
    assert false, 'transactions: id only in accounts refused';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.loans (account_id, name, total_amount, monthly_payment) values ('b0000000-0000-0000-0000-0000000006a3', 'x', 1, 1);
    assert false, 'loans: id only in accounts refused';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.goals (account_id, name, target_amount) values ('b0000000-0000-0000-0000-0000000006a3', 'x', 1);
    assert false, 'goals: id only in accounts refused';
  exception when foreign_key_violation then null; end;
  raise notice 'ok   FKs enforce bank_accounts: id only in bank_accounts accepted, id only in accounts refused';
end $$;

-- ON DELETE actions: deleting bank account N cascades to members/transactions/loans and nulls goals.account_id.
delete from public.bank_accounts where id = 'b0000000-0000-0000-0000-0000000006a2';
do $$
begin
  assert not exists (select 1 from public.account_members where id = 'd0000000-0000-0000-0000-000000000604');
  assert not exists (select 1 from public.transactions where id = 'd0000000-0000-0000-0000-000000000605');
  assert not exists (select 1 from public.loans where id = 'd0000000-0000-0000-0000-000000000606');
  assert (select account_id is null from public.goals where id = 'd0000000-0000-0000-0000-000000000607');
  raise notice 'ok   ON DELETE: cascade (members, transactions, loans), set null (goals)';
end $$;
delete from public.goals where id = 'd0000000-0000-0000-0000-000000000607';

-- ============================================================================ rollback (null rows present)
\ir ../sql/rollback/23_legacy_retirement_step1.sql
do $$
begin
  assert pg_temp.all_fks('accounts'), 'rollback: FKs reference accounts again (no non-null orphan)';
  assert pg_temp.nullable('transactions', 'account_id') and pg_temp.nullable('transactions', 'user_id')
     and pg_temp.nullable('transactions', 'category') and pg_temp.nullable('goals', 'user_id')
     and pg_temp.nullable('loans', 'account_id'), 'rollback: columns with NULLs stay nullable';
  assert exists (select 1 from pg_constraint where conname = 'account_members_account_id_fkey');
  assert not exists (select 1 from pg_constraint where conname = 'account_members_bank_account_fk');
  raise notice 'ok   rollback 23 with NULL rows: FKs back on accounts, columns stay nullable (no error)';
end $$;
\ir ../sql/rollback/23_legacy_retirement_step1.sql   -- idempotent

delete from public.transactions where id = 'd0000000-0000-0000-0000-000000000601';
delete from public.goals where id = 'd0000000-0000-0000-0000-000000000602';
delete from public.loans where id = 'd0000000-0000-0000-0000-000000000603';
-- Other tests' rows may hold NULLs in these columns too; only assert NOT NULL if there are none.
\ir ../sql/rollback/23_legacy_retirement_step1.sql
do $$
begin
  if not exists (select 1 from public.transactions where account_id is null or user_id is null or category is null)
     and not exists (select 1 from public.goals where user_id is null)
     and not exists (select 1 from public.loans where account_id is null) then
    assert not pg_temp.nullable('transactions', 'account_id') and not pg_temp.nullable('transactions', 'user_id')
       and not pg_temp.nullable('transactions', 'category') and not pg_temp.nullable('goals', 'user_id')
       and not pg_temp.nullable('loans', 'account_id'), 'rollback: SET NOT NULL when there are no NULLs';
    raise notice 'ok   rollback 23 without NULL rows: columns NOT NULL again';
  else
    raise exception 'unexpected NULL rows left by other tests';
  end if;
end $$;

-- ============================================================================ orphan guard
-- Now on the legacy FKs. A member row whose id exists only in accounts (mirror M) is an orphan for 23.
insert into public.account_members (id, account_id, user_id, role)
values ('d0000000-0000-0000-0000-000000000608', 'b0000000-0000-0000-0000-0000000006a3',
        '11111111-1111-1111-1111-111111111111', 'owner');
\ir ../sql/23_legacy_retirement_step1.sql
do $$
begin
  assert pg_temp.fk_target('account_members', 'account_id') = 'accounts', 'orphan: members FK not re-pointed';
  assert pg_temp.fk_target('transactions', 'account_id') = 'bank_accounts', 'others re-pointed';
  assert pg_temp.fk_target('goals', 'account_id') = 'bank_accounts';
  assert pg_temp.fk_target('loans', 'account_id') = 'bank_accounts';
  assert exists (select 1 from public.account_members where id = 'd0000000-0000-0000-0000-000000000608'), 'nothing deleted';
  assert pg_temp.nullable('transactions', 'account_id'), 'DROP NOT NULL still applied';
  raise notice 'ok   orphan row in account_members: NOTICE, its FK stays on accounts, row kept, others re-pointed';
end $$;
delete from public.account_members where id = 'd0000000-0000-0000-0000-000000000608';
\ir ../sql/23_legacy_retirement_step1.sql
do $$
begin
  assert pg_temp.all_fks('bank_accounts'), 'after removing the orphan, 23 re-points the last FK';
  raise notice 'ok   after removing the orphan, re-applying 23 re-points account_members';
end $$;

-- A found-by-catalog case: the legacy FK under an unexpected name is still replaced.
\ir ../sql/rollback/23_legacy_retirement_step1.sql
alter table public.account_members rename constraint account_members_account_id_fkey to some_other_name_fkey;
\ir ../sql/23_legacy_retirement_step1.sql
do $$
begin
  assert not exists (select 1 from pg_constraint where conname = 'some_other_name_fkey'), 'renamed FK found by catalog and dropped';
  assert pg_temp.fk_target('account_members', 'account_id') = 'bank_accounts';
  raise notice 'ok   FK with a different name found through pg_constraint and re-pointed';
end $$;

-- Cleanup of fixtures (23 stays applied).
delete from public.accounts where id in ('b0000000-0000-0000-0000-0000000006a1', 'b0000000-0000-0000-0000-0000000006a3');
delete from public.bank_accounts where id = 'b0000000-0000-0000-0000-0000000006a1';
