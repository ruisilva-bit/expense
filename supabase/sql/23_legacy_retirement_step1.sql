-- SQL 23 (T406): legacy retirement, step 1. Idempotent. Nothing is deleted and no row changes.
--
-- Part A (this file) lets the code stop writing the legacy columns and the `accounts` mirror (T407):
--   1. Re-points the foreign keys that reference the legacy mirror public.accounts(id) to
--      public.bank_accounts(id), for account_members.account_id, transactions.account_id,
--      goals.account_id and loans.account_id. The ids coincide because the mirror is created with the
--      same UUID as the bank account (ensureLegacyAccountForBankAccount / the RPCs of 17/19/20/21b).
--      The existing constraints are found through pg_constraint (the real names may differ from the ones
--      SQL 01 generates), dropped, and the new one is added NOT VALID and then VALIDATEd in a separate
--      statement. ON DELETE actions are the ones of SQL 01 (cascade; goals: set null).
--      ORPHAN CHECK per column, before touching its FK: rows whose id does not exist in bank_accounts.
--      If there are any, a NOTICE with the count is raised and that FK is NOT re-pointed (the old one
--      stays); no data is ever deleted. The query to inspect them by hand (replace table/column):
--        select t.* from public.account_members t
--         where t.account_id is not null
--           and not exists (select 1 from public.bank_accounts b where b.id = t.account_id);
--   2. DROP NOT NULL on the legacy columns: transactions.account_id/user_id/category, goals.user_id,
--      loans.account_id. (No-op for columns that are already nullable or do not exist.)
--
-- The current code and the RPCs keep working unchanged: the columns are still written (T407 stops that;
-- its function changes go in a later part B of this file, without a new number).
-- Rollback: supabase/sql/rollback/23_legacy_retirement_step1.sql.
-- CP0 (to confirm against the real database): the FK names, and that these columns hold bank_accounts ids.

do $$
declare
  r record;
  v_att smallint;
  v_old text;
  v_new_exists boolean;
  v_new_valid boolean;
  v_orphans bigint;
begin
  if to_regclass('public.bank_accounts') is null then
    raise notice 'SQL 23: public.bank_accounts does not exist; FKs not re-pointed';
    return;
  end if;

  for r in
    select * from (values
      ('account_members', 'account_id', 'account_members_bank_account_fk',  'cascade'),
      ('transactions',    'account_id', 'transactions_account_id_bank_fk',   'cascade'),
      ('goals',           'account_id', 'goals_account_id_bank_fk',          'set null'),
      ('loans',           'account_id', 'loans_account_id_bank_fk',          'cascade')
    ) as v(tbl, col, new_name, on_delete)
  loop
    if to_regclass(format('public.%I', r.tbl)) is null then
      raise notice 'SQL 23: table % not found, skipped', r.tbl;
      continue;
    end if;
    select a.attnum into v_att from pg_attribute a
     where a.attrelid = format('public.%I', r.tbl)::regclass and a.attname = r.col and not a.attisdropped;
    if v_att is null then
      raise notice 'SQL 23: column %.% not found, skipped', r.tbl, r.col;
      continue;
    end if;

    -- Stable view of the table while we check and swap (writers wait; reads are not blocked).
    execute format('lock table public.%I in share row exclusive mode', r.tbl);

    select c.convalidated, true into v_new_valid, v_new_exists
      from pg_constraint c
     where c.conrelid = format('public.%I', r.tbl)::regclass and c.contype = 'f'
       and c.confrelid = 'public.bank_accounts'::regclass and c.conkey = array[v_att]
     limit 1;
    v_new_exists := coalesce(v_new_exists, false);

    if not v_new_exists then
      execute format('select count(*) from public.%I t where t.%I is not null
                        and not exists (select 1 from public.bank_accounts b where b.id = t.%I)',
                     r.tbl, r.col, r.col) into v_orphans;
      if v_orphans > 0 then
        raise notice 'SQL 23: % orphan row(s) in %.% (id not in bank_accounts): FK NOT re-pointed, nothing deleted',
          v_orphans, r.tbl, r.col;
        continue;
      end if;
    end if;

    -- Drop every FK of this column that references the legacy mirror (whatever its name).
    if to_regclass('public.accounts') is not null then
      for v_old in
        select c.conname from pg_constraint c
         where c.conrelid = format('public.%I', r.tbl)::regclass and c.contype = 'f'
           and c.confrelid = 'public.accounts'::regclass and c.conkey = array[v_att]
      loop
        execute format('alter table public.%I drop constraint %I', r.tbl, v_old);
        raise notice 'SQL 23: dropped %.% (referenced accounts)', r.tbl, v_old;
      end loop;
    end if;

    if not v_new_exists then
      execute format('alter table public.%I add constraint %I foreign key (%I) references public.bank_accounts(id) on delete %s not valid',
                     r.tbl, r.new_name, r.col, r.on_delete);
      v_new_valid := false;
    end if;
    if not v_new_valid then
      -- Separate statement from the ADD (ADD ... NOT VALID takes only a brief lock).
      execute format('alter table public.%I validate constraint %I', r.tbl,
                     coalesce((select c.conname from pg_constraint c
                                where c.conrelid = format('public.%I', r.tbl)::regclass and c.contype = 'f'
                                  and c.confrelid = 'public.bank_accounts'::regclass and c.conkey = array[v_att]
                                limit 1), r.new_name));
    end if;
    raise notice 'SQL 23: %.% now references bank_accounts(id)', r.tbl, r.col;
  end loop;
end $$;

-- Legacy columns become nullable (no-op if they already are).
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('transactions', 'account_id'), ('transactions', 'user_id'), ('transactions', 'category'),
      ('goals', 'user_id'), ('loans', 'account_id')
    ) as v(tbl, col)
  loop
    if exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = r.tbl and column_name = r.col
                  and is_nullable = 'NO') then
      execute format('alter table public.%I alter column %I drop not null', r.tbl, r.col);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
