-- SQL 27 (T701): schema for the monthly close, owner accounts and the reference month of incomes.
--
--   * bank_accounts.owner_member_id (null = shared account, e.g. Conjunta) and archived_at;
--   * transactions.reference_month (first day of the month an income belongs to; back-filled for
--     incomes with the history cut-off: day >= 20 counts for the next month);
--   * goals.is_annual;
--   * monthly_close_settings / _account_rules / _goal_rules / _events: the close configuration;
--   * monthly_closes / monthly_close_lines: confirmed (or voided) closes and what they created.
-- Every new table has RLS ENABLED and NO policy (deny-all, as SQL 24): only the Next.js server
-- (service_role, BYPASSRLS) reads/writes them. SQL 24 is dynamic, so re-running it covers them too.
--
-- Idempotent (IF NOT EXISTS, constraints guarded by pg_constraint). Apply in the SQL Editor (one
-- transaction), after SQL 26. Rollback: supabase/sql/rollback/27_monthly_close_schema.sql.

-- ---------------------------------------------------------------------------- columns
alter table public.bank_accounts add column if not exists owner_member_id uuid;
alter table public.bank_accounts add column if not exists archived_at timestamptz;
alter table public.transactions add column if not exists reference_month date;
alter table public.goals add column if not exists is_annual boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bank_accounts_owner_member_fk'
                  and conrelid = 'public.bank_accounts'::regclass) then
    alter table public.bank_accounts
      add constraint bank_accounts_owner_member_fk
      foreign key (owner_member_id) references public.family_members(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'transactions_reference_month_check'
                  and conrelid = 'public.transactions'::regclass) then
    alter table public.transactions
      add constraint transactions_reference_month_check
      check (extract(day from reference_month) = 1);
  end if;
end $$;

-- Back-fill: incomes without a reference month. Day >= 20 belongs to the next month.
update public.transactions
   set reference_month = date_trunc('month', date + case when extract(day from date) >= 20
                                                         then interval '1 month' else interval '0' end)::date
 where type::text = 'income' and reference_month is null;

-- ---------------------------------------------------------------------------- close configuration
create table if not exists public.monthly_close_settings (
  family_id uuid primary key references public.families(id) on delete cascade,
  remainder_goal_id uuid references public.goals(id) on delete set null,
  events_goal_id uuid references public.goals(id) on delete set null,
  updated_at timestamptz default now()
);

create table if not exists public.monthly_close_account_rules (
  bank_account_id uuid primary key references public.bank_accounts(id) on delete cascade,
  family_id uuid not null references public.families(id) on delete cascade,
  fixed_amount numeric(14,2) not null check (fixed_amount >= 0)
);

-- Fixed savings only: goals with a deadline are calculated, not listed here.
create table if not exists public.monthly_close_goal_rules (
  goal_id uuid primary key references public.goals(id) on delete cascade,
  family_id uuid not null references public.families(id) on delete cascade,
  fixed_amount numeric(14,2) not null check (fixed_amount >= 0)
);

create table if not exists public.monthly_close_events (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  month smallint not null check (month between 1 and 12),
  day smallint check (day between 1 and 31),
  amount numeric(14,2) not null check (amount > 0),
  created_at timestamptz default now()
);

-- ---------------------------------------------------------------------------- closes
create table if not exists public.monthly_closes (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  status text not null default 'confirmed' check (status in ('confirmed', 'voided')),
  created_by uuid not null,
  created_at timestamptz default now(),
  voided_at timestamptz,
  voided_by uuid
);

-- One confirmed close per (family, month); a voided one does not block a new confirmation.
create unique index if not exists monthly_closes_confirmed_uidx
  on public.monthly_closes (family_id, month) where status = 'confirmed';

create table if not exists public.monthly_close_lines (
  id uuid primary key default gen_random_uuid(),
  close_id uuid not null references public.monthly_closes(id) on delete cascade,
  position smallint not null,
  kind text not null check (kind in ('income', 'transfer', 'allocation')),
  member_id uuid,
  category_id uuid,
  from_account_id uuid,
  to_account_id uuid,
  goal_id uuid,
  label text not null,
  rule_amount numeric(14,2),
  final_amount numeric(14,2) not null check (final_amount >= 0),
  transaction_id uuid references public.transactions(id) on delete set null,
  transaction_fingerprint text
);

create index if not exists monthly_close_lines_close_idx on public.monthly_close_lines (close_id);
create index if not exists monthly_close_account_rules_family_idx on public.monthly_close_account_rules (family_id);
create index if not exists monthly_close_goal_rules_family_idx on public.monthly_close_goal_rules (family_id);
create index if not exists monthly_close_events_family_idx on public.monthly_close_events (family_id);

-- Deny-all: no policy on purpose (SQL 24).
alter table public.monthly_close_settings enable row level security;
alter table public.monthly_close_account_rules enable row level security;
alter table public.monthly_close_goal_rules enable row level security;
alter table public.monthly_close_events enable row level security;
alter table public.monthly_closes enable row level security;
alter table public.monthly_close_lines enable row level security;

notify pgrst, 'reload schema';
