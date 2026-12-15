-- SQL 29 (T705): accounts Conjunta / Rui / Jéssica and the initial monthly-close rules.
--
-- Data migration for the one production family (names verified on the staging copy):
--   1. "Novo Banco" → name 'Conjunta', owner_member_id = null (shared account).
--   2. "Moey", "Moey Jé 🐢" and "Santander" → archived_at = now() (kept, not deleted).
--   3. The incomes with the income category "Salário" on those 3 accounts (8 rows in production) move
--      to the Conjunta; the original account of each row is kept in legacy_salary_move_backup.
--   4. New accounts "Rui" and "Jéssica" (balance 0), owner_member_id = the members "Rui Silva" /
--      "Jéssica"; both users are added to account_members of both accounts.
--   5. "Fundo de Emergência": target_amount = null, deadline = null (it receives the remainder).
--      goals.target_amount loses its NOT NULL if it still has it (the CHECK > 0 stays).
--   6. is_annual = true on "Selo Audi", "Seguro Audi", "Seguro Moto", "Selo Opel", "Seguro Opel".
--   7. Rules: settings (remainder = Fundo de Emergência, events = "Presentes/Eventos do mês"),
--      accounts Conjunta 650 / Rui 150 / Jéssica 150, goals Férias 120 / Manutenção Carros 55.
--      Inserted only if absent (an existing rule is never overwritten).
--   8. Balances are NOT touched: the user adjusts them on the Accounts screen ("ajustar saldo").
--
-- The family is the one of the bank account "Novo Banco" (exactly 1 in the database). Every other
-- lookup is by exact name inside that family and must match exactly 1 row, otherwise the whole
-- file fails with "SQL 29: …" naming what is missing or ambiguous, and nothing changes.
-- With no "Novo Banco" and no earlier run it only raises NOTICE 'SQL 29: nada a migrar' and changes
-- nothing (fresh database, local harness).
--
-- Idempotent: every change is recorded in public.accounts_owner_migration_backup (previous values,
-- created rows) and the last step writes a 'done' marker; a second run sees it and does nothing.
-- Both backup tables are deny-all (RLS on, no policy, no grants to anon/authenticated).
--
-- Needs SQL 27 (columns and rule tables) and SQL 23 (account_members.account_id → bank_accounts).
-- Apply in the SQL Editor (one transaction), after SQL 28.
-- Rollback: supabase/sql/rollback/29_accounts_owner_migration.sql (uses the backup tables).
--
-- The whole file is ONE statement (a DO block), so a failure is reported as that single error.

do $$
declare
  c_old_names constant text[] := array['Moey', 'Moey Jé 🐢', 'Santander'];
  c_annual constant text[] := array['Selo Audi', 'Seguro Audi', 'Seguro Moto', 'Selo Opel', 'Seguro Opel'];
  v_count int;
  v_family uuid;
  v_conj uuid;
  v_old uuid[] := '{}';
  v_name text;
  v_id uuid;
  v_salary_cat uuid;
  v_rui_member uuid;
  v_jes_member uuid;
  v_rui_user uuid;
  v_jes_user uuid;
  v_rui uuid;
  v_jes uuid;
  v_fundo uuid;
  v_events uuid;
  v_ferias uuid;
  v_manut uuid;
  v_annual uuid[] := '{}';
  v_moved int;
  r record;
