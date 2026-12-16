-- SQL 33: the fixed amount of each account becomes versioned by month ("a partir de").
--
--   * New table public.monthly_close_account_rule_versions (bank_account_id, effective_from, fixed_amount):
--     the fixed amount of account A in month M is the one of the version with the greatest
--     effective_from <= M; no such version = no rule for that month. effective_from is always day 1.
--   * Back-fill: every account that has a row in monthly_close_account_rules and NO version yet gets one
--     version effective_from '1970-01-01' with its current fixed_amount (so every past month keeps the
--     value it had). An account that already has versions is skipped, so a re-run never brings back a
--     version deleted in the app.
--   * monthly_close_account_rules is KEPT (not read by the app after this change; the app still writes
--     the value in force in the current month there, so a rollback of 33 leaves a sensible value).
--   * Deny-all, like every other table (SQL 24): RLS on, no policy, no grants to anon/authenticated.
--
-- Idempotent. Apply in the SQL Editor (one transaction), after SQL 27 (and 32), BEFORE the code.
-- Rollback: supabase/sql/rollback/33_account_rule_versions.sql (FIRST, after reverting the code).
--
-- Check: select count(*) from public.monthly_close_account_rule_versions;   -- = rows of monthly_close_account_rules

create table if not exists public.monthly_close_account_rule_versions (
  bank_account_id uuid not null references public.bank_accounts(id) on delete cascade,
  family_id uuid not null references public.families(id) on delete cascade,
  effective_from date not null check (extract(day from effective_from) = 1),
  fixed_amount numeric(14,2) not null check (fixed_amount >= 0),
  created_at timestamptz default now(),
  primary key (bank_account_id, effective_from)
);

create index if not exists monthly_close_account_rule_versions_family_idx
  on public.monthly_close_account_rule_versions (family_id);

alter table public.monthly_close_account_rule_versions enable row level security;
revoke all on public.monthly_close_account_rule_versions from public, anon, authenticated;

insert into public.monthly_close_account_rule_versions (bank_account_id, family_id, effective_from, fixed_amount)
select r.bank_account_id, r.family_id, date '1970-01-01', r.fixed_amount
  from public.monthly_close_account_rules r
 where not exists (select 1 from public.monthly_close_account_rule_versions v where v.bank_account_id = r.bank_account_id)
on conflict (bank_account_id, effective_from) do nothing;

notify pgrst, 'reload schema';
