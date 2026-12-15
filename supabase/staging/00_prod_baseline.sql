-- Baseline of the PRODUCTION public schema (project "expenses"), read from the catalog on 2026-12-15.
-- Used only to build the staging copy (project "expenses-staging") before applying supabase/sql/15..26.
-- Not a migration for production.

create type public.account_type as enum ('personal','joint');
create type public.category_type as enum ('income','expense','transfer');
create type public.family_member_kind as enum ('human','system');
create type public.family_role as enum ('owner','member');
create type public.member_role as enum ('owner','member');
create type public.transaction_kind as enum ('income','expense','transfer');
create type public.transaction_type as enum ('expense','income');

create table public.families (id uuid default gen_random_uuid() not null, name text not null, created_at timestamp with time zone default now() not null);
create table public.accounts (id uuid default gen_random_uuid() not null, name text not null, type account_type default 'personal'::account_type not null, created_at timestamp with time zone default now() not null, created_by uuid default auth.uid());
create table public.account_members (id uuid default gen_random_uuid() not null, account_id uuid not null, user_id uuid default auth.uid() not null, role member_role default 'member'::member_role not null, created_at timestamp with time zone default now() not null);
create table public.bank_accounts (id uuid default gen_random_uuid() not null, family_id uuid not null, name text not null, balance numeric(14,2) default 0 not null, created_at timestamp with time zone default now() not null);
create table public.categories (id uuid default gen_random_uuid() not null, family_id uuid not null, name text not null, type category_type default 'expense'::category_type not null, affects_loan boolean default false not null, created_at timestamp with time zone default now() not null, color text);
create table public.family_members (id uuid default gen_random_uuid() not null, family_id uuid not null, user_id uuid, name text not null, role family_role default 'member'::family_role not null, created_at timestamp with time zone default now() not null, kind family_member_kind default 'human'::family_member_kind);
create table public.transactions (id uuid default gen_random_uuid() not null, account_id uuid not null, user_id uuid not null, amount numeric(12,2) not null, type transaction_kind not null, category text not null, description text, date date not null, split_details jsonb, created_at timestamp with time zone default now() not null, family_id uuid, bank_account_id uuid, created_by uuid, assigned_to uuid, category_id uuid);
create table public.goal_movement_operations (user_id uuid not null, operation_id uuid not null, request_fingerprint jsonb not null, status text default 'pending'::text not null, transaction_id uuid, result jsonb, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null);
create table public.goals (id uuid default gen_random_uuid() not null, user_id uuid not null, account_id uuid, name text not null, target_amount numeric(12,2), current_amount numeric(12,2) default 0 not null, deadline date, created_at timestamp with time zone default now() not null, bank_account_id uuid);
create table public.loans (id uuid default gen_random_uuid() not null, account_id uuid not null, name text not null, total_amount numeric(14,2) not null, monthly_payment numeric(14,2) not null, created_at timestamp with time zone default now() not null, family_id uuid, remaining_amount numeric(14,2));
create table public.loan_payments (id uuid default gen_random_uuid() not null, loan_id uuid not null, amount numeric(14,2) not null, paid_at date not null, created_at timestamp with time zone default now() not null);
create table public.recurring_transactions (id uuid default gen_random_uuid() not null, family_id uuid, bank_account_id uuid, assigned_to uuid, amount numeric(14,2), category_id uuid, frequency text, next_execution_date date, description text, created_by uuid, created_at timestamp with time zone default now());
create table public.transfers (id uuid default gen_random_uuid() not null, family_id uuid, source_account_id uuid, dest_account_id uuid, amount numeric(14,2), created_by uuid, description text, date date default CURRENT_DATE, created_at timestamp with time zone default now());

