-- SQL 26 (T604): dashboard_totals_v1 — the period totals of the dashboard aggregated in SQL (F-11: the
-- dashboard summed at most 1000 rows, `.limit(1000)` in /api/dashboard, so long periods were truncated).
--
-- Returns the SIX buckets of src/lib/financial-totals.ts (FinancialTotals) — the client keeps deriving
-- "total recebido" and "líquido" with calculateTotalReceived / calculateNetBalance — for the whole period
-- and per calendar month (by_month):
--   { "income", "spent", "account_transfer_out", "account_transfer_in", "goal_transfer_out",
--     "goal_transfer_in", "by_month": [ { "month": "YYYY-MM-01", <same six keys> } ] }
--
-- Classification of a row = EXACTLY the /api/dashboard mapping + addFinancialTransaction (T604 parity,
-- reference implementation: src/lib/dashboard-totals.ts):
--   * metadata per field: the SQL 21 column first, the description tag when the column is NULL
--     (src/lib/tx-meta.ts; same strict regexes, tags are case-sensitive);
--   * goal movement = goal_id AND goal_move_type both present:
--       spend → spent (whatever transactions.type is); allocate → goal_transfer_out; release → goal_transfer_in;
--   * otherwise lower(type): 'expense' → spent; 'income' → income; anything else is a transfer whose side is
--       transfer_in → dest / transfer_out → source (legacy types), else (only when the row has a transfer
--       id, column or tag) the transfer_side column / tag side, else the transfers row (bank_account_id = dest_account_id → dest, = source_account_id → source;
--       dest wins when both), else the description ('transfer to' → source, 'transfer from' → dest);
--       source → account_transfer_out, dest → account_transfer_in, no side → not counted.
--   * loan rows have no special rule (counted by their type, as in the dashboard).
-- Scope: family p_family_id, bank_account_id in p_account_ids (the caller passes the accounts the user may
-- see, or the selected subset of them), p_from <= date <= p_to (each bound optional, NULL = open).
-- Member filter (src/lib/member-tags.ts matchesMemberFilter): with a non-empty p_member_ids, a row counts
-- when one of its effective members is in the list; effective members = the ids of the first
-- [members:...] tag (case-insensitive, split by ',', trimmed, kept when they match ^[0-9a-fA-F-]{36}$),
-- or assigned_to when the tag has none. p_member_ids is text[] so the comparison is the exact string
-- comparison of the TypeScript (a malformed id matches nothing instead of failing a uuid cast).
-- No row limit: the aggregation is in SQL.
--
-- SECURITY DEFINER, search_path fixed, EXECUTE only for service_role (the Next.js server; it checks the
-- family membership and the account visibility before calling). Read-only (STABLE).
-- Idempotent (CREATE OR REPLACE). Apply after SQL 21 (metadata columns), BEFORE deploying the T604 code
-- (the code falls back to the old row-based totals while the function is missing: PGRST202).
-- Rollback: supabase/sql/rollback/26_dashboard_totals_v1.sql.

