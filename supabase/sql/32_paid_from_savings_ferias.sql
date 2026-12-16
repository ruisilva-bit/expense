-- SQL 32: marks the previous expenses of the category 'Férias 🏖️✈️' as paid with savings (like SQL 31 did
-- for 'Terreno 🏡' and 'Manutenção Carro').
--
--   * Requires SQL 31 (transactions.paid_from_savings and public.paid_from_savings_backfill): raises an
--     exception otherwise.
--   * Back-fill (data, once per family): every expense (type = 'expense', goal_move_type is null, not
--     already flagged) of the category named EXACTLY 'Férias 🏖️✈️' gets paid_from_savings = true. A family
--     without that category is reported (NOTICE) and skipped (only the marker is written).
--   * Each flagged id is recorded in public.paid_from_savings_backfill (kind 'flagged', category_name).
--     Once per family: a marker row (kind 'done', transaction_id = md5('sql32:' || family_id)::uuid, distinct
--     from SQL 31's marker, which is the family id) makes a re-run a no-op, so a row the user unmarked in
--     the app is not flagged again and expenses created later are untouched.
--
-- Idempotent. Apply in the SQL Editor (one transaction), after SQL 31.
-- Rollback: supabase/sql/rollback/32_paid_from_savings_ferias.sql (BEFORE rollback 31).
--
-- Check (staging): select count(*) from public.transactions t join public.categories c on c.id = t.category_id
--                   where t.paid_from_savings and c.name = 'Férias 🏖️✈️';   -- 20

do $$
declare
  c_name constant text := 'Férias 🏖️✈️';
  v_family uuid;
  v_marker uuid;
  v_count bigint;
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'transactions' and column_name = 'paid_from_savings')
     or to_regclass('public.paid_from_savings_backfill') is null then
    raise exception 'SQL 32 requires SQL 31 (transactions.paid_from_savings and public.paid_from_savings_backfill)';
  end if;

  for v_family in select f.id from public.families f order by f.id loop
    v_marker := md5('sql32:' || v_family::text)::uuid;
    if exists (select 1 from public.paid_from_savings_backfill b where b.transaction_id = v_marker) then
      raise notice 'SQL 32: família % já tratada, nada a fazer', v_family;
      continue;
    end if;
    if not exists (select 1 from public.categories c where c.family_id = v_family and c.name = c_name) then
      raise notice 'SQL 32: família % não tem a categoria "%", ignorada', v_family, c_name;
    else
      with flagged as (
        update public.transactions t
           set paid_from_savings = true
         where t.family_id = v_family
           and t.type::text = 'expense'
           and t.goal_move_type is null
           and not t.paid_from_savings
           and t.category_id in (select c.id from public.categories c where c.family_id = v_family and c.name = c_name)
        returning t.id
      ), recorded as (
        insert into public.paid_from_savings_backfill (transaction_id, family_id, kind, category_name)
        select id, v_family, 'flagged', c_name from flagged
        on conflict (transaction_id) do nothing
        returning 1
      )
      select count(*) into v_count from recorded;
      raise notice 'SQL 32: família %, "%": % despesas marcadas como pagas com poupanças', v_family, c_name, v_count;
    end if;
    insert into public.paid_from_savings_backfill (transaction_id, family_id, kind)
    values (v_marker, v_family, 'done')
    on conflict (transaction_id) do nothing;
  end loop;
end $$;