alter table public.account_members add constraint account_members_pkey PRIMARY KEY (id);
alter table public.account_members add constraint account_members_account_id_user_id_key UNIQUE (account_id, user_id);
alter table public.accounts add constraint accounts_pkey PRIMARY KEY (id);
alter table public.bank_accounts add constraint bank_accounts_pkey PRIMARY KEY (id);
alter table public.categories add constraint categories_pkey PRIMARY KEY (id);
alter table public.categories add constraint categories_family_id_name_type_key UNIQUE (family_id, name, type);
alter table public.families add constraint families_pkey PRIMARY KEY (id);
alter table public.family_members add constraint family_members_pkey PRIMARY KEY (id);
alter table public.goal_movement_operations add constraint goal_movement_operations_pkey PRIMARY KEY (user_id, operation_id);
alter table public.goal_movement_operations add constraint goal_movement_operations_transaction_id_key UNIQUE (transaction_id);
alter table public.goals add constraint goals_pkey PRIMARY KEY (id);
alter table public.loan_payments add constraint loan_payments_pkey PRIMARY KEY (id);
alter table public.loans add constraint loans_pkey PRIMARY KEY (id);
alter table public.recurring_transactions add constraint recurring_transactions_pkey PRIMARY KEY (id);
alter table public.transactions add constraint transactions_pkey PRIMARY KEY (id);
alter table public.transfers add constraint transfers_pkey PRIMARY KEY (id);

alter table public.categories add constraint categories_color_hex_check CHECK (((color IS NULL) OR (color ~ '^#[0-9a-fA-F]{6}$'::text)));
alter table public.goal_movement_operations add constraint goal_movement_operations_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'completed'::text])));
alter table public.goals add constraint goals_current_amount_check CHECK ((current_amount >= (0)::numeric));
alter table public.goals add constraint goals_target_amount_positive_or_null CHECK (((target_amount IS NULL) OR (target_amount > (0)::numeric)));
alter table public.loan_payments add constraint loan_payments_amount_check CHECK ((amount > (0)::numeric));
alter table public.transactions add constraint transactions_amount_check CHECK ((amount >= (0)::numeric));

