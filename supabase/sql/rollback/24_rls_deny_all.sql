-- Rollback of SQL 24 (T408). Idempotent (every policy is dropped if exists, then created).
--
-- AUTHORITATIVE ROLLBACK = restore the policies from the CP0 dump of the live database
-- (supabase/schema/live-schema.sql or the saved pg_policies output). The live policies are only
-- known from that dump. This file is the best-effort fallback: it recreates the policies defined
-- in the repo SQL (02_rls.sql with 04_fix_account_policy.sql folded in, and 07_families_rls.sql),
-- which are copies of the statements there. Policies that exist only in the live database (not in
-- the repo) are NOT recreated here: take them from the CP0 dump.
--
-- RLS itself is NOT disabled: those tables had RLS enabled in 02/07/14 and the live state of the
-- others is only known from CP0 (query 2). If CP0 shows a table that had RLS OFF before 24 and
-- you need it back, run `alter table public.<t> disable row level security;` by hand.
-- Note the helper functions is_member / is_family_member (02, 07) are not touched by 24 and the
-- policies below rely on them.
-- Order: run this, then revert/redeploy the code if needed (the new code only uses service_role).

-- ============================================================================ from 02_rls.sql
-- (04_fix_account_policy.sql already folded in)
drop policy if exists "account read" on public.accounts;
create policy "account read" on public.accounts for select using (is_member(id) or created_by = auth.uid());
drop policy if exists "account insert" on public.accounts;
create policy "account insert" on public.accounts for insert with check (true);
drop policy if exists "account update" on public.accounts;
create policy "account update" on public.accounts for update using (
  exists (select 1 from public.account_members m
          where m.account_id=id and m.user_id=auth.uid() and m.role='owner')
);
drop policy if exists "account delete" on public.accounts;
create policy "account delete" on public.accounts for delete using (
  exists (select 1 from public.account_members m
          where m.account_id=id and m.user_id=auth.uid() and m.role='owner')
);
drop policy if exists "member read" on public.account_members;
create policy "member read" on public.account_members for select using (user_id = auth.uid());
drop policy if exists "member insert" on public.account_members;
create policy "member insert" on public.account_members for insert with check (
  exists (select 1 from public.account_members m
          where m.account_id=account_id and m.user_id=auth.uid() and m.role='owner')
  or not exists (select 1 from public.account_members m where m.account_id = account_id)
);
drop policy if exists "member update" on public.account_members;
create policy "member update" on public.account_members for update using (
  exists (select 1 from public.account_members m
          where m.account_id=account_id and m.user_id=auth.uid() and m.role='owner')
);
drop policy if exists "member delete" on public.account_members;
create policy "member delete" on public.account_members for delete using (
  exists (select 1 from public.account_members m
          where m.account_id=account_id and m.user_id=auth.uid() and m.role='owner')
  or user_id = auth.uid()
);
drop policy if exists "txn read" on public.transactions;
create policy "txn read" on public.transactions for select using (is_member(account_id));
drop policy if exists "txn insert" on public.transactions;
create policy "txn insert" on public.transactions for insert with check (is_member(account_id));
drop policy if exists "txn update" on public.transactions;
create policy "txn update" on public.transactions for update using (
  is_member(account_id) and (user_id = auth.uid() or
    exists (select 1 from public.account_members m
            where m.account_id=account_id and m.user_id=auth.uid() and m.role='owner'))
);
drop policy if exists "txn delete" on public.transactions;
create policy "txn delete" on public.transactions for delete using (
  user_id = auth.uid() or
  exists (select 1 from public.account_members m
          where m.account_id=account_id and m.user_id=auth.uid() and m.role='owner')
);
drop policy if exists "goals read" on public.goals;
create policy "goals read" on public.goals for select using (
  user_id = auth.uid() or (account_id is not null and is_member(account_id))
);
drop policy if exists "goals insert" on public.goals;
create policy "goals insert" on public.goals for insert with check (
  user_id = auth.uid() and (account_id is null or is_member(account_id))
);
drop policy if exists "goals update" on public.goals;
create policy "goals update" on public.goals for update using (user_id = auth.uid());
drop policy if exists "goals delete" on public.goals;
create policy "goals delete" on public.goals for delete using (user_id = auth.uid());
drop policy if exists "loans read" on public.loans;
create policy "loans read" on public.loans for select using (is_member(account_id));
drop policy if exists "loans insert" on public.loans;
create policy "loans insert" on public.loans for insert with check (is_member(account_id));
drop policy if exists "loans update" on public.loans;
create policy "loans update" on public.loans for update using (
  exists (select 1 from public.account_members m
          where m.account_id=account_id and m.user_id=auth.uid() and m.role='owner')
);
drop policy if exists "loans delete" on public.loans;
create policy "loans delete" on public.loans for delete using (
  exists (select 1 from public.account_members m
          where m.account_id=account_id and m.user_id=auth.uid() and m.role='owner')
);
drop policy if exists "loan_payments read" on public.loan_payments;
create policy "loan_payments read" on public.loan_payments for select using (
  exists (select 1 from public.loans l where l.id=loan_id and is_member(l.account_id))
);
drop policy if exists "loan_payments insert" on public.loan_payments;
create policy "loan_payments insert" on public.loan_payments for insert with check (
  exists (select 1 from public.loans l where l.id=loan_id and is_member(l.account_id))
);
drop policy if exists "loan_payments update" on public.loan_payments;
create policy "loan_payments update" on public.loan_payments for update using (
  exists (select 1 from public.loans l
          join public.account_members m on m.account_id=l.account_id
          where l.id=loan_id and m.user_id=auth.uid() and m.role='owner')
);
drop policy if exists "loan_payments delete" on public.loan_payments;
create policy "loan_payments delete" on public.loan_payments for delete using (
  exists (select 1 from public.loans l
          join public.account_members m on m.account_id=l.account_id
          where l.id=loan_id and m.user_id=auth.uid() and m.role='owner')
);

