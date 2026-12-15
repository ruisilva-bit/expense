-- SQL 25 (T602): monthly budgets per category + category_spend_v1 (spend per category aggregated in SQL).
--
-- category_budgets: one monthly amount per category (unique (category_id)); family_id is stored so the
-- API can list a family's budgets with one filter (the API checks that the category belongs to that
-- family before writing). RLS is ENABLED with NO policy (deny-all, as SQL 24): only the Next.js server
-- (service_role, BYPASSRLS) reads/writes it. SQL 24 is dynamic, so re-running it also covers this table.
--
-- category_spend_v1(p_family_id, p_from, p_to, p_account_ids): sum of the EXPENSES (transactions.type =
-- 'expense') of the family dated p_from..p_to (inclusive) on the given accounts, grouped by category.
-- What is NOT counted as spend:
--   * transfers (type 'transfer' / transfer_in / transfer_out, or any row with transfer_id set);
--   * goal allocate / release movements (stored as type 'transfer'; goal_move_type = 'allocate' | 'release'
--     is excluded too, defensively). A goal 'spend' IS an expense and is counted;
--   * income, and expenses without a category (category_id is null).
-- Loan payments are expenses of their category and are counted. No row limit: the aggregation is in SQL.
--
-- Idempotent (IF NOT EXISTS / CREATE OR REPLACE). Apply in the SQL Editor (one transaction), after SQL 21
-- (needs the transactions.transfer_id / goal_move_type columns) and BEFORE deploying the T602 code.
-- Rollback: supabase/sql/rollback/25_category_budgets.sql (drops the function and the table: budgets are lost).

create table if not exists public.category_budgets (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  monthly_amount numeric(14,2) not null check (monthly_amount > 0),
  created_at timestamptz default now(),
  unique (category_id)
);

create index if not exists category_budgets_family_idx on public.category_budgets (family_id);

-- Deny-all: no policy on purpose (SQL 24).
alter table public.category_budgets enable row level security;

create or replace function public.category_spend_v1(
  p_family_id uuid,
  p_from date,
  p_to date,
  p_account_ids uuid[]
)
returns table (category_id uuid, spent numeric)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select t.category_id, sum(t.amount)::numeric as spent
    from public.transactions t
   where t.family_id = p_family_id
     and t.bank_account_id = any (coalesce(p_account_ids, '{}'::uuid[]))
     and t.type::text = 'expense'
     and t.transfer_id is null
     and (t.goal_move_type is null or t.goal_move_type = 'spend')
     and t.category_id is not null
     and (p_from is null or t.date >= p_from)
     and (p_to is null or t.date <= p_to)
   group by t.category_id
$$;

revoke all on function public.category_spend_v1(uuid, date, date, uuid[]) from public, anon, authenticated;
grant execute on function public.category_spend_v1(uuid, date, date, uuid[]) to service_role;

notify pgrst, 'reload schema';
