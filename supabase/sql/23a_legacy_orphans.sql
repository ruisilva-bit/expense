-- 23a — Legacy orphans blocking SQL 23/23b (found on the staging copy of production, 2026-12-15).
--
-- Production has legacy `accounts` rows with no matching `bank_accounts` row (created before
-- bank_accounts existed). Rows pointing at them stop SQL 23 from re-pointing two FKs to
-- bank_accounts, and SQL 23b then refuses to run:
--   * account_members rows on those accounts  -> they grant access to accounts the app can't show.
--   * loans.account_id on those accounts      -> the app already hides such loans (visibility is by
--                                                bank account), so they are invisible today.
--
-- What this does (no data is lost, everything is copied to backup tables first):
--   1. copies and deletes the orphan account_members rows;
--   2. copies and sets loans.account_id = NULL on orphan loans (the loan row stays, still invisible).
--
-- ORDER: 23 -> 23a -> 23 again (now re-points the remaining FKs) -> 23b -> ...
-- Needs SQL 23 first (it drops NOT NULL on loans.account_id). Idempotent.
-- Rollback: supabase/sql/rollback/23a_legacy_orphans.sql

do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'loans' and column_name = 'account_id' and is_nullable = 'NO'
  ) then
    raise exception 'SQL 23a: loans.account_id is still NOT NULL. Apply SQL 23 first.';
  end if;
end $$;

create table if not exists public.legacy_orphan_account_members_backup (like public.account_members);
create table if not exists public.legacy_orphan_loans_backup (loan_id uuid primary key, account_id uuid not null, backed_up_at timestamptz not null default now());
alter table public.legacy_orphan_account_members_backup enable row level security;
alter table public.legacy_orphan_loans_backup enable row level security;
revoke all on public.legacy_orphan_account_members_backup, public.legacy_orphan_loans_backup from anon, authenticated;

insert into public.legacy_orphan_account_members_backup
select m.* from public.account_members m
 where not exists (select 1 from public.bank_accounts b where b.id = m.account_id)
   and not exists (select 1 from public.legacy_orphan_account_members_backup x where x.id = m.id);

delete from public.account_members m
 where not exists (select 1 from public.bank_accounts b where b.id = m.account_id);

insert into public.legacy_orphan_loans_backup (loan_id, account_id)
select l.id, l.account_id from public.loans l
 where l.account_id is not null
   and not exists (select 1 from public.bank_accounts b where b.id = l.account_id)
on conflict (loan_id) do nothing;

update public.loans l set account_id = null
 where l.account_id is not null
   and not exists (select 1 from public.bank_accounts b where b.id = l.account_id);
