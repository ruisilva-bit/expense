-- Rollback of SQL 23 (T406). Idempotent. Run BEFORE rollback/22 (and the older rollbacks).
--
-- 1. Re-creates the original FKs to the legacy mirror public.accounts(id) (names as SQL 01) and drops
--    the ones SQL 23 added. A FK is only swapped back if every id exists in public.accounts (the mirror);
--    otherwise a NOTICE is raised and the bank_accounts FK stays. Nothing is deleted.
-- 2. SET NOT NULL on the columns SQL 23 relaxed, only when the column has no NULLs (otherwise NOTICE,
--    the column stays nullable). Note: columns that were already nullable before SQL 23 in the real
--    database also get NOT NULL back if they have no NULLs.
-- Code written for T407 (no legacy writes) must be reverted (`git revert`) before applying this.

do $$
declare
  r record;
  v_att smallint;
  v_con text;
  v_has_old boolean;
  v_orphans bigint;
begin
  if to_regclass('public.accounts') is null then
    raise notice 'rollback 23: public.accounts does not exist; FKs untouched';
    return;
  end if;

  for r in
    select * from (values
      ('account_members', 'account_id', 'account_members_account_id_fkey', 'cascade'),
      ('transactions',    'account_id', 'transactions_account_id_fkey',     'cascade'),
      ('goals',           'account_id', 'goals_account_id_fkey',            'set null'),
      ('loans',           'account_id', 'loans_account_id_fkey',            'cascade')
    ) as v(tbl, col, old_name, on_delete)
  loop
    if to_regclass(format('public.%I', r.tbl)) is null then continue; end if;
    select a.attnum into v_att from pg_attribute a
     where a.attrelid = format('public.%I', r.tbl)::regclass and a.attname = r.col and not a.attisdropped;
    if v_att is null then continue; end if;

    select exists (select 1 from pg_constraint c
                    where c.conrelid = format('public.%I', r.tbl)::regclass and c.contype = 'f'
                      and c.confrelid = 'public.accounts'::regclass and c.conkey = array[v_att])
      into v_has_old;
    if v_has_old then continue; end if;   -- already on the legacy FK

    execute format('lock table public.%I in share row exclusive mode', r.tbl);
    execute format('select count(*) from public.%I t where t.%I is not null
                      and not exists (select 1 from public.accounts a where a.id = t.%I)',
                   r.tbl, r.col, r.col) into v_orphans;
    if v_orphans > 0 then
      raise notice 'rollback 23: % row(s) in %.% have no row in accounts: FK kept on bank_accounts, nothing deleted',
        v_orphans, r.tbl, r.col;
      continue;
    end if;

    for v_con in
      select c.conname from pg_constraint c
       where c.conrelid = format('public.%I', r.tbl)::regclass and c.contype = 'f'
         and c.confrelid = 'public.bank_accounts'::regclass and c.conkey = array[v_att]
    loop
      execute format('alter table public.%I drop constraint %I', r.tbl, v_con);
    end loop;
    execute format('alter table public.%I add constraint %I foreign key (%I) references public.accounts(id) on delete %s not valid',
                   r.tbl, r.old_name, r.col, r.on_delete);
    execute format('alter table public.%I validate constraint %I', r.tbl, r.old_name);
    raise notice 'rollback 23: %.% references accounts(id) again', r.tbl, r.col;
  end loop;
end $$;

do $$
declare
  r record;
  v_nulls bigint;
begin
  for r in
    select * from (values
      ('transactions', 'account_id'), ('transactions', 'user_id'), ('transactions', 'category'),
      ('goals', 'user_id'), ('loans', 'account_id')
    ) as v(tbl, col)
  loop
    if exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = r.tbl and column_name = r.col
                  and is_nullable = 'YES') then
      execute format('select count(*) from public.%I where %I is null', r.tbl, r.col) into v_nulls;
      if v_nulls = 0 then
        execute format('alter table public.%I alter column %I set not null', r.tbl, r.col);
      else
        raise notice 'rollback 23: %.% has % NULL row(s): stays nullable', r.tbl, r.col, v_nulls;
      end if;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
