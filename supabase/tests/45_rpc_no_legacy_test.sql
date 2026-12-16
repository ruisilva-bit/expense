-- SQL 23b (T407): after 23b the RPCs write no legacy column (transactions.account_id / user_id /
-- category) and create no row in public.accounts (the legacy mirror); everything else is unchanged
-- (balances, loan / goal deltas, tags, metadata columns). Also: Part A (loans.bank_account_id) and
-- the guard on account_members. DISPOSABLE local database only.
-- Needs the users / categories of 10_finance_rpc_test.sql (alice) and its helpers (hf_test).
-- Own family F4 with accounts N1, N2 that have NO mirror in public.accounts.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

create function pg_temp.legacy_null(p_id uuid) returns boolean language sql as $$
  select account_id is null and user_id is null and category is null from public.transactions where id = p_id
$$;

insert into public.families (id, name) values ('f4000000-0000-0000-0000-000000000004', 'F4');
insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a4000000-0000-0000-0000-000000000001', 'f4000000-0000-0000-0000-000000000004',
   '11111111-1111-1111-1111-111111111111', 'Alice F4', 'owner', 'human');
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b4000000-0000-0000-0000-0000000000a1', 'f4000000-0000-0000-0000-000000000004', 'Conta N1', 1000),
  ('b4000000-0000-0000-0000-0000000000a2', 'f4000000-0000-0000-0000-000000000004', 'Conta N2', 0);
insert into public.categories (id, family_id, name, type, affects_loan) values
  ('c4500000-0000-0000-0000-000000000001', 'f4000000-0000-0000-0000-000000000004', 'Casa F4', 'expense', false),
  ('c4500000-0000-0000-0000-000000000002', 'f4000000-0000-0000-0000-000000000004', 'Crédito F4', 'expense', true);
-- A loan created by the T407 code: bank_account_id only (no legacy account_id).
insert into public.loans (id, family_id, bank_account_id, name, total_amount, remaining_amount, monthly_payment) values
  ('d4500000-0000-0000-0000-000000000001', 'f4000000-0000-0000-0000-000000000004',
   'b4000000-0000-0000-0000-0000000000a1', 'Crédito', 1000, 1000, 50);
-- A goal created by the T407 code: bank_account_id only (no account_id, no user_id).
insert into public.goals (id, bank_account_id, name, target_amount, current_amount) values
  ('e4500000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-0000000000a1', 'Férias F4', 500, 0);

create temp table t407_accounts_before as select count(*) as n from public.accounts;

do $$
begin
  assert not exists (select 1 from public.accounts where id in ('b4000000-0000-0000-0000-0000000000a1',
                                                               'b4000000-0000-0000-0000-0000000000a2'));
end $$;

-- ============================================================================ create_transaction_v1
do $$
declare
  r jsonb;
  t public.transactions%rowtype;
  s public.transactions%rowtype;
  d public.transactions%rowtype;
