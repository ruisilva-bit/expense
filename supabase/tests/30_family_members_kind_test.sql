-- SQL 15 with data: backfill of family_members.kind, the CHECK (NOT VALID → VALIDATE) and the unique
-- index that is only created without duplicates. Re-applies 15 (and its rollback) on top of the
-- fixtures of 10_finance_rpc_test.sql. DISPOSABLE local database only.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

\ir ../sql/rollback/15_family_members_kind_indexes.sql

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('44444444-4444-4444-4444-444444444444', 'bot@example.test', '{"homefund_member_kind": "system"}', '{}'),
  -- user_metadata is user-editable: it must NOT make a member system.
  ('55555555-5555-5555-5555-555555555555', 'eve@example.test', '{}', '{"homefund_member_kind": "system"}');

insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a4000000-0000-0000-0000-000000000004', 'f1000000-0000-0000-0000-000000000001', '44444444-4444-4444-4444-444444444444', 'Bot', 'member', null),
  ('a5000000-0000-0000-0000-000000000005', 'f1000000-0000-0000-0000-000000000001', '55555555-5555-5555-5555-555555555555', 'Eve', 'member', null),
  ('a6000000-0000-0000-0000-000000000006', 'f1000000-0000-0000-0000-000000000001', null, 'Sem conta', 'member', null),
  -- duplicate (family_id, user_id) of Alice
  ('a7000000-0000-0000-0000-000000000007', 'f1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Alice 2', 'member', null);

\ir ../sql/15_family_members_kind_indexes.sql

do $$
begin
  assert (select count(*) from public.family_members where kind is null) = 0, 'no null kind';
  assert (select kind from public.family_members where id = 'a4000000-0000-0000-0000-000000000004') = 'system', 'app_metadata system';
  assert (select kind from public.family_members where id = 'a5000000-0000-0000-0000-000000000005') = 'human', 'user_metadata ignored';
  assert (select kind from public.family_members where id = 'a6000000-0000-0000-0000-000000000006') = 'human', 'no auth user';
  assert (select convalidated from pg_constraint where conname = 'family_members_kind_check'), 'check validated';
  assert to_regclass('public.family_members_family_user_uidx') is null, 'unique index NOT created with duplicates';
  assert to_regclass('public.transactions_bank_account_date_idx') is not null;
  raise notice 'ok   SQL 15 backfill; unique index skipped while duplicates exist';
end $$;

-- Duplicates resolved by a human → re-running 15 creates the unique index.
delete from public.family_members where id = 'a7000000-0000-0000-0000-000000000007';
\ir ../sql/15_family_members_kind_indexes.sql
do $$
begin
  assert to_regclass('public.family_members_family_user_uidx') is not null, 'unique index created';
  raise notice 'ok   SQL 15 unique index created once duplicates are gone';
end $$;

-- A value outside (human, system) keeps the CHECK NOT VALID instead of failing the script.
\ir ../sql/rollback/15_family_members_kind_indexes.sql
update public.family_members set kind = 'owner' where id = 'a5000000-0000-0000-0000-000000000005';
\ir ../sql/15_family_members_kind_indexes.sql
do $$
begin
  assert exists (select 1 from pg_constraint where conname = 'family_members_kind_check' and not convalidated),
    'check stays NOT VALID';
  raise notice 'ok   SQL 15 leaves the CHECK NOT VALID with bad values';
end $$;
update public.family_members set kind = 'human' where id = 'a5000000-0000-0000-0000-000000000005';
\ir ../sql/15_family_members_kind_indexes.sql
do $$
begin
  assert (select convalidated from pg_constraint where conname = 'family_members_kind_check'), 'validated on re-run';
  raise notice 'ok   SQL 15 validates the CHECK on re-run';
end $$;

\echo 30_family_members_kind_test: all assertions passed
