-- SQL 29 (T705): accounts Conjunta/Rui/Jéssica and the initial close rules.
-- DISPOSABLE local database only. Needs 27/28 applied (29 already ran in the migration pass, with
-- nothing to migrate). Own fixture F51 with the exact production names, plus a decoy family F52
-- (an account "Moey", a "Salário" income, a goal "Férias") that must not be touched. Leaves the
-- database with its own rows removed and the 29 backup tables dropped (by the final rollback).

\set ON_ERROR_STOP 1
set client_min_messages = notice;

drop schema if exists hf_51 cascade;
create schema hf_51;

-- Everything 29 may change, as one md5 (all families: the decoy and the other tests' rows too).
create function hf_51.snapshot() returns text language sql as $$
  select md5(concat_ws('|',
    (select string_agg(concat_ws(',', id, family_id, name, balance, owner_member_id, archived_at), ';' order by id) from public.bank_accounts),
    (select string_agg(concat_ws(',', id, bank_account_id, amount), ';' order by id) from public.transactions),
    (select string_agg(concat_ws(',', id, name, target_amount, deadline, is_annual), ';' order by id) from public.goals),
    (select string_agg(concat_ws(',', account_id, user_id), ';' order by account_id, user_id) from public.account_members),
    (select string_agg(concat_ws(',', family_id, remainder_goal_id, events_goal_id), ';' order by family_id) from public.monthly_close_settings),
    (select string_agg(concat_ws(',', bank_account_id, fixed_amount), ';' order by bank_account_id) from public.monthly_close_account_rules),
    (select string_agg(concat_ws(',', goal_id, fixed_amount), ';' order by goal_id) from public.monthly_close_goal_rules),
    (select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'goals' and column_name = 'target_amount')
  ));
$$;

-- ============================================================================ nothing to migrate
select set_config('hf51.snap', hf_51.snapshot(), false);
\ir ../sql/29_accounts_owner_migration.sql
do $$
begin
  assert hf_51.snapshot() = current_setting('hf51.snap'), 'no "Novo Banco": 29 changed data';
  assert to_regclass('public.legacy_salary_move_backup') is null, 'no "Novo Banco": backup table created';
  assert to_regclass('public.accounts_owner_migration_backup') is null, 'no "Novo Banco": backup table created';
  raise notice 'ok   29: without "Novo Banco" (and no earlier run) nothing changes and no table is created';
end $$;

-- ============================================================================ fixture
insert into auth.users (id, email, raw_app_meta_data) values
  ('51000000-0000-0000-0000-000000000001', 'rui51@example.test', '{}'),
  ('51000000-0000-0000-0000-000000000002', 'jessica51@example.test', '{}'),
  ('51000000-0000-0000-0000-000000000003', 'agent51@example.test', '{"homefund_member_kind": "system"}'),
  ('52000000-0000-0000-0000-000000000001', 'decoy52@example.test', '{}');

insert into public.families (id, name) values
  ('f5100000-0000-0000-0000-000000000051', 'F51 T705'),
  ('f5200000-0000-0000-0000-000000000052', 'F52 T705 decoy');

insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a5100000-0000-0000-0000-000000000001', 'f5100000-0000-0000-0000-000000000051', '51000000-0000-0000-0000-000000000001', 'Rui Silva', 'owner', 'human'),
  ('a5100000-0000-0000-0000-000000000002', 'f5100000-0000-0000-0000-000000000051', '51000000-0000-0000-0000-000000000002', 'Jéssica', 'owner', 'human'),
  ('a5100000-0000-0000-0000-000000000003', 'f5100000-0000-0000-0000-000000000051', '51000000-0000-0000-0000-000000000003', 'Agent', 'member', 'system'),
  ('a5200000-0000-0000-0000-000000000001', 'f5200000-0000-0000-0000-000000000052', '52000000-0000-0000-0000-000000000001', 'Jéssica', 'owner', 'human');

insert into public.bank_accounts (id, family_id, name, balance) values
  ('b5100000-0000-0000-0000-0000000000c0', 'f5100000-0000-0000-0000-000000000051', 'Novo Banco', 1000),
  ('b5100000-0000-0000-0000-000000000001', 'f5100000-0000-0000-0000-000000000051', 'Moey', 11),
  ('b5100000-0000-0000-0000-000000000002', 'f5100000-0000-0000-0000-000000000051', 'Moey Jé 🐢', 22),
  ('b5100000-0000-0000-0000-000000000003', 'f5100000-0000-0000-0000-000000000051', 'Santander', 33),
  ('b5200000-0000-0000-0000-000000000001', 'f5200000-0000-0000-0000-000000000052', 'Moey', 44);

insert into public.account_members (account_id, user_id, role) values
  ('b5100000-0000-0000-0000-0000000000c0', '51000000-0000-0000-0000-000000000001', 'owner'),
  ('b5100000-0000-0000-0000-0000000000c0', '51000000-0000-0000-0000-000000000002', 'member'),
  ('b5100000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 'owner'),
  ('b5100000-0000-0000-0000-000000000002', '51000000-0000-0000-0000-000000000002', 'owner'),
  ('b5100000-0000-0000-0000-000000000003', '51000000-0000-0000-0000-000000000001', 'owner');

insert into public.categories (id, family_id, name, type, affects_loan) values
  ('c5100000-0000-0000-0000-000000000001', 'f5100000-0000-0000-0000-000000000051', 'Salário', 'income', false),
  ('c5100000-0000-0000-0000-000000000002', 'f5100000-0000-0000-0000-000000000051', 'Subsídio de alimentação', 'income', false),
  ('c5100000-0000-0000-0000-000000000003', 'f5100000-0000-0000-0000-000000000051', 'Seguro', 'income', false),
  ('c5100000-0000-0000-0000-000000000004', 'f5100000-0000-0000-0000-000000000051', 'Splitwise', 'income', false),
  ('c5100000-0000-0000-0000-000000000005', 'f5100000-0000-0000-0000-000000000051', 'Salário', 'expense', false),
  ('c5200000-0000-0000-0000-000000000001', 'f5200000-0000-0000-0000-000000000052', 'Salário', 'income', false);

-- 8 salaries to move: Moey 2, Moey Jé 🐢 3, Santander 3 (…0001–…0008). Must NOT move: the
-- non-salary incomes on Moey Jé 🐢 (Seguro, Splitwise), a "Subsídio de alimentação" on Santander,
-- a salary already on Novo Banco, an expense with the expense category "Salário", the decoy's salary.
insert into public.transactions (id, family_id, bank_account_id, created_by, amount, type, category_id, description, date) values
  ('d5100000-0000-0000-0000-000000000001', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 1500, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-10-27'),
  ('d5100000-0000-0000-0000-000000000002', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 1500, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-11-27'),
  ('d5100000-0000-0000-0000-000000000003', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000002', '51000000-0000-0000-0000-000000000002', 1200, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-09-27'),
  ('d5100000-0000-0000-0000-000000000004', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000002', '51000000-0000-0000-0000-000000000002', 1200, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-10-27'),
  ('d5100000-0000-0000-0000-000000000005', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000002', '51000000-0000-0000-0000-000000000002', 1200, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-11-27'),
  ('d5100000-0000-0000-0000-000000000006', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000003', '51000000-0000-0000-0000-000000000001', 300, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-09-27'),
  ('d5100000-0000-0000-0000-000000000007', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000003', '51000000-0000-0000-0000-000000000001', 300, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-10-27'),
  ('d5100000-0000-0000-0000-000000000008', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000003', '51000000-0000-0000-0000-000000000001', 300, 'income', 'c5100000-0000-0000-0000-000000000001', 's', '2026-11-27'),
  ('d5100000-0000-0000-0000-000000000011', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000002', '51000000-0000-0000-0000-000000000002', 40, 'income', 'c5100000-0000-0000-0000-000000000003', 'seguro', '2026-11-03'),
  ('d5100000-0000-0000-0000-000000000012', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000002', '51000000-0000-0000-0000-000000000002', 25, 'income', 'c5100000-0000-0000-0000-000000000004', 'splitwise', '2026-11-04'),
  ('d5100000-0000-0000-0000-000000000013', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000003', '51000000-0000-0000-0000-000000000001', 150, 'income', 'c5100000-0000-0000-0000-000000000002', 'subsidio', '2026-11-27'),
  ('d5100000-0000-0000-0000-000000000014', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-0000000000c0', '51000000-0000-0000-0000-000000000001', 900, 'income', 'c5100000-0000-0000-0000-000000000001', 'ja na conjunta', '2026-11-27'),
  ('d5100000-0000-0000-0000-000000000015', 'f5100000-0000-0000-0000-000000000051', 'b5100000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 10, 'expense', 'c5100000-0000-0000-0000-000000000005', 'despesa', '2026-11-05'),
  ('d5200000-0000-0000-0000-000000000001', 'f5200000-0000-0000-0000-000000000052', 'b5200000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', 999, 'income', 'c5200000-0000-0000-0000-000000000001', 'decoy', '2026-11-27');

insert into public.goals (id, user_id, bank_account_id, name, target_amount, current_amount, deadline) values
  ('e5100000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Férias', 2000, 100, null),
  ('e5100000-0000-0000-0000-000000000002', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Fundo de Emergência', 711.62, 50, '2027-09-01'),
  ('e5100000-0000-0000-0000-000000000003', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Manutenção Carros', 1000, 0, null),
  ('e5100000-0000-0000-0000-000000000004', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Oferecido', 50, 50, null),
  ('e5100000-0000-0000-0000-000000000005', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Presentes/Eventos do mês', 300, 0, null),
  ('e5100000-0000-0000-0000-000000000006', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Seguro Audi', 243, 0, '2027-06-01'),
  ('e5100000-0000-0000-0000-000000000007', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Seguro Moto', 134, 0, '2027-06-01'),
  ('e5100000-0000-0000-0000-000000000008', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Seguro Opel', 200, 0, '2027-03-01'),
  ('e5100000-0000-0000-0000-000000000009', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Selo Audi', 150, 0, '2027-05-01'),
  ('e5100000-0000-0000-0000-000000000010', '51000000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-0000000000c0', 'Selo Opel', 120, 0, '2027-04-01'),
  ('e5200000-0000-0000-0000-000000000001', '52000000-0000-0000-0000-000000000001', 'b5200000-0000-0000-0000-000000000001', 'Férias', 500, 0, null);

-- ============================================================================ clear errors
-- Each case changes the fixture inside a transaction, runs 29 (it must fail), rolls back and
-- checks the message psql kept in LAST_ERROR_MESSAGE.

-- A required account is missing.
begin;
update public.bank_accounts set name = 'Santander X' where id = 'b5100000-0000-0000-0000-000000000003';
\set ON_ERROR_STOP 0
\ir ../sql/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'SQL 29:%"Santander"%', current_setting('hf51.err');
  raise notice 'ok   29: a missing account fails with its name (%)', current_setting('hf51.err');
end $$;

-- An ambiguous account (two "Moey" in the family).
begin;
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b5100000-0000-0000-0000-0000000000ee', 'f5100000-0000-0000-0000-000000000051', 'Moey', 0);
\set ON_ERROR_STOP 0
\ir ../sql/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'SQL 29:%"Moey"%2%', current_setting('hf51.err');
  raise notice 'ok   29: an ambiguous account fails with its name and count (%)', current_setting('hf51.err');
end $$;

-- A missing member.
begin;
update public.family_members set name = 'Rui' where id = 'a5100000-0000-0000-0000-000000000001';
\set ON_ERROR_STOP 0
\ir ../sql/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'SQL 29:%"Rui Silva"%', current_setting('hf51.err');
  raise notice 'ok   29: a missing member fails with its name';
end $$;

-- A missing goal.
begin;
delete from public.goals where id = 'e5100000-0000-0000-0000-000000000009';
\set ON_ERROR_STOP 0
\ir ../sql/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'SQL 29:%"Selo Audi"%', current_setting('hf51.err');
  raise notice 'ok   29: a missing goal fails with its name';
end $$;

-- Two "Novo Banco" accounts (one in another family).
begin;
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b5200000-0000-0000-0000-0000000000ee', 'f5200000-0000-0000-0000-000000000052', 'Novo Banco', 0);
\set ON_ERROR_STOP 0
\ir ../sql/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'SQL 29: há 2 contas "Novo Banco"%', current_setting('hf51.err');
  assert to_regclass('public.accounts_owner_migration_backup') is null, 'failed run left a table';
  raise notice 'ok   29: two "Novo Banco" fail; a failed run leaves nothing behind';
end $$;

-- ============================================================================ first run
select set_config('hf51.snap', hf_51.snapshot(), false);
\ir ../sql/29_accounts_owner_migration.sql

do $$
declare
  v_f uuid := 'f5100000-0000-0000-0000-000000000051';
  v_conj uuid := 'b5100000-0000-0000-0000-0000000000c0';
  v_rui uuid;
  v_jes uuid;
begin
  -- 1. Conjunta.
  assert (select name from public.bank_accounts where id = v_conj) = 'Conjunta', 'Novo Banco renamed';
  assert (select owner_member_id from public.bank_accounts where id = v_conj) is null, 'Conjunta has no owner';
  assert (select archived_at from public.bank_accounts where id = v_conj) is null, 'Conjunta not archived';
  assert (select balance from public.bank_accounts where id = v_conj) = 1000, 'Conjunta balance untouched';
  assert not exists (select 1 from public.bank_accounts where name = 'Novo Banco'), 'no Novo Banco left';

  -- 2. Archived, balances untouched.
  assert (select count(*) from public.bank_accounts where family_id = v_f and archived_at is not null) = 3, '3 archived';
  assert (select bool_and(archived_at is not null) from public.bank_accounts
           where id in ('b5100000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-000000000002', 'b5100000-0000-0000-0000-000000000003')),
    'Moey, Moey Jé 🐢, Santander archived';
  assert (select sum(balance) from public.bank_accounts
           where id in ('b5100000-0000-0000-0000-000000000001', 'b5100000-0000-0000-0000-000000000002', 'b5100000-0000-0000-0000-000000000003')) = 66,
    'archived balances untouched';
  assert (select archived_at from public.bank_accounts where id = 'b5200000-0000-0000-0000-000000000001') is null, 'decoy Moey not archived';

  -- 3. Exactly the 8 salaries moved, with a backup of the original account.
  assert (select count(*) from public.legacy_salary_move_backup) = 8, format('backup rows %s', (select count(*) from public.legacy_salary_move_backup));
  assert (select count(*) from public.transactions where bank_account_id = v_conj) = 9, '8 moved + 1 already there';
  assert (select bool_and(t.bank_account_id = v_conj) from public.transactions t
           where t.id in (select transaction_id from public.legacy_salary_move_backup)), 'backed up rows are on Conjunta';
  assert (select string_agg(transaction_id::text || '>' || bank_account_id::text, ',' order by transaction_id) from public.legacy_salary_move_backup) =
    'd5100000-0000-0000-0000-000000000001>b5100000-0000-0000-0000-000000000001,d5100000-0000-0000-0000-000000000002>b5100000-0000-0000-0000-000000000001,'
    'd5100000-0000-0000-0000-000000000003>b5100000-0000-0000-0000-000000000002,d5100000-0000-0000-0000-000000000004>b5100000-0000-0000-0000-000000000002,'
    'd5100000-0000-0000-0000-000000000005>b5100000-0000-0000-0000-000000000002,d5100000-0000-0000-0000-000000000006>b5100000-0000-0000-0000-000000000003,'
    'd5100000-0000-0000-0000-000000000007>b5100000-0000-0000-0000-000000000003,d5100000-0000-0000-0000-000000000008>b5100000-0000-0000-0000-000000000003',
    'backup holds the original accounts';
  assert (select count(*) from public.transactions where bank_account_id = 'b5100000-0000-0000-0000-000000000002') = 2, 'Seguro and Splitwise stay on Moey Jé 🐢';
  assert (select bank_account_id from public.transactions where id = 'd5100000-0000-0000-0000-000000000013') = 'b5100000-0000-0000-0000-000000000003', 'subsídio stays';
  assert (select bank_account_id from public.transactions where id = 'd5100000-0000-0000-0000-000000000015') = 'b5100000-0000-0000-0000-000000000001', 'expense stays';
  assert (select bank_account_id from public.transactions where id = 'd5200000-0000-0000-0000-000000000001') = 'b5200000-0000-0000-0000-000000000001', 'decoy stays';

  -- 4. Rui and Jéssica, balance 0, both users members.
  assert (select count(*) from public.bank_accounts where family_id = v_f) = 6, '4 + 2 accounts';
  select id into strict v_rui from public.bank_accounts where family_id = v_f and owner_member_id = 'a5100000-0000-0000-0000-000000000001';
  select id into strict v_jes from public.bank_accounts where family_id = v_f and owner_member_id = 'a5100000-0000-0000-0000-000000000002';
  assert (select name from public.bank_accounts where id = v_rui) = 'Rui', 'name Rui';
  assert (select name from public.bank_accounts where id = v_jes) = 'Jéssica', 'name Jéssica';
  assert (select balance from public.bank_accounts where id = v_rui) = 0 and (select balance from public.bank_accounts where id = v_jes) = 0, 'balance 0';
  assert (select archived_at from public.bank_accounts where id = v_rui) is null and (select archived_at from public.bank_accounts where id = v_jes) is null, 'not archived';
  assert (select count(*) from public.account_members where account_id in (v_rui, v_jes)
           and user_id in ('51000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000002')) = 4, 'both users on both accounts';
  assert (select count(*) from public.account_members where account_id in (v_rui, v_jes)) = 4, 'no other member (Agent)';
  assert (select count(*) from public.account_members where account_id = v_conj) = 2, 'Conjunta keeps both users';

  -- 5. Fundo de Emergência.
  assert (select target_amount is null and deadline is null from public.goals where id = 'e5100000-0000-0000-0000-000000000002'), 'Fundo: no target, no deadline';
  assert (select current_amount from public.goals where id = 'e5100000-0000-0000-0000-000000000002') = 50, 'Fundo amount untouched';

  -- 6. Annual goals.
  assert (select string_agg(name, ',' order by name) from public.goals g where g.bank_account_id = v_conj and g.is_annual) =
    'Seguro Audi,Seguro Moto,Seguro Opel,Selo Audi,Selo Opel', 'the 5 annual goals';
  assert not (select is_annual from public.goals where id = 'e5200000-0000-0000-0000-000000000001'), 'decoy goal not annual';

  -- 7. Rules.
  assert (select remainder_goal_id = 'e5100000-0000-0000-0000-000000000002' and events_goal_id = 'e5100000-0000-0000-0000-000000000005'
            from public.monthly_close_settings where family_id = v_f), 'settings remainder/events';
  assert (select count(*) from public.monthly_close_account_rules where family_id = v_f) = 3, '3 account rules';
  assert (select fixed_amount from public.monthly_close_account_rules where bank_account_id = v_conj) = 650, 'Conjunta 650';
  assert (select fixed_amount from public.monthly_close_account_rules where bank_account_id = v_rui) = 150, 'Rui 150';
  assert (select fixed_amount from public.monthly_close_account_rules where bank_account_id = v_jes) = 150, 'Jéssica 150';
  assert (select count(*) from public.monthly_close_goal_rules where family_id = v_f) = 2, '2 goal rules';
  assert (select fixed_amount from public.monthly_close_goal_rules where goal_id = 'e5100000-0000-0000-0000-000000000001') = 120, 'Férias 120';
  assert (select fixed_amount from public.monthly_close_goal_rules where goal_id = 'e5100000-0000-0000-0000-000000000003') = 55, 'Manutenção Carros 55';
  assert not exists (select 1 from public.monthly_close_settings where family_id = 'f5200000-0000-0000-0000-000000000052'), 'decoy has no settings';

  -- Backup tables are deny-all.
  assert (select relrowsecurity from pg_class where oid = 'public.legacy_salary_move_backup'::regclass), 'RLS on salary backup';
  assert (select relrowsecurity from pg_class where oid = 'public.accounts_owner_migration_backup'::regclass), 'RLS on backup';
  assert not exists (select 1 from pg_policies where tablename in ('legacy_salary_move_backup', 'accounts_owner_migration_backup')), 'no policy';
  assert not has_table_privilege('anon', 'public.legacy_salary_move_backup', 'SELECT'), 'anon reads backup';
  assert not has_table_privilege('authenticated', 'public.accounts_owner_migration_backup', 'SELECT'), 'authenticated reads backup';
  raise notice 'ok   29: Conjunta, 3 archived, 8 salaries moved (backup), Rui/Jéssica created with both users, Fundo without target, 5 annual, rules 650/150/150 and 120/55';
end $$;

-- ============================================================================ second run is a no-op
select set_config('hf51.snap1', hf_51.snapshot(), false);
select set_config('hf51.bk1', (select md5(string_agg(kind || object_id || coalesce(previous::text, ''), ';' order by kind, object_id))
                                 from public.accounts_owner_migration_backup), false);
\ir ../sql/29_accounts_owner_migration.sql
do $$
begin
  assert hf_51.snapshot() = current_setting('hf51.snap1'), 'second run changed data';
  assert (select md5(string_agg(kind || object_id || coalesce(previous::text, ''), ';' order by kind, object_id))
            from public.accounts_owner_migration_backup) = current_setting('hf51.bk1'), 'second run changed the backup';
  assert (select count(*) from public.legacy_salary_move_backup) = 8, 'still 8 backup rows';
  raise notice 'ok   29: a second run changes nothing';
end $$;

-- ============================================================================ rollback refuses while Rui's account is in use
begin;
insert into public.transactions (id, family_id, bank_account_id, created_by, amount, type, description, date)
select 'd5100000-0000-0000-0000-0000000000ff', 'f5100000-0000-0000-0000-000000000051', id, '51000000-0000-0000-0000-000000000001', 5, 'expense', 'uso', '2026-12-10'
  from public.bank_accounts where owner_member_id = 'a5100000-0000-0000-0000-000000000001';
\set ON_ERROR_STOP 0
\ir ../sql/rollback/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'rollback 29:%"Rui"%', current_setting('hf51.err');
  assert hf_51.snapshot() = current_setting('hf51.snap1'), 'refused rollback changed data';
  raise notice 'ok   29: the rollback refuses when a created account has movements (%)', current_setting('hf51.err');
end $$;

-- A loan with only bank_account_id (the T407 insert) on the new Rui account: bank_account_id
-- cascades on delete, so the rollback must refuse instead of deleting the loan.
begin;
insert into public.loans (id, family_id, bank_account_id, name, total_amount, remaining_amount, monthly_payment)
select 'd5100000-0000-0000-0000-0000000000fe', 'f5100000-0000-0000-0000-000000000051', id, 'Empréstimo Rui', 1000, 1000, 50
  from public.bank_accounts where owner_member_id = 'a5100000-0000-0000-0000-000000000001';
\set ON_ERROR_STOP 0
\ir ../sql/rollback/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'rollback 29: a conta "Rui"%loans=1%', current_setting('hf51.err');
  assert hf_51.snapshot() = current_setting('hf51.snap1'), 'refused rollback changed data';
  assert to_regclass('public.accounts_owner_migration_backup') is not null, 'refused rollback dropped the backup';
  raise notice 'ok   29: the rollback refuses when a loan (bank_account_id only) is on a created account (%)', current_setting('hf51.err');
end $$;

-- A goal with only the legacy account_id on the new Jéssica account: refused too.
begin;
insert into public.goals (id, user_id, account_id, bank_account_id, name, target_amount, current_amount)
select 'e5100000-0000-0000-0000-0000000000fe', '51000000-0000-0000-0000-000000000002', id, null, 'Poupança Jé', 100, 0
  from public.bank_accounts where owner_member_id = 'a5100000-0000-0000-0000-000000000002';
\set ON_ERROR_STOP 0
\ir ../sql/rollback/29_accounts_owner_migration.sql
\set ON_ERROR_STOP 1
rollback;
select set_config('hf51.err', :'LAST_ERROR_MESSAGE', false);
do $$
begin
  assert current_setting('hf51.err') like 'rollback 29: a conta "Jéssica"%goals=1%', current_setting('hf51.err');
  assert hf_51.snapshot() = current_setting('hf51.snap1'), 'refused rollback changed data';
  raise notice 'ok   29: the rollback refuses when a goal (legacy account_id only) is on a created account';
end $$;

-- ============================================================================ rollback (twice)
\ir ../sql/rollback/29_accounts_owner_migration.sql
do $$
begin
  assert hf_51.snapshot() = current_setting('hf51.snap'), 'rollback did not restore every row as before 29';
  assert (select name from public.bank_accounts where id = 'b5100000-0000-0000-0000-0000000000c0') = 'Novo Banco', 'Novo Banco back';
  assert (select count(*) from public.bank_accounts where family_id = 'f5100000-0000-0000-0000-000000000051') = 4, 'Rui/Jéssica removed';
  assert (select count(*) from public.bank_accounts where family_id = 'f5100000-0000-0000-0000-000000000051' and archived_at is not null) = 0, 'unarchived';
  assert (select count(*) from public.transactions where bank_account_id = 'b5100000-0000-0000-0000-0000000000c0') = 1, 'salaries back';
  assert (select target_amount = 711.62 and deadline = date '2027-09-01' from public.goals where id = 'e5100000-0000-0000-0000-000000000002'), 'Fundo restored';
  assert not exists (select 1 from public.goals where is_annual), 'no annual goal';
  assert not exists (select 1 from public.monthly_close_settings where family_id = 'f5100000-0000-0000-0000-000000000051'), 'settings removed';
  assert not exists (select 1 from public.monthly_close_account_rules where family_id = 'f5100000-0000-0000-0000-000000000051'), 'account rules removed';
  assert not exists (select 1 from public.monthly_close_goal_rules where family_id = 'f5100000-0000-0000-0000-000000000051'), 'goal rules removed';
  assert to_regclass('public.legacy_salary_move_backup') is null and to_regclass('public.accounts_owner_migration_backup') is null, 'backup tables dropped';
  raise notice 'ok   29: the rollback restores names, archive, salaries, goals, rules (same snapshot as before 29)';
end $$;
\ir ../sql/rollback/29_accounts_owner_migration.sql
do $$
begin
  assert hf_51.snapshot() = current_setting('hf51.snap'), 'second rollback changed data';
  raise notice 'ok   29: a second rollback changes nothing';
end $$;

-- ============================================================================ run again after the rollback, then roll back
\ir ../sql/29_accounts_owner_migration.sql
do $$
begin
  assert (select count(*) from public.legacy_salary_move_backup) = 8, 're-run after rollback moves the 8 again';
  assert (select name from public.bank_accounts where id = 'b5100000-0000-0000-0000-0000000000c0') = 'Conjunta', 're-run renames again';
end $$;
\ir ../sql/rollback/29_accounts_owner_migration.sql
do $$
begin
  assert hf_51.snapshot() = current_setting('hf51.snap'), 'apply + rollback cycle is not clean';
  raise notice 'ok   29: apply → rollback → apply → rollback is clean';
end $$;

-- ============================================================================ clean up
delete from public.transactions where family_id in ('f5100000-0000-0000-0000-000000000051', 'f5200000-0000-0000-0000-000000000052');
delete from public.goals where bank_account_id in (select id from public.bank_accounts where family_id in ('f5100000-0000-0000-0000-000000000051', 'f5200000-0000-0000-0000-000000000052'));
delete from public.categories where family_id in ('f5100000-0000-0000-0000-000000000051', 'f5200000-0000-0000-0000-000000000052');
delete from public.bank_accounts where family_id in ('f5100000-0000-0000-0000-000000000051', 'f5200000-0000-0000-0000-000000000052');
delete from public.family_members where family_id in ('f5100000-0000-0000-0000-000000000051', 'f5200000-0000-0000-0000-000000000052');
delete from public.families where id in ('f5100000-0000-0000-0000-000000000051', 'f5200000-0000-0000-0000-000000000052');
delete from auth.users where id in ('51000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-000000000002',
                                    '51000000-0000-0000-0000-000000000003', '52000000-0000-0000-0000-000000000001');
drop schema hf_51 cascade;

\echo 51_accounts_owner_migration_test: all assertions passed