begin
  -- Normal expense with a loan: N1 −100, loan −100, [loan:] tag + loan_id, no legacy columns.
  r := public.create_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f4000000-0000-0000-0000-000000000004',
    hf_test.create_payload('expense', 'b4000000-0000-0000-0000-0000000000a1', null, 100, '2026-06-01',
      'Prestação', 'a4000000-0000-0000-0000-000000000001', array[]::text[],
      'c4500000-0000-0000-0000-000000000002', 'd4500000-0000-0000-0000-000000000001', null));
  select * into t from public.transactions where id = (r -> 'transaction' ->> 'id')::uuid;
  assert found;
  assert hf_test.balance('b4000000-0000-0000-0000-0000000000a1') = 900, 'N1 = 1000 - 100';
  assert hf_test.remaining('d4500000-0000-0000-0000-000000000001') = 900, 'loan = 1000 - 100';
  assert t.bank_account_id = 'b4000000-0000-0000-0000-0000000000a1' and t.created_by = '11111111-1111-1111-1111-111111111111'
     and t.category_id = 'c4500000-0000-0000-0000-000000000002' and t.loan_id = 'd4500000-0000-0000-0000-000000000001';
  assert t.description = 'Prestação [members:a4000000-0000-0000-0000-000000000001] [loan:d4500000-0000-0000-0000-000000000001]',
    t.description;
  assert pg_temp.legacy_null(t.id), 'create normal: account_id/user_id/category NULL';

  -- Transfer N1 → N2 (two rows), no legacy columns, no mirror.
  r := public.create_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f4000000-0000-0000-0000-000000000004',
    hf_test.create_payload('transfer', 'b4000000-0000-0000-0000-0000000000a1', 'b4000000-0000-0000-0000-0000000000a2', 50,
      '2026-06-02', null, null, array[]::text[], null, null, '74500000-0000-0000-0000-000000000001'));
  select * into s from public.transactions where transfer_id = '74500000-0000-0000-0000-000000000001' and transfer_side = 'source';
  select * into d from public.transactions where transfer_id = '74500000-0000-0000-0000-000000000001' and transfer_side = 'dest';
  assert s.id is not null and d.id is not null;
  assert hf_test.balance('b4000000-0000-0000-0000-0000000000a1') = 850 and hf_test.balance('b4000000-0000-0000-0000-0000000000a2') = 50;
  assert pg_temp.legacy_null(s.id) and pg_temp.legacy_null(d.id), 'create transfer: legacy columns NULL';
  assert s.description = 'Transfer to Conta N2 [transfer:74500000-0000-0000-0000-000000000001:source]', s.description;

  assert not exists (select 1 from public.accounts where id in ('b4000000-0000-0000-0000-0000000000a1',
                                                               'b4000000-0000-0000-0000-0000000000a2')), 'no mirror';
  raise notice 'ok   create_transaction_v1 (normal + loan, transfer): no legacy columns, no mirror, deltas unchanged';
end $$;

-- ============================================================================ update_transaction_v1
-- A row written by the old code (legacy columns filled) is edited: the legacy columns are cleared.
insert into public.transactions (id, family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
                                 amount, type, category_id, category, description, date)
values ('84500000-0000-0000-0000-000000000001', 'f4000000-0000-0000-0000-000000000004',
        'b4000000-0000-0000-0000-0000000000a1', 'b4000000-0000-0000-0000-0000000000a1',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
        'a4000000-0000-0000-0000-000000000001', 30, 'expense', 'c4500000-0000-0000-0000-000000000001', 'Casa F4',
        'Luz [members:a4000000-0000-0000-0000-000000000001]', '2026-06-03');
update public.bank_accounts set balance = balance - 30 where id = 'b4000000-0000-0000-0000-0000000000a1';

do $$
declare
  v_tx constant uuid := '84500000-0000-0000-0000-000000000001';
  v_tr constant uuid := '74500000-0000-0000-0000-000000000001';
  v_dest uuid := (select id from public.transactions where transfer_id = '74500000-0000-0000-0000-000000000001' and transfer_side = 'dest');
  r jsonb;
  t public.transactions%rowtype;
