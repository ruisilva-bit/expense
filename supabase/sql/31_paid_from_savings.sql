-- SQL 31: transactions.paid_from_savings — an ordinary expense paid with savings.
--
--   * Column transactions.paid_from_savings boolean NOT NULL DEFAULT false. A flagged expense does not
--     count against the monthly fixed budget in the dashboard ("Por categoria", spent/available, 6
--     months, analysis); it shows in the separate card "Pago com poupanças" (with the goal "spend"
--     rows). It is metadata only: no goal link, no goal_move_type, balances behave as for any expense.
--   * Back-fill (data, once per family): every previous expense of the categories named EXACTLY
--     'Terreno 🏡' or 'Manutenção Carro' that is not a goal movement (goal_move_type is null) gets
--     paid_from_savings = true. A name that does not exist in a family is reported (NOTICE) and skipped.
--     The flagged ids (and a 'done' marker per family) are recorded in public.paid_from_savings_backfill
--     (deny-all: RLS on, no policy, no grants to anon/authenticated). A family already there is skipped, so a re-run
--     never re-flags a row the user unmarked in the app, nor flags expenses created after the first run.
--
-- Idempotent. Apply in the SQL Editor (one transaction), after SQL 30, BEFORE the code that selects the
-- column (/api/dashboard, /api/transactions).
-- Rollback: supabase/sql/rollback/31_paid_from_savings.sql (drops the column and the backup table: the
-- flags, including the ones set in the app, are LOST; re-applying 31 runs the back-fill again).
--
-- Check (staging): select c.name, count(*) from public.transactions t join public.categories c on c.id = t.category_id
--                   where t.paid_from_savings group by c.name;

alter table public.transactions add column if not exists paid_from_savings boolean not null default false;

-- kind 'flagged': transaction_id = a row this file flagged; kind 'done': transaction_id = the family id
-- (marker written when the family has been processed, even if nothing matched).
create table if not exists public.paid_from_savings_backfill (
  transaction_id uuid primary key,
  family_id uuid not null,
  kind text not null default 'flagged' check (kind in ('flagged', 'done')),
  category_name text,
  created_at timestamptz not null default now()
);
alter table public.paid_from_savings_backfill enable row level security;
revoke all on public.paid_from_savings_backfill from public, anon, authenticated;

do $$
declare
  c_names constant text[] := array['Terreno 🏡', 'Manutenção Carro'];
  v_family uuid;
  v_name text;
  v_count bigint;
begin
  for v_family in select f.id from public.families f order by f.id loop
    if exists (select 1 from public.paid_from_savings_backfill b where b.family_id = v_family) then
      raise notice 'SQL 31: família % já tratada, nada a fazer', v_family;
      continue;
    end if;
    foreach v_name in array c_names loop
      if not exists (select 1 from public.categories c where c.family_id = v_family and c.name = v_name) then
        raise notice 'SQL 31: família % não tem a categoria "%", ignorada', v_family, v_name;
        continue;
      end if;
      with flagged as (
        update public.transactions t
           set paid_from_savings = true
         where t.family_id = v_family
           and t.type::text = 'expense'
           and t.goal_move_type is null
           and not t.paid_from_savings
           and t.category_id in (select c.id from public.categories c where c.family_id = v_family and c.name = v_name)
        returning t.id
      ), recorded as (
        insert into public.paid_from_savings_backfill (transaction_id, family_id, category_name)
        select id, v_family, v_name from flagged
        on conflict (transaction_id) do nothing
        returning 1
      )
      select count(*) into v_count from recorded;
      raise notice 'SQL 31: família %, "%": % despesas marcadas como pagas com poupanças', v_family, v_name, v_count;
    end loop;
    insert into public.paid_from_savings_backfill (transaction_id, family_id, kind)
    values (v_family, v_family, 'done')
    on conflict (transaction_id) do nothing;
  end loop;
end $$;