begin
  -- ---------------------------------------------------------------- prerequisites
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'bank_accounts' and column_name = 'owner_member_id')
     or to_regclass('public.monthly_close_settings') is null then
    raise exception 'SQL 29: aplique primeiro o SQL 27 (colunas e tabelas do fecho mensal)';
  end if;

  -- ---------------------------------------------------------------- earlier run?
  if to_regclass('public.accounts_owner_migration_backup') is not null then
    if exists (select 1 from public.accounts_owner_migration_backup where kind = 'done') then
      raise notice 'SQL 29: já aplicado, nada a fazer';
      return;
    end if;
    select count(*), min(object_id::text)::uuid, min(family_id::text)::uuid into v_count, v_conj, v_family
      from public.accounts_owner_migration_backup where kind = 'conjunta';
    if v_count > 1 then
      raise exception 'SQL 29: a tabela de backup tem % contas Conjunta (esperava 1)', v_count;
    end if;
  end if;

  -- ---------------------------------------------------------------- the family (from "Novo Banco")
  if v_conj is null then
    select count(*), min(id::text)::uuid, min(family_id::text)::uuid into v_count, v_conj, v_family
      from public.bank_accounts where name = 'Novo Banco';
    if v_count = 0 then
      raise notice 'SQL 29: nada a migrar (não existe a conta "Novo Banco")';
      return;
    elsif v_count > 1 then
      raise exception 'SQL 29: há % contas "Novo Banco" (esperava 1)', v_count;
    end if;
  elsif not exists (select 1 from public.bank_accounts where id = v_conj and family_id = v_family) then
    raise exception 'SQL 29: a conta Conjunta % da execução anterior já não existe', v_conj;
  end if;

  if exists (select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
              where c.conrelid = 'public.account_members'::regclass and c.contype = 'f'
                and c.confrelid = coalesce(to_regclass('public.accounts')::oid, 0::oid) and a.attname = 'account_id') then
    raise exception 'SQL 29: account_members.account_id ainda referencia public.accounts; aplique primeiro o SQL 23';
  end if;

  -- ---------------------------------------------------------------- lookups (exactly 1 each)
  foreach v_name in array c_old_names loop
    select count(*), min(id::text)::uuid into v_count, v_id
      from public.bank_accounts where family_id = v_family and name = v_name;
    if v_count <> 1 then
      raise exception 'SQL 29: esperava 1 conta "%" na família, encontrei %', v_name, v_count;
    end if;
    v_old := v_old || v_id;
  end loop;

  select count(*), min(id::text)::uuid into v_count, v_salary_cat
    from public.categories where family_id = v_family and name = 'Salário' and type::text = 'income';
  if v_count <> 1 then
    raise exception 'SQL 29: esperava 1 categoria de rendimento "Salário" na família, encontrei %', v_count;
  end if;

  select count(*), min(id::text)::uuid, min(user_id::text)::uuid into v_count, v_rui_member, v_rui_user
    from public.family_members where family_id = v_family and name = 'Rui Silva';
  if v_count <> 1 then
    raise exception 'SQL 29: esperava 1 membro "Rui Silva" na família, encontrei %', v_count;
  end if;
  select count(*), min(id::text)::uuid, min(user_id::text)::uuid into v_count, v_jes_member, v_jes_user
    from public.family_members where family_id = v_family and name = 'Jéssica';
  if v_count <> 1 then
    raise exception 'SQL 29: esperava 1 membro "Jéssica" na família, encontrei %', v_count;
  end if;
  if v_rui_user is null or v_jes_user is null then
    raise exception 'SQL 29: os membros "Rui Silva" e "Jéssica" têm de ter utilizador (user_id)';
  end if;

  for r in
    select n.name, count(g.id) as cnt, min(g.id::text)::uuid as id
      from unnest(array['Fundo de Emergência', 'Presentes/Eventos do mês', 'Férias', 'Manutenção Carros'] || c_annual) as n(name)
      left join (public.goals g join public.bank_accounts b on b.id = g.bank_account_id and b.family_id = v_family)
        on g.name = n.name
     group by n.name
  loop
    if r.cnt <> 1 then
      raise exception 'SQL 29: esperava 1 poupança "%" na família, encontrei %', r.name, r.cnt;
    end if;
    case r.name
      when 'Fundo de Emergência' then v_fundo := r.id;
      when 'Presentes/Eventos do mês' then v_events := r.id;
      when 'Férias' then v_ferias := r.id;
      when 'Manutenção Carros' then v_manut := r.id;
      else v_annual := v_annual || r.id;
    end case;
  end loop;

  -- Existing Rui / Jéssica accounts (by owner): 0 → create, 1 → reuse, more → ambiguous.
  select count(*), min(id::text)::uuid into v_count, v_rui
    from public.bank_accounts where family_id = v_family and owner_member_id = v_rui_member;
  if v_count > 1 then
    raise exception 'SQL 29: há % contas do membro "Rui Silva" (esperava 0 ou 1)', v_count;
  end if;
  select count(*), min(id::text)::uuid into v_count, v_jes
    from public.bank_accounts where family_id = v_family and owner_member_id = v_jes_member;
  if v_count > 1 then
    raise exception 'SQL 29: há % contas do membro "Jéssica" (esperava 0 ou 1)', v_count;
  end if;

  -- ---------------------------------------------------------------- backup tables (deny-all)
  create table if not exists public.accounts_owner_migration_backup (
    kind text not null,
    object_id uuid not null,
    family_id uuid not null,
    previous jsonb,
    created_at timestamptz not null default now(),
    primary key (kind, object_id)
  );
  create table if not exists public.legacy_salary_move_backup (
    transaction_id uuid primary key,
    bank_account_id uuid not null,
    created_at timestamptz not null default now()
  );
  alter table public.accounts_owner_migration_backup enable row level security;
  alter table public.legacy_salary_move_backup enable row level security;
  revoke all on public.accounts_owner_migration_backup, public.legacy_salary_move_backup from public, anon, authenticated;

  -- ---------------------------------------------------------------- 1. Conjunta
  insert into public.accounts_owner_migration_backup (kind, object_id, family_id, previous)
  select 'conjunta', b.id, v_family, jsonb_build_object('name', b.name, 'owner_member_id', b.owner_member_id)
    from public.bank_accounts b where b.id = v_conj
  on conflict (kind, object_id) do nothing;
  if found then
    update public.bank_accounts set name = 'Conjunta', owner_member_id = null where id = v_conj;
  end if;

  -- ---------------------------------------------------------------- 2. archive the old accounts
  foreach v_id in array v_old loop
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id, previous)
    select 'archived_account', b.id, v_family, jsonb_build_object('name', b.name, 'archived_at', b.archived_at)
      from public.bank_accounts b where b.id = v_id
    on conflict (kind, object_id) do nothing;
    if found then
      update public.bank_accounts set archived_at = coalesce(archived_at, now()) where id = v_id;
    end if;
  end loop;

  -- ---------------------------------------------------------------- 3. move the salaries
  with moved as (
    insert into public.legacy_salary_move_backup (transaction_id, bank_account_id)
    select t.id, t.bank_account_id from public.transactions t
     where t.type::text = 'income' and t.category_id = v_salary_cat and t.bank_account_id = any(v_old)
    on conflict (transaction_id) do nothing
    returning transaction_id
  )
  update public.transactions t set bank_account_id = v_conj
    from moved m where t.id = m.transaction_id;
  get diagnostics v_moved = row_count;
  raise notice 'SQL 29: % salário(s) movido(s) para a Conjunta', v_moved;

  -- ---------------------------------------------------------------- 4. accounts Rui / Jéssica
  if v_rui is null then
    insert into public.bank_accounts (family_id, name, balance, owner_member_id)
    values (v_family, 'Rui', 0, v_rui_member) returning id into v_rui;
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id, previous)
    values ('created_account', v_rui, v_family, jsonb_build_object('name', 'Rui'));
  end if;
  if v_jes is null then
    insert into public.bank_accounts (family_id, name, balance, owner_member_id)
    values (v_family, 'Jéssica', 0, v_jes_member) returning id into v_jes;
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id, previous)
    values ('created_account', v_jes, v_family, jsonb_build_object('name', 'Jéssica'));
  end if;
  for r in
    insert into public.account_members (account_id, user_id)
    select a, u from unnest(array[v_rui, v_jes]) a cross join unnest(array[v_rui_user, v_jes_user]) u
    on conflict (account_id, user_id) do nothing
    returning id
  loop
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id)
    values ('account_member', r.id, v_family) on conflict (kind, object_id) do nothing;
  end loop;

  -- ---------------------------------------------------------------- 5. Fundo de Emergência
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'goals'
              and column_name = 'target_amount' and is_nullable = 'NO') then
    alter table public.goals alter column target_amount drop not null;
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id, previous)
    values ('goals_target_amount_not_null', v_family, v_family, null) on conflict (kind, object_id) do nothing;
  end if;
  insert into public.accounts_owner_migration_backup (kind, object_id, family_id, previous)
  select 'goal_target', g.id, v_family, jsonb_build_object('target_amount', g.target_amount, 'deadline', g.deadline)
    from public.goals g where g.id = v_fundo
  on conflict (kind, object_id) do nothing;
  if found then
    update public.goals set target_amount = null, deadline = null where id = v_fundo;
  end if;

  -- ---------------------------------------------------------------- 6. annual goals
  foreach v_id in array v_annual loop
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id, previous)
    select 'goal_annual', g.id, v_family, jsonb_build_object('is_annual', g.is_annual)
      from public.goals g where g.id = v_id
    on conflict (kind, object_id) do nothing;
    if found then
      update public.goals set is_annual = true where id = v_id;
    end if;
  end loop;

  -- ---------------------------------------------------------------- 7. rules (only where absent)
  insert into public.monthly_close_settings (family_id, remainder_goal_id, events_goal_id)
  values (v_family, v_fundo, v_events)
  on conflict (family_id) do nothing;
  if found then
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id)
    values ('settings', v_family, v_family) on conflict (kind, object_id) do nothing;
  end if;

  for r in
    insert into public.monthly_close_account_rules (bank_account_id, family_id, fixed_amount)
    values (v_conj, v_family, 650), (v_rui, v_family, 150), (v_jes, v_family, 150)
    on conflict (bank_account_id) do nothing
    returning bank_account_id
  loop
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id)
    values ('account_rule', r.bank_account_id, v_family) on conflict (kind, object_id) do nothing;
  end loop;

  for r in
    insert into public.monthly_close_goal_rules (goal_id, family_id, fixed_amount)
    values (v_ferias, v_family, 120), (v_manut, v_family, 55)
    on conflict (goal_id) do nothing
    returning goal_id
  loop
    insert into public.accounts_owner_migration_backup (kind, object_id, family_id)
    values ('goal_rule', r.goal_id, v_family) on conflict (kind, object_id) do nothing;
  end loop;

  -- ---------------------------------------------------------------- done
  insert into public.accounts_owner_migration_backup (kind, object_id, family_id)
  values ('done', v_family, v_family) on conflict (kind, object_id) do nothing;

  perform pg_notify('pgrst', 'reload schema');
  raise notice 'SQL 29: família % migrada (Conjunta %, Rui %, Jéssica %)', v_family, v_conj, v_rui, v_jes;
end $$;