begin
  -- Normal: amount 30 → 40 and account N1 → N2 (N1 +30, N2 −40).
  r := public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f4000000-0000-0000-0000-000000000004', v_tx,
    jsonb_build_object(
      'kind', 'normal', 'type', 'expense', 'expected', hf_test.expected(v_tx),
      'bank_account_id', 'b4000000-0000-0000-0000-0000000000a2', 'amount', 40, 'date', null,
      'assigned_to', 'a4000000-0000-0000-0000-000000000001',
      'member_ids', jsonb_build_array('a4000000-0000-0000-0000-000000000001'),
      'category_id', 'c4500000-0000-0000-0000-000000000001', 'loan_id', null, 'loan_tag', null,
      'tagged_description', 'Luz [members:a4000000-0000-0000-0000-000000000001]'));
  select * into t from public.transactions where id = v_tx;
  assert hf_test.balance('b4000000-0000-0000-0000-0000000000a1') = 850, 'N1 = 820 + 30';
  assert hf_test.balance('b4000000-0000-0000-0000-0000000000a2') = 10, 'N2 = 50 - 40';
  assert t.bank_account_id = 'b4000000-0000-0000-0000-0000000000a2' and t.amount = 40
     and t.category_id = 'c4500000-0000-0000-0000-000000000001';
  assert t.account_id is null and t.category is null, 'update normal: stale legacy account/category cleared';
  assert t.user_id = '11111111-1111-1111-1111-111111111111', 'update normal: user_id was never written there (kept)';

  -- Transfer: amount 50 → 60 (N1 −10, N2 +10); both rows rewritten without legacy columns.
  r := public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f4000000-0000-0000-0000-000000000004', v_dest,
    jsonb_build_object(
      'kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(v_dest),
      'transfer_id', v_tr,
      'expected_source_account_id', 'b4000000-0000-0000-0000-0000000000a1',
      'expected_dest_account_id', 'b4000000-0000-0000-0000-0000000000a2',
      'source_account_id', 'b4000000-0000-0000-0000-0000000000a1',
      'dest_account_id', 'b4000000-0000-0000-0000-0000000000a2',
      'amount', 60, 'date', '2026-06-02', 'assigned_to', null, 'member_ids', '[]'::jsonb,
      'tagged_description', null,
      'transfer_source_tag', format('[transfer:%s:source]', v_tr),
      'transfer_dest_tag', format('[transfer:%s:dest]', v_tr)));
  assert hf_test.balance('b4000000-0000-0000-0000-0000000000a1') = 840 and hf_test.balance('b4000000-0000-0000-0000-0000000000a2') = 20;
  assert (select count(*) from public.transactions where transfer_id = v_tr and amount = 60
            and account_id is null and user_id is null and category is null) = 2, 'update transfer: legacy columns NULL';
  assert not exists (select 1 from public.accounts where id in ('b4000000-0000-0000-0000-0000000000a1',
                                                               'b4000000-0000-0000-0000-0000000000a2')), 'no mirror';
  raise notice 'ok   update_transaction_v1 (normal moved to N2, transfer): legacy columns NULL, no mirror, deltas unchanged';
end $$;

-- ============================================================================ apply_goal_movement_v1
-- Before 23b this raised HOMEFUND_CONFLICT "Legacy account mirror is missing" for N1.
do $$
declare
  r jsonb;
  t public.transactions%rowtype;
begin
  r := public.apply_goal_movement_v1(
    '64500000-0000-0000-0000-000000000001', 'f4000000-0000-0000-0000-000000000004', 'e4500000-0000-0000-0000-000000000001',
    'b4000000-0000-0000-0000-0000000000a1', '11111111-1111-1111-1111-111111111111', 'allocate', 10000, '2026-06-04',
    null, null, null, null);
  select * into t from public.transactions where id = (r ->> 'transaction_id')::uuid;
  assert found;
  assert hf_test.goal('e4500000-0000-0000-0000-000000000001') = 100 and hf_test.balance('b4000000-0000-0000-0000-0000000000a1') = 740;
  assert t.description = 'Transferência para goal: Férias F4 [goal:e4500000-0000-0000-0000-000000000001] [goal-move:allocate]',
    t.description;
  assert t.goal_id = 'e4500000-0000-0000-0000-000000000001' and t.goal_move_type = 'allocate' and t.created_by = '11111111-1111-1111-1111-111111111111';
  assert pg_temp.legacy_null(t.id), 'goal movement: legacy columns NULL';

  -- Spend with an affects_loan category: loan −20, [loan:] tag + loan_id.
  r := public.apply_goal_movement_v1(
    '64500000-0000-0000-0000-000000000002', 'f4000000-0000-0000-0000-000000000004', 'e4500000-0000-0000-0000-000000000001',
    'b4000000-0000-0000-0000-0000000000a1', '11111111-1111-1111-1111-111111111111', 'spend', 2000, '2026-06-04',
    'Prestação', 'c4500000-0000-0000-0000-000000000002', 'd4500000-0000-0000-0000-000000000001', null);
  select * into t from public.transactions where id = (r ->> 'transaction_id')::uuid;
  assert hf_test.goal('e4500000-0000-0000-0000-000000000001') = 80 and hf_test.remaining('d4500000-0000-0000-0000-000000000001') = 880;
  assert t.loan_id = 'd4500000-0000-0000-0000-000000000001' and t.category_id = 'c4500000-0000-0000-0000-000000000002';
  assert pg_temp.legacy_null(t.id), 'goal spend: legacy columns NULL';
  assert not exists (select 1 from public.accounts where id = 'b4000000-0000-0000-0000-0000000000a1'), 'no mirror';
  raise notice 'ok   apply_goal_movement_v1 on an account without mirror (allocate, spend + loan): legacy columns NULL';