-- ============================================================================ from 07_families_rls.sql
-- NOTE: 07_families_rls.sql also defines "goals insert/update/delete" and "loans insert/update/delete",
-- but those names already exist from 02_rls.sql, so 07 errors on them (CREATE POLICY has no IF NOT
-- EXISTS) and the 02 versions stay in force. They are therefore not repeated here.
drop policy if exists "families select" on public.families;
create policy "families select" on public.families for select using (is_family_member(id));
drop policy if exists "families insert" on public.families;
create policy "families insert" on public.families for insert with check (auth.uid() is not null);
drop policy if exists "families update" on public.families;
create policy "families update" on public.families for update using (is_family_member(id));
drop policy if exists "families delete" on public.families;
create policy "families delete" on public.families for delete using (is_family_member(id));
drop policy if exists "family_members select" on public.family_members;
create policy "family_members select" on public.family_members for select using (is_family_member(family_id));
drop policy if exists "family_members insert" on public.family_members;
create policy "family_members insert" on public.family_members for insert with check (
  is_family_member(family_id)
  or not exists (select 1 from public.family_members fm where fm.family_id = family_id)
);
drop policy if exists "family_members update" on public.family_members;
create policy "family_members update" on public.family_members for update using (is_family_member(family_id));
drop policy if exists "family_members delete" on public.family_members;
create policy "family_members delete" on public.family_members for delete using (is_family_member(family_id));
drop policy if exists "bank_accounts select" on public.bank_accounts;
create policy "bank_accounts select" on public.bank_accounts for select using (is_family_member(family_id));
drop policy if exists "bank_accounts insert" on public.bank_accounts;
create policy "bank_accounts insert" on public.bank_accounts for insert with check (is_family_member(family_id));
drop policy if exists "bank_accounts update" on public.bank_accounts;
create policy "bank_accounts update" on public.bank_accounts for update using (is_family_member(family_id));
drop policy if exists "bank_accounts delete" on public.bank_accounts;
create policy "bank_accounts delete" on public.bank_accounts for delete using (is_family_member(family_id));
drop policy if exists "categories select" on public.categories;
create policy "categories select" on public.categories for select using (is_family_member(family_id));
drop policy if exists "categories insert" on public.categories;
create policy "categories insert" on public.categories for insert with check (is_family_member(family_id));
drop policy if exists "categories update" on public.categories;
create policy "categories update" on public.categories for update using (is_family_member(family_id));
drop policy if exists "categories delete" on public.categories;
create policy "categories delete" on public.categories for delete using (is_family_member(family_id));
drop policy if exists "transactions select" on public.transactions;
create policy "transactions select" on public.transactions for select using (is_family_member(family_id));
drop policy if exists "transactions insert" on public.transactions;
create policy "transactions insert" on public.transactions for insert with check (is_family_member(family_id));
drop policy if exists "transactions update" on public.transactions;
create policy "transactions update" on public.transactions for update using (is_family_member(family_id));
drop policy if exists "transactions delete" on public.transactions;
create policy "transactions delete" on public.transactions for delete using (is_family_member(family_id));
drop policy if exists "transfers select" on public.transfers;
create policy "transfers select" on public.transfers for select using (is_family_member(family_id));
drop policy if exists "transfers insert" on public.transfers;
create policy "transfers insert" on public.transfers for insert with check (is_family_member(family_id));
drop policy if exists "transfers update" on public.transfers;
create policy "transfers update" on public.transfers for update using (is_family_member(family_id));
drop policy if exists "transfers delete" on public.transfers;
create policy "transfers delete" on public.transfers for delete using (is_family_member(family_id));
drop policy if exists "goals select" on public.goals;
create policy "goals select" on public.goals for select using (
  exists(select 1 from public.bank_accounts ba where ba.id = bank_account_id and is_family_member(ba.family_id))
);
drop policy if exists "loans select" on public.loans;
create policy "loans select" on public.loans for select using (is_family_member(family_id));
drop policy if exists "recurring select" on public.recurring_transactions;
create policy "recurring select" on public.recurring_transactions for select using (is_family_member(family_id));
drop policy if exists "recurring insert" on public.recurring_transactions;
create policy "recurring insert" on public.recurring_transactions for insert with check (is_family_member(family_id));
drop policy if exists "recurring update" on public.recurring_transactions;
create policy "recurring update" on public.recurring_transactions for update using (is_family_member(family_id));
drop policy if exists "recurring delete" on public.recurring_transactions;
create policy "recurring delete" on public.recurring_transactions for delete using (is_family_member(family_id));