alter table public.account_members add constraint account_members_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
alter table public.account_members add constraint account_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.accounts add constraint accounts_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);
alter table public.bank_accounts add constraint bank_accounts_family_id_fkey FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.categories add constraint categories_family_id_fkey FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.family_members add constraint family_members_family_id_fkey FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.family_members add constraint family_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
alter table public.goal_movement_operations add constraint goal_movement_operations_transaction_id_fkey FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL;
alter table public.goals add constraint goals_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
alter table public.goals add constraint goals_bank_fk FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE;
alter table public.goals add constraint goals_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.loan_payments add constraint loan_payments_loan_id_fkey FOREIGN KEY (loan_id) REFERENCES loans(id) ON DELETE CASCADE;
alter table public.loans add constraint loans_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
alter table public.loans add constraint loans_family_fk FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.recurring_transactions add constraint recurring_transactions_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES family_members(id) ON DELETE SET NULL;
alter table public.recurring_transactions add constraint recurring_transactions_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE;
alter table public.recurring_transactions add constraint recurring_transactions_category_id_fkey FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL;
alter table public.recurring_transactions add constraint recurring_transactions_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
alter table public.recurring_transactions add constraint recurring_transactions_family_id_fkey FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.transactions add constraint transactions_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
alter table public.transactions add constraint transactions_bank_fk FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE;
alter table public.transactions add constraint transactions_family_fk FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.transactions add constraint transactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.transfers add constraint transfers_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
alter table public.transfers add constraint transfers_dest_account_id_fkey FOREIGN KEY (dest_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE;
alter table public.transfers add constraint transfers_dest_fk FOREIGN KEY (dest_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE;
alter table public.transfers add constraint transfers_family_fk FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.transfers add constraint transfers_family_id_fkey FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE;
alter table public.transfers add constraint transfers_source_account_id_fkey FOREIGN KEY (source_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE;
alter table public.transfers add constraint transfers_source_fk FOREIGN KEY (source_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE;

CREATE INDEX idx_account_members_account ON public.account_members USING btree (account_id);
CREATE INDEX idx_account_members_user ON public.account_members USING btree (user_id);
CREATE INDEX idx_accounts_created_by ON public.accounts USING btree (created_by);
CREATE INDEX idx_families_created_at ON public.families USING btree (created_at);
CREATE INDEX idx_family_members_family_kind ON public.family_members USING btree (family_id, kind);
CREATE INDEX idx_family_members_user ON public.family_members USING btree (user_id);
CREATE INDEX idx_goals_bank ON public.goals USING btree (bank_account_id);
CREATE INDEX idx_goals_user_account ON public.goals USING btree (user_id, account_id);
CREATE INDEX idx_loan_payments_date ON public.loan_payments USING btree (loan_id, paid_at);
CREATE INDEX idx_recurring_family ON public.recurring_transactions USING btree (family_id);
CREATE INDEX idx_transactions_account_date ON public.transactions USING btree (account_id, date);
CREATE INDEX idx_transactions_family_date ON public.transactions USING btree (family_id, date DESC);
CREATE INDEX idx_transfers_family ON public.transfers USING btree (family_id);

CREATE OR REPLACE FUNCTION public.is_member(acc uuid) RETURNS boolean LANGUAGE sql STABLE AS $function$
  select exists (select 1 from public.account_members where account_id = acc and user_id = auth.uid());
$function$;
CREATE OR REPLACE FUNCTION public.is_family_member(fid uuid) RETURNS boolean LANGUAGE sql STABLE AS $function$
  select exists(select 1 from public.family_members fm where fm.family_id = fid and fm.user_id = auth.uid());
$function$;

revoke all on table public.goal_movement_operations from anon, authenticated;

do $$ declare t text; begin
  foreach t in array array['account_members','accounts','bank_accounts','categories','families','family_members','goal_movement_operations','goals','loan_payments','loans','recurring_transactions','transactions','transfers'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Policies exactly as in production (including their quirks, e.g. "m.account_id = m.account_id").
create policy "member delete" on public.account_members for DELETE to public using (((EXISTS ( SELECT 1 FROM account_members m WHERE ((m.account_id = m.account_id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))) OR (user_id = auth.uid())));
create policy "member insert" on public.account_members for INSERT to public with check (((EXISTS ( SELECT 1 FROM account_members m WHERE ((m.account_id = m.account_id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))) OR (NOT (EXISTS ( SELECT 1 FROM account_members m WHERE (m.account_id = m.account_id))))));
create policy "member read" on public.account_members for SELECT to public using ((user_id = auth.uid()));
create policy "member update" on public.account_members for UPDATE to public using ((EXISTS ( SELECT 1 FROM account_members m WHERE ((m.account_id = m.account_id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))));
create policy "account delete" on public.accounts for DELETE to public using ((EXISTS ( SELECT 1 FROM account_members m WHERE ((m.account_id = m.id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))));
create policy "account insert" on public.accounts for INSERT to public with check (true);
create policy "account read" on public.accounts for SELECT to public using ((is_member(id) OR (created_by = auth.uid())));
create policy "account update" on public.accounts for UPDATE to public using ((EXISTS ( SELECT 1 FROM account_members m WHERE ((m.account_id = m.id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))));
create policy "bank_accounts delete" on public.bank_accounts for DELETE to public using (is_family_member(family_id));
create policy "bank_accounts insert" on public.bank_accounts for INSERT to public with check (is_family_member(family_id));
create policy "bank_accounts select" on public.bank_accounts for SELECT to public using (is_family_member(family_id));
create policy "bank_accounts update" on public.bank_accounts for UPDATE to public using (is_family_member(family_id));
create policy "categories delete" on public.categories for DELETE to public using (is_family_member(family_id));
create policy "categories insert" on public.categories for INSERT to public with check (is_family_member(family_id));
create policy "categories select" on public.categories for SELECT to public using (is_family_member(family_id));
create policy "categories update" on public.categories for UPDATE to public using (is_family_member(family_id));
create policy "families delete" on public.families for DELETE to public using ((EXISTS ( SELECT 1 FROM family_members fm WHERE ((fm.family_id = fm.id) AND (fm.user_id = auth.uid())))));
create policy "families insert" on public.families for INSERT to public with check ((auth.uid() IS NOT NULL));
create policy "families select" on public.families for SELECT to public using ((auth.uid() IS NOT NULL));
create policy "families update" on public.families for UPDATE to public using ((EXISTS ( SELECT 1 FROM family_members fm WHERE ((fm.family_id = fm.id) AND (fm.user_id = auth.uid())))));
create policy "family_members delete" on public.family_members for DELETE to public using (is_family_member(family_id));
create policy "family_members insert" on public.family_members for INSERT to public with check ((is_family_member(family_id) OR (NOT (EXISTS ( SELECT 1 FROM family_members fm WHERE (fm.family_id = fm.family_id))))));
create policy "family_members select" on public.family_members for SELECT to public using (is_family_member(family_id));
create policy "family_members update" on public.family_members for UPDATE to public using (is_family_member(family_id));
create policy "goals delete" on public.goals for DELETE to public using ((EXISTS ( SELECT 1 FROM bank_accounts ba WHERE ((ba.id = goals.bank_account_id) AND is_family_member(ba.family_id)))));
create policy "goals insert" on public.goals for INSERT to public with check ((EXISTS ( SELECT 1 FROM bank_accounts ba WHERE ((ba.id = goals.bank_account_id) AND is_family_member(ba.family_id)))));
create policy "goals read" on public.goals for SELECT to public using (((user_id = auth.uid()) OR ((account_id IS NOT NULL) AND is_member(account_id))));
create policy "goals select" on public.goals for SELECT to public using ((EXISTS ( SELECT 1 FROM bank_accounts ba WHERE ((ba.id = goals.bank_account_id) AND is_family_member(ba.family_id)))));
create policy "goals update" on public.goals for UPDATE to public using ((EXISTS ( SELECT 1 FROM bank_accounts ba WHERE ((ba.id = goals.bank_account_id) AND is_family_member(ba.family_id)))));
create policy "loan_payments delete" on public.loan_payments for DELETE to public using ((EXISTS ( SELECT 1 FROM (loans l JOIN account_members m ON ((m.account_id = l.account_id))) WHERE ((l.id = loan_payments.loan_id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))));
create policy "loan_payments insert" on public.loan_payments for INSERT to public with check ((EXISTS ( SELECT 1 FROM loans l WHERE ((l.id = loan_payments.loan_id) AND is_member(l.account_id)))));
create policy "loan_payments read" on public.loan_payments for SELECT to public using ((EXISTS ( SELECT 1 FROM loans l WHERE ((l.id = loan_payments.loan_id) AND is_member(l.account_id)))));
create policy "loan_payments update" on public.loan_payments for UPDATE to public using ((EXISTS ( SELECT 1 FROM (loans l JOIN account_members m ON ((m.account_id = l.account_id))) WHERE ((l.id = loan_payments.loan_id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))));
create policy "loans delete" on public.loans for DELETE to public using (is_family_member(family_id));
create policy "loans insert" on public.loans for INSERT to public with check (is_family_member(family_id));
create policy "loans read" on public.loans for SELECT to public using (is_member(account_id));
create policy "loans select" on public.loans for SELECT to public using (is_family_member(family_id));
create policy "loans update" on public.loans for UPDATE to public using (is_family_member(family_id));
create policy "recurring delete" on public.recurring_transactions for DELETE to public using (is_family_member(family_id));
create policy "recurring insert" on public.recurring_transactions for INSERT to public with check (is_family_member(family_id));
create policy "recurring select" on public.recurring_transactions for SELECT to public using (is_family_member(family_id));
create policy "recurring update" on public.recurring_transactions for UPDATE to public using (is_family_member(family_id));
create policy "transactions delete" on public.transactions for DELETE to public using (is_family_member(family_id));
create policy "transactions insert" on public.transactions for INSERT to public with check (is_family_member(family_id));
create policy "transactions select" on public.transactions for SELECT to public using (is_family_member(family_id));
create policy "transactions update" on public.transactions for UPDATE to public using (is_family_member(family_id));
create policy "txn delete" on public.transactions for DELETE to public using (((user_id = auth.uid()) OR (EXISTS ( SELECT 1 FROM account_members m WHERE ((m.account_id = m.account_id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role))))));
create policy "txn insert" on public.transactions for INSERT to public with check (is_member(account_id));
create policy "txn read" on public.transactions for SELECT to public using (is_member(account_id));
create policy "txn update" on public.transactions for UPDATE to public using ((is_member(account_id) AND ((user_id = auth.uid()) OR (EXISTS ( SELECT 1 FROM account_members m WHERE ((m.account_id = m.account_id) AND (m.user_id = auth.uid()) AND (m.role = 'owner'::member_role)))))));
create policy "transfers delete" on public.transfers for DELETE to public using (is_family_member(family_id));
create policy "transfers insert" on public.transfers for INSERT to public with check (is_family_member(family_id));
create policy "transfers select" on public.transfers for SELECT to public using (is_family_member(family_id));
create policy "transfers update" on public.transfers for UPDATE to public using (is_family_member(family_id));

-- public.apply_goal_movement_v1 (production version, SQL 14) is applied from supabase/sql/14_atomic_goal_movements.sql
-- after this file; its grants there match production (service_role only).