end $$;

-- ============================================================================ record_loan_payment_v1
do $$
declare
  r jsonb;
  t public.transactions%rowtype;
begin
  r := public.record_loan_payment_v1(
    '11111111-1111-1111-1111-111111111111', 'f4000000-0000-0000-0000-000000000004',
    'd4500000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-0000000000a2',
    'c4500000-0000-0000-0000-000000000002', 15, '2026-06-05', null);
  select * into t from public.transactions where id = (r ->> 'transaction_id')::uuid;
  assert found and t.description = 'Loan payment' and t.amount = 15 and t.type::text = 'expense';
  assert t.bank_account_id = 'b4000000-0000-0000-0000-0000000000a2' and t.category_id = 'c4500000-0000-0000-0000-000000000002';
  assert t.loan_id is null, 'the payment, not the transaction, moves the loan (as before)';
  assert pg_temp.legacy_null(t.id), 'loan payment: legacy columns NULL';
  assert hf_test.balance('b4000000-0000-0000-0000-0000000000a2') = 5 and hf_test.remaining('d4500000-0000-0000-0000-000000000001') = 865;
  assert not exists (select 1 from public.accounts where id = 'b4000000-0000-0000-0000-0000000000a2'), 'no mirror';
  raise notice 'ok   record_loan_payment_v1 with an account without mirror: legacy columns NULL';
end $$;

-- ============================================================================ materialize_recurring_v1
insert into public.recurring_transactions (id, family_id, bank_account_id, assigned_to, amount, category_id,
                                           frequency, next_execution_date, anchor_day, description, created_by)
values ('c4500000-0000-0000-0000-0000000000f1', 'f4000000-0000-0000-0000-000000000004', 'b4000000-0000-0000-0000-0000000000a2',
        'a4000000-0000-0000-0000-000000000001', 5, null, 'monthly', '2026-05-10', 10, 'Ginásio F4',
        '11111111-1111-1111-1111-111111111111');
do $$
declare
  v_n integer;
begin
  v_n := public.materialize_recurring_v1('2026-06-15', 'f4000000-0000-0000-0000-000000000004');
  assert v_n = 2, format('created %s', v_n);
  assert hf_test.balance('b4000000-0000-0000-0000-0000000000a2') = -5, 'N2 = 5 - 2 × 5';
  assert (select count(*) from public.transactions
           where recurring_id = 'c4500000-0000-0000-0000-0000000000f1'
             and account_id is null and user_id is null and category is null
             and created_by = '11111111-1111-1111-1111-111111111111' and category_id is null) = 2, 'materialize: legacy columns NULL';
  assert (select description from public.transactions where recurring_id = 'c4500000-0000-0000-0000-0000000000f1'
            and recurring_occurrence_date = '2026-05-10')
         = 'Ginásio F4 [recurring:c4500000-0000-0000-0000-0000000000f1:2026-05-10]',
    (select description from public.transactions where recurring_id = 'c4500000-0000-0000-0000-0000000000f1'
       and recurring_occurrence_date = '2026-05-10');
  assert not exists (select 1 from public.accounts where id = 'b4000000-0000-0000-0000-0000000000a2'), 'no mirror';
  raise notice 'ok   materialize_recurring_v1: occurrences without legacy columns, no mirror';