create or replace function public.dashboard_totals_v1(
  p_family_id uuid,
  p_account_ids uuid[],
  p_from date,
  p_to date,
  p_member_ids text[] default null
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with scoped as (
    select
      coalesce(t.amount, 0)::numeric as amount,
      date_trunc('month', t.date)::date as month,
      lower(t.type::text) as kind,
      coalesce(t.description, '') as descr,
      t.bank_account_id,
      coalesce(t.goal_id::text,
               (regexp_match(coalesce(t.description, ''),
                 '\[goal:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]'))[1]) as goal_id,
      coalesce(case when t.goal_move_type in ('allocate', 'release', 'spend') then t.goal_move_type end,
               (regexp_match(coalesce(t.description, ''), '\[goal-move:(allocate|release|spend)\]'))[1]) as move_type,
      coalesce(t.transfer_id::text, tr_tag.m[1]) as transfer_id,
      coalesce(case when t.transfer_side in ('source', 'dest') then t.transfer_side end, tr_tag.m[2]) as meta_side
    from public.transactions t
    cross join lateral (
      select regexp_match(coalesce(t.description, ''),
        '\[transfer:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?::(source|dest))?\]') as m
    ) tr_tag
    cross join lateral (
      select array(
        select x
          from unnest(string_to_array((regexp_match(t.description, '\[members:([^\]]+)\]', 'i'))[1], ',')) as e(raw)
         cross join lateral (select btrim(e.raw, E' \t\r\n\f\v') as x) n
         where n.x ~ '^[0-9a-fA-F-]{36}$'
      ) as ids
    ) mt
    where t.family_id = p_family_id
      and t.bank_account_id = any (coalesce(p_account_ids, '{}'::uuid[]))
      and (p_from is null or t.date >= p_from)
      and (p_to is null or t.date <= p_to)
      and (
        coalesce(cardinality(p_member_ids), 0) = 0
        or (case
              when cardinality(mt.ids) > 0 then mt.ids
              when t.assigned_to is not null then array[t.assigned_to::text]
              else '{}'::text[]
            end) && p_member_ids
      )
  ),
  classified as (
    select
      s.amount,
      s.month,
      case
        when s.goal_id is not null and s.move_type = 'spend' then 'spent'
        when s.goal_id is not null and s.move_type = 'allocate' then 'goal_out'
        when s.goal_id is not null and s.move_type = 'release' then 'goal_in'
        when s.kind = 'expense' then 'spent'
        when s.kind = 'income' then 'income'
        else
          case coalesce(
                 case s.kind when 'transfer_in' then 'dest' when 'transfer_out' then 'source' end,
                 case when s.transfer_id is not null then s.meta_side end,
                 (select case
                           when s.bank_account_id = tr.dest_account_id then 'dest'
                           when s.bank_account_id = tr.source_account_id then 'source'
                         end
                    from public.transfers tr
                   where s.transfer_id is not null and tr.id = s.transfer_id::uuid),
                 case
                   when strpos(lower(s.descr), 'transfer to') > 0 then 'source'
                   when strpos(lower(s.descr), 'transfer from') > 0 then 'dest'
                 end)
            when 'source' then 'account_out'
            when 'dest' then 'account_in'
          end
      end as bucket
    from scoped s
  ),
  monthly as (
    select
      c.month,
      coalesce(sum(c.amount) filter (where c.bucket = 'income'), 0) as income,
      coalesce(sum(c.amount) filter (where c.bucket = 'spent'), 0) as spent,
      coalesce(sum(c.amount) filter (where c.bucket = 'account_out'), 0) as account_transfer_out,
      coalesce(sum(c.amount) filter (where c.bucket = 'account_in'), 0) as account_transfer_in,
      coalesce(sum(c.amount) filter (where c.bucket = 'goal_out'), 0) as goal_transfer_out,
      coalesce(sum(c.amount) filter (where c.bucket = 'goal_in'), 0) as goal_transfer_in
    from classified c
    where c.bucket is not null
    group by c.month
  )
  select jsonb_build_object(
    'income', coalesce(sum(m.income), 0),
    'spent', coalesce(sum(m.spent), 0),
    'account_transfer_out', coalesce(sum(m.account_transfer_out), 0),
    'account_transfer_in', coalesce(sum(m.account_transfer_in), 0),
    'goal_transfer_out', coalesce(sum(m.goal_transfer_out), 0),
    'goal_transfer_in', coalesce(sum(m.goal_transfer_in), 0),
    'by_month', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'month', to_char(m.month, 'YYYY-MM-DD'),
          'income', m.income,
          'spent', m.spent,
          'account_transfer_out', m.account_transfer_out,
          'account_transfer_in', m.account_transfer_in,
          'goal_transfer_out', m.goal_transfer_out,
          'goal_transfer_in', m.goal_transfer_in
        ) order by m.month
      ) filter (where m.month is not null),
      '[]'::jsonb)
  )
  from monthly m
$$;

revoke all on function public.dashboard_totals_v1(uuid, uuid[], date, date, text[]) from public, anon, authenticated;
grant execute on function public.dashboard_totals_v1(uuid, uuid[], date, date, text[]) to service_role;

notify pgrst, 'reload schema';
