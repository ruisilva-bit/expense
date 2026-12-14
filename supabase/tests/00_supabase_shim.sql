-- Minimal Supabase shim for running supabase/sql/* on a plain, DISPOSABLE PostgreSQL (16+).
-- NEVER run this against a real Supabase project: it creates schema auth and roles that Supabase
-- already owns. It only imitates what the repo's SQL needs; it does not change their semantics.

-- Roles (cluster-wide; created only if missing).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

-- gen_random_uuid() is core since PG 13; pgcrypto is also enabled on Supabase.
create extension if not exists pgcrypto;

create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key,
  email text,
  raw_app_meta_data jsonb,
  raw_user_meta_data jsonb
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

-- Supabase grants everything in schema public to the API roles by default (that is why every
-- financial RPC must REVOKE explicitly). Imitate it so the REVOKEs in supabase/sql/* are tested.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