end $$;

-- ============================================================================ no rows in accounts, overall
do $$
begin
  assert (select count(*) from public.accounts) = (select n from t407_accounts_before), 'no row added to public.accounts';
  assert not exists (select 1 from public.transactions where family_id = 'f4000000-0000-0000-0000-000000000004'
                       and id <> '84500000-0000-0000-0000-000000000001'
                       and (account_id is not null or user_id is not null or category is not null)),
    'no F4 row written by an RPC has a legacy value';
  raise notice 'ok   no RPC created rows in public.accounts or wrote account_id/user_id/category';
end $$;

-- ============================================================================ Part A: loans.bank_account_id
do $$
begin
  assert exists (select 1 from pg_constraint c
                  where c.conrelid = 'public.loans'::regclass and c.contype = 'f' and c.convalidated
                    and c.confrelid = 'public.bank_accounts'::regclass and c.confdeltype = 'c'
                    and c.conkey = array[(select attnum from pg_attribute where attrelid = 'public.loans'::regclass
                                                                        and attname = 'bank_account_id')]),
    'loans.bank_account_id → bank_accounts ON DELETE CASCADE, validated';
  assert to_regclass('public.idx_loans_bank_account') is not null;
  -- The fixtures of 10 (legacy loans with account_id only) were back-filled by 23b.
  assert (select bank_account_id from public.loans where id = 'd0000000-0000-0000-0000-000000000001')
         = 'b0000000-0000-0000-0000-00000000000a', 'back-filled from account_id';
end $$;
-- Old-code loans written between 23b and the T407 deploy: re-running 23b fills them, never overwrites.
insert into public.loans (id, family_id, account_id, name, total_amount, remaining_amount, monthly_payment) values
  ('d4500000-0000-0000-0000-000000000002', 'f4000000-0000-0000-0000-000000000004', 'b4000000-0000-0000-0000-0000000000a1', 'Old', 10, 10, 1);
insert into public.loans (id, family_id, account_id, bank_account_id, name, total_amount, remaining_amount, monthly_payment) values
  ('d4500000-0000-0000-0000-000000000003', 'f4000000-0000-0000-0000-000000000004', 'b4000000-0000-0000-0000-0000000000a1',
   'b4000000-0000-0000-0000-0000000000a2', 'Moved', 10, 10, 1);
\ir ../sql/23b_rpc_no_legacy.sql
do $$
begin
  assert (select bank_account_id from public.loans where id = 'd4500000-0000-0000-0000-000000000002')
         = 'b4000000-0000-0000-0000-0000000000a1', 'filled from account_id';
  assert (select bank_account_id from public.loans where id = 'd4500000-0000-0000-0000-000000000003')
         = 'b4000000-0000-0000-0000-0000000000a2', 'existing bank_account_id not overwritten';
  raise notice 'ok   Part A: loans.bank_account_id with FK (cascade), index, back-fill (idempotent, never overwrites)';
end $$;
delete from public.loans where id in ('d4500000-0000-0000-0000-000000000002', 'd4500000-0000-0000-0000-000000000003');

-- ============================================================================ guard
-- An account_members FK still on public.accounts (SQL 23 kept it because of orphans) blocks 23b.
alter table public.account_members add constraint t407_members_legacy_fk
  foreign key (account_id) references public.accounts(id) not valid;
\set ON_ERROR_STOP 0
\ir ../sql/23b_rpc_no_legacy.sql
\set ON_ERROR_STOP 1
select set_config('t407.last_error', :'LAST_ERROR_MESSAGE', false) is not null as saved \gset
do $$
begin
  assert current_setting('t407.last_error') like 'SQL 23b: account_members.account_id still references public.accounts%',
    current_setting('t407.last_error');
  raise notice 'ok   guard: 23b refuses to run while account_members.account_id references accounts';
end $$;
alter table public.account_members drop constraint t407_members_legacy_fk;

\echo 45_rpc_no_legacy_test: all assertions passed
