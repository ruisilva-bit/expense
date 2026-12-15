-- Rollback of SQL 29 (T705). Idempotent. Undoes the data migration from its backup tables
-- (accounts_owner_migration_backup, legacy_salary_move_backup), then drops them:
--   * deletes the seeded rules/settings (only the rows 29 inserted);
--   * deletes the accounts "Rui" / "Jéssica" 29 created (and their account_members) — REFUSED with
--     "rollback 29: …" if any transaction, transfer, goal, recurring row or loan points at either one
--     through any of its account columns (bank_account_id, legacy account_id, source/dest), since
--     several of those FKs cascade on delete;
--   * puts the moved salaries back on their original accounts;
--   * restores the previous target/deadline of "Fundo de Emergência" and is_annual of the 5 goals,
--     and goals.target_amount NOT NULL if 29 dropped it (only when no goal has a null target);
--   * un-archives the 3 old accounts and gives the Conjunta back its old name and owner.
-- Balances were never touched by 29, so they are not touched here. Revert the code first.
-- One statement (a DO block); with no backup table it only raises a NOTICE.

do $$
declare
  r record;
  v_ref record;
  v_uses bigint;
  v_n bigint;
  v_detail text;
begin
  if to_regclass('public.accounts_owner_migration_backup') is null then
    drop table if exists public.legacy_salary_move_backup;
    raise notice 'rollback 29: nada a reverter (sem tabela de backup)';
    return;
  end if;

  -- ---------------------------------------------------------------- created accounts must be unused
  for r in
    select x.object_id as id, coalesce(b.name, x.previous->>'name') as name
      from public.accounts_owner_migration_backup x
      left join public.bank_accounts b on b.id = x.object_id
     where x.kind = 'created_account'
  loop
    -- Every table/column that can point at the account (legacy columns included), counted only
    -- where the column exists: one row counts once even if several of its columns match.
    v_uses := 0;
    v_detail := '';
    for v_ref in
      select v.tbl, string_agg(format('%I = $1', c.column_name), ' or ' order by c.column_name) as cond
        from (values ('transactions'), ('transfers'), ('goals'), ('recurring_transactions'), ('loans')) as v(tbl)
        join information_schema.columns c
          on c.table_schema = 'public' and c.table_name = v.tbl
         and c.column_name in ('bank_account_id', 'account_id', 'source_account_id', 'dest_account_id')
       group by v.tbl
       order by v.tbl
    loop
      execute format('select count(*) from public.%I where %s', v_ref.tbl, v_ref.cond) into v_n using r.id;
      if v_n > 0 then
        v_uses := v_uses + v_n;
        v_detail := v_detail || format(' %s=%s', v_ref.tbl, v_n);
      end if;
    end loop;
    if v_uses > 0 then
      raise exception 'rollback 29: a conta "%" (%) está em uso (% linha(s):%); mova-as ou apague-as antes de reverter',
        r.name, r.id, v_uses, v_detail;
    end if;
  end loop;

  -- ---------------------------------------------------------------- seeded rules and settings
  delete from public.monthly_close_goal_rules g
   using public.accounts_owner_migration_backup x
   where x.kind = 'goal_rule' and g.goal_id = x.object_id;
  delete from public.monthly_close_account_rules a
   using public.accounts_owner_migration_backup x
   where x.kind = 'account_rule' and a.bank_account_id = x.object_id;
  delete from public.monthly_close_settings s
   using public.accounts_owner_migration_backup x
   where x.kind = 'settings' and s.family_id = x.object_id;

  -- ---------------------------------------------------------------- created accounts
  delete from public.account_members m
   using public.accounts_owner_migration_backup x
   where x.kind = 'account_member' and m.id = x.object_id;
  delete from public.bank_accounts b
   using public.accounts_owner_migration_backup x
   where x.kind = 'created_account' and b.id = x.object_id;

  -- ---------------------------------------------------------------- salaries back
  if to_regclass('public.legacy_salary_move_backup') is not null then
    update public.transactions t set bank_account_id = s.bank_account_id
      from public.legacy_salary_move_backup s
     where t.id = s.transaction_id and t.bank_account_id is distinct from s.bank_account_id;
  end if;

  -- ---------------------------------------------------------------- goals
  update public.goals g
     set target_amount = (x.previous->>'target_amount')::numeric,
         deadline = (x.previous->>'deadline')::date
    from public.accounts_owner_migration_backup x
   where x.kind = 'goal_target' and g.id = x.object_id;
  update public.goals g
     set is_annual = (x.previous->>'is_annual')::boolean
    from public.accounts_owner_migration_backup x
   where x.kind = 'goal_annual' and g.id = x.object_id;
  if exists (select 1 from public.accounts_owner_migration_backup where kind = 'goals_target_amount_not_null') then
    if exists (select 1 from public.goals where target_amount is null) then
      raise notice 'rollback 29: há poupanças sem objetivo; goals.target_amount fica sem NOT NULL';
    else
      alter table public.goals alter column target_amount set not null;
    end if;
  end if;

  -- ---------------------------------------------------------------- old accounts and Conjunta
  update public.bank_accounts b
     set archived_at = (x.previous->>'archived_at')::timestamptz
    from public.accounts_owner_migration_backup x
   where x.kind = 'archived_account' and b.id = x.object_id;
  update public.bank_accounts b
     set name = x.previous->>'name',
         owner_member_id = (x.previous->>'owner_member_id')::uuid
    from public.accounts_owner_migration_backup x
   where x.kind = 'conjunta' and b.id = x.object_id;

  drop table public.legacy_salary_move_backup;
  drop table public.accounts_owner_migration_backup;

  perform pg_notify('pgrst', 'reload schema');
  raise notice 'rollback 29: migração revertida';
end $$;
