-- Rollback of 23a: puts the orphan rows back from the backup tables.
-- Only works while account_members/loans FKs still accept legacy `accounts` ids, i.e. after
-- rolling back SQL 23 (rollback/23 re-points the FKs to `accounts`). Order: rollback 23b -> 23 -> 23a.

insert into public.account_members
select b.* from public.legacy_orphan_account_members_backup b
 where not exists (select 1 from public.account_members m where m.id = b.id);

update public.loans l set account_id = b.account_id
  from public.legacy_orphan_loans_backup b
 where l.id = b.loan_id and l.account_id is null;

-- Backup tables are kept on purpose; drop them by hand once no longer needed:
-- drop table public.legacy_orphan_account_members_backup, public.legacy_orphan_loans_backup;
