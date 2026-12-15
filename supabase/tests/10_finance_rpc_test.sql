-- Functional tests of the financial RPCs (supabase/sql/16–20) on a DISPOSABLE local PostgreSQL.
-- Run by supabase/tests/run.sh after the shim and the migrations. Never against Supabase.
--
-- Every test is a DO block with ASSERTs. Expected errors are checked by hf_test.expect_error, which
-- runs the call in a subtransaction, checks SQLSTATE + message key and then checks that the
-- snapshot of every financial table (balances, remaining_amount, goals, row counts) is unchanged.
--
-- The jsonb payloads use EXACTLY the keys the TypeScript side sends:
--   create  → src/server/transactions/payload.ts      (buildCreateTransactionPayload)
--   update  → src/server/transactions/update-plan.ts  (buildNormalPatch / buildTransferPatch / buildGoalMovePatch)
--   delete  → src/server/transactions/delete-plan.ts  (p_user_id, p_family_id, p_transaction_id, p_transfer_id)
--   loans   → src/server/loans/payment-rpc.ts         (buildRecordLoanPaymentArgs / callDeleteLoanPaymentRpc)

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ============================================================================ helpers
drop schema if exists hf_test cascade;
create schema hf_test;

-- Snapshot of all the state an RPC can change.
create function hf_test.snapshot() returns jsonb language sql as $$
  select jsonb_build_object(
    'balances', (select jsonb_object_agg(id, balance) from public.bank_accounts),
    'loans', (select jsonb_object_agg(id, remaining_amount) from public.loans),
    'goals', (select jsonb_object_agg(id, current_amount) from public.goals),
    'transactions', (select jsonb_agg(to_jsonb(t) order by t.id) from public.transactions t),
    'transfers', (select jsonb_agg(to_jsonb(t) order by t.id) from public.transfers t),
    'loan_payments', (select jsonb_agg(to_jsonb(p) order by p.id) from public.loan_payments p),
    'accounts', (select count(*) from public.accounts)
  );
$$;

-- Runs p_sql, which must fail with p_state / p_message, and checks that nothing changed.
create function hf_test.expect_error(p_label text, p_sql text, p_state text, p_message text)
returns void language plpgsql as $$
declare
  v_before jsonb := hf_test.snapshot();
  v_state text;
  v_message text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
  end;
  assert v_state is not null, format('%s: expected %s %s, but the call succeeded', p_label, p_state, p_message);
  assert v_state = p_state and v_message = p_message,
    format('%s: expected %s %s, got %s %s', p_label, p_state, p_message, v_state, v_message);
  assert hf_test.snapshot() = v_before, format('%s: state changed after the error', p_label);
  raise notice 'ok   %', p_label;
end
$$;

create function hf_test.balance(p_id uuid) returns numeric language sql as $$
  select balance from public.bank_accounts where id = p_id
$$;
create function hf_test.remaining(p_id uuid) returns numeric language sql as $$
  select remaining_amount from public.loans where id = p_id
$$;
create function hf_test.goal(p_id uuid) returns numeric language sql as $$
  select current_amount from public.goals where id = p_id
$$;

-- expectedSnapshot(existing) of update-plan.ts, from the row as PostgREST returns it.
create function hf_test.expected(p_tx uuid) returns jsonb language sql as $$
  select jsonb_build_object(
    'bank_account_id', t.bank_account_id,
    'amount', t.amount,
    'type', t.type,
    'description', t.description,
    'assigned_to', t.assigned_to,
    'category_id', t.category_id,
    'date', t.date
  )
  from public.transactions t where t.id = p_tx
$$;

-- buildCreateTransactionPayload (payload.ts): every key, nulls included.
create function hf_test.create_payload(
  p_type text, p_account uuid, p_to_account uuid, p_amount numeric, p_date text,
  p_description text, p_assigned_to uuid, p_member_ids text[], p_category uuid, p_loan uuid,
  p_transfer_id uuid
) returns jsonb language sql as $$
  select jsonb_build_object(
    'kind', case when p_type = 'transfer' then 'transfer' else 'normal' end,
    'type', p_type,
    'bank_account_id', p_account,
    'to_bank_account_id', case when p_type = 'transfer' then p_to_account end,
    'amount', p_amount,
    'date', p_date,
    'description', p_description,
    -- withMemberIdsTag(description, memberIds.length ? memberIds : [effectiveAssignedTo])
    'tagged_description', nullif(concat_ws(' ', p_description,
       '[members:' || array_to_string(
         case when cardinality(p_member_ids) > 0 then p_member_ids
              when p_assigned_to is not null then array[p_assigned_to::text] end, ',') || ']'), ''),
    'assigned_to', coalesce(p_assigned_to::text, p_member_ids[1]),
    'member_ids', to_jsonb(coalesce(p_member_ids, array[]::text[])),
    'category_id', p_category,
    'loan_id', p_loan,
    'loan_tag', case when p_type = 'expense' and p_loan is not null then format('[loan:%s]', p_loan) end,
    'transfer_id', p_transfer_id,
    'transfer_source_tag', case when p_transfer_id is not null then format('[transfer:%s:source]', p_transfer_id) end,
    'transfer_dest_tag', case when p_transfer_id is not null then format('[transfer:%s:dest]', p_transfer_id) end
  );
$$;

-- ============================================================================ fixtures
-- Users: alice + bob in family F1, carol in family F2.
insert into auth.users (id, email, raw_app_meta_data) values
  ('11111111-1111-1111-1111-111111111111', 'alice@example.test', '{}'),
  ('22222222-2222-2222-2222-222222222222', 'bob@example.test', '{}'),
  ('33333333-3333-3333-3333-333333333333', 'carol@example.test', '{}');

insert into public.families (id, name) values
  ('f1000000-0000-0000-0000-000000000001', 'F1'),
  ('f2000000-0000-0000-0000-000000000002', 'F2');

insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a1000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Alice', 'owner', 'human'),
  ('a2000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Bob', 'member', 'human'),
  ('a3000000-0000-0000-0000-000000000003', 'f2000000-0000-0000-0000-000000000002', '33333333-3333-3333-3333-333333333333', 'Carol', 'owner', 'human');

-- Accounts: A and B in F1, X in F2. Legacy mirrors in public.accounts (SQL 14 requires them;
-- legacy loans/goals reference accounts).
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b0000000-0000-0000-0000-00000000000a', 'f1000000-0000-0000-0000-000000000001', 'Conta A', 1000),
  ('b0000000-0000-0000-0000-00000000000b', 'f1000000-0000-0000-0000-000000000001', 'Conta B', 500),
  ('b0000000-0000-0000-0000-00000000000c', 'f1000000-0000-0000-0000-000000000001', 'Conta C', 0),
  ('b0000000-0000-0000-0000-0000000000ff', 'f2000000-0000-0000-0000-000000000002', 'Conta X', 300);
insert into public.accounts (id, name, type) values
  ('b0000000-0000-0000-0000-00000000000a', 'Conta A', 'joint'),
  ('b0000000-0000-0000-0000-00000000000b', 'Conta B', 'joint'),
  ('b0000000-0000-0000-0000-0000000000ff', 'Conta X', 'joint');

insert into public.categories (id, family_id, name, type, affects_loan) values
  ('c0000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', 'Food', 'expense', false),
  ('c0000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001', 'Mortgage', 'expense', true),
  ('c0000000-0000-0000-0000-000000000003', 'f1000000-0000-0000-0000-000000000001', 'Salary', 'income', false),
  ('c0000000-0000-0000-0000-0000000000ff', 'f2000000-0000-0000-0000-000000000002', 'Food X', 'expense', false);

-- Loans (legacy loans.account_id is NOT NULL → accounts).
insert into public.loans (id, account_id, family_id, name, total_amount, remaining_amount, monthly_payment) values
  ('d0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a', 'f1000000-0000-0000-0000-000000000001', 'Casa', 5000, 5000, 100),
  ('d0000000-0000-0000-0000-000000000009', 'b0000000-0000-0000-0000-00000000000a', 'f1000000-0000-0000-0000-000000000001', 'Clamp', 100, null, 10),
  ('d0000000-0000-0000-0000-0000000000ff', 'b0000000-0000-0000-0000-0000000000ff', 'f2000000-0000-0000-0000-000000000002', 'Carro X', 2000, 2000, 50);

-- Goals (legacy goals.user_id is NOT NULL). G1 on A (F1), GX on X (F2).
insert into public.goals (id, user_id, account_id, bank_account_id, name, target_amount, current_amount) values
  ('e0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000a', 'Férias', 1000, 0),
  ('e0000000-0000-0000-0000-0000000000ff', '33333333-3333-3333-3333-333333333333', 'b0000000-0000-0000-0000-0000000000ff', 'b0000000-0000-0000-0000-0000000000ff', 'Goal X', 1000, 40);

-- ============================================================================ SQL 16
do $$
declare v numeric;
begin
  v := public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000a', 12.34);
  assert v = 1012.34, format('balance +12.34 → %s', v);
  v := public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000a', -12.34);
  assert v = 1000 and hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000;
  -- numeric(14,2): float noise is rounded by the column.
  v := public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000b', 0.1 + 0.2);
  v := public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000b', -0.3);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 500;
  -- Negative balances are allowed (unchanged semantics).
  v := public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000b', -600);
  assert v = -100;
  v := public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000b', 600);
  assert v = 500;
  raise notice 'ok   apply_account_balance_delta_v1';
end $$;

select hf_test.expect_error('balance delta: unknown account',
  $q$select public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-000000000999', 1)$q$, 'P0002', 'bank_account_not_found');
select hf_test.expect_error('balance delta: null delta',
  $q$select public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000a', null)$q$, 'P0001', 'HOMEFUND_INVALID: account id and delta are required.');

do $$
declare v numeric;
begin
  v := public.apply_loan_remaining_delta_v1('d0000000-0000-0000-0000-000000000001', -100);
  assert v = 4900, format('remaining -100 → %s', v);
  v := public.apply_loan_remaining_delta_v1('d0000000-0000-0000-0000-000000000001', 100);
  assert v = 5000;
  -- NULL remaining_amount falls back to total_amount (100), then clamps at 0.
  v := public.apply_loan_remaining_delta_v1('d0000000-0000-0000-0000-000000000009', -30);
  assert v = 70, format('null remaining → total - 30 = %s', v);
  v := public.apply_loan_remaining_delta_v1('d0000000-0000-0000-0000-000000000009', -1000);
  assert v = 0, format('clamp at 0 → %s', v);
  raise notice 'ok   apply_loan_remaining_delta_v1';
end $$;

select hf_test.expect_error('loan delta: unknown loan',
  $q$select public.apply_loan_remaining_delta_v1('d0000000-0000-0000-0000-000000000999', 1)$q$, 'P0002', 'loan_not_found');

-- ============================================================================ SQL 17
-- Normal income on A: +200.
do $$
declare
  r jsonb;
  t public.transactions%rowtype;
begin
  r := public.create_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('income', 'b0000000-0000-0000-0000-00000000000a', null, 200, '2026-01-05',
      'Salário', 'a1000000-0000-0000-0000-000000000001', array[]::text[],
      'c0000000-0000-0000-0000-000000000003', null, null));
  select * into t from public.transactions where id = (r -> 'transaction' ->> 'id')::uuid;
  assert found, 'income row inserted';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1200, 'A = 1000 + 200';
  assert t.amount = 200 and t.type::text = 'income' and t.date = '2026-01-05';
  assert t.created_by = '11111111-1111-1111-1111-111111111111' and t.category_id = 'c0000000-0000-0000-0000-000000000003';
  -- T407 (SQL 23b): legacy columns are no longer written.
  assert t.account_id is null and t.user_id is null and t.category is null, 'legacy columns NULL';
  assert t.assigned_to = 'a1000000-0000-0000-0000-000000000001';
  assert t.description = 'Salário [members:a1000000-0000-0000-0000-000000000001]', t.description;
  assert (r -> 'transaction' ->> 'bank_account_id')::uuid = 'b0000000-0000-0000-0000-00000000000a';
  raise notice 'ok   create_transaction_v1 normal income';
end $$;

-- Expense with a loan (category affects_loan): A −100, Casa remaining −100, [loan:] tag appended.
do $$
declare
  r jsonb;
  t public.transactions%rowtype;
begin
  r := public.create_transaction_v1(
    '22222222-2222-2222-2222-222222222222', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 100, '2026-01-06',
      'Prestação', null, array['a1000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000002'],
      'c0000000-0000-0000-0000-000000000002', 'd0000000-0000-0000-0000-000000000001', null));
  select * into t from public.transactions where id = (r -> 'transaction' ->> 'id')::uuid;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1100, 'A = 1200 - 100';
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 4900, 'Casa = 5000 - 100';
  assert t.assigned_to = 'a1000000-0000-0000-0000-000000000001', 'first member id is the assignee';
  assert t.description = 'Prestação [members:a1000000-0000-0000-0000-000000000001,a2000000-0000-0000-0000-000000000002] [loan:d0000000-0000-0000-0000-000000000001]', t.description;
  assert t.category_id = 'c0000000-0000-0000-0000-000000000002' and t.category is null;
  raise notice 'ok   create_transaction_v1 expense with loan';
end $$;

-- Transfer A → B 50: two rows, one transfers row, two balances.
do $$
declare
  r jsonb;
  v_tr uuid := '70000000-0000-0000-0000-000000000001';
  s public.transactions%rowtype;
  d public.transactions%rowtype;
begin
  r := public.create_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('transfer', 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b',
      50, '2026-01-07', null, null, array[]::text[], null, null, v_tr));
  assert (r ->> 'transfer_id')::uuid = v_tr;
  assert jsonb_array_length(r -> 'transactions') = 2;
  select * into s from public.transactions where id = (r -> 'transactions' -> 0 ->> 'id')::uuid;
  select * into d from public.transactions where id = (r -> 'transactions' -> 1 ->> 'id')::uuid;
  assert s.bank_account_id = 'b0000000-0000-0000-0000-00000000000a' and s.type::text = 'transfer' and s.amount = 50;
  assert d.bank_account_id = 'b0000000-0000-0000-0000-00000000000b' and d.type::text = 'transfer' and d.amount = 50;
  assert s.description = format('Transfer to Conta B [transfer:%s:source]', v_tr), s.description;
  assert d.description = format('Transfer from Conta A [transfer:%s:dest]', v_tr), d.description;
  assert exists (select 1 from public.transfers where id = v_tr and source_account_id = s.bank_account_id
                   and dest_account_id = d.bank_account_id and amount = 50 and description is null);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1050, 'A = 1100 - 50';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 550, 'B = 500 + 50';
  raise notice 'ok   create_transaction_v1 transfer';
end $$;

select hf_test.expect_error('create: account of another family',
  $q$select public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('income', 'b0000000-0000-0000-0000-0000000000ff', null, 10, '2026-01-08', null,
         'a1000000-0000-0000-0000-000000000001', array[]::text[], null, null, null))$q$,
  'HF400', 'source_account_wrong_family');
select hf_test.expect_error('create: transfer to another family',
  $q$select public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('transfer', 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-0000000000ff',
         10, '2026-01-08', null, null, array[]::text[], null, null, '70000000-0000-0000-0000-000000000099'))$q$,
  'HF400', 'destination_account_wrong_family');
select hf_test.expect_error('create: not a family member',
  $q$select public.create_transaction_v1('33333333-3333-3333-3333-333333333333', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('income', 'b0000000-0000-0000-0000-00000000000a', null, 10, '2026-01-08', null,
         'a1000000-0000-0000-0000-000000000001', array[]::text[], null, null, null))$q$,
  'HF403', 'not_family_member');
select hf_test.expect_error('create: affects_loan without loan',
  $q$select public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 10, '2026-01-08', null,
         'a1000000-0000-0000-0000-000000000001', array[]::text[], 'c0000000-0000-0000-0000-000000000002', null, null))$q$,
  'HF400', 'loan_required');
select hf_test.expect_error('create: loan of another family',
  $q$select public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 10, '2026-01-08', null,
         'a1000000-0000-0000-0000-000000000001', array[]::text[], 'c0000000-0000-0000-0000-000000000002',
         'd0000000-0000-0000-0000-0000000000ff', null))$q$,
  'HF400', 'loan_wrong_family');
select hf_test.expect_error('create: member of another family',
  $q$select public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 10, '2026-01-08', null,
         'a3000000-0000-0000-0000-000000000003', array[]::text[], null, null, null))$q$,
  'HF400', 'assigned_member_not_in_family');

-- ============================================================================ SQL 19
-- Normal: change amount (income 200 → 250 on A: +50), then move it to B (A −250, B +250).
do $$
declare
  v_tx uuid := (select id from public.transactions where type::text = 'income' and amount = 200);
  r jsonb;
  t public.transactions%rowtype;
begin
  r := public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx,
    jsonb_build_object(
      'kind', 'normal', 'type', 'income', 'expected', hf_test.expected(v_tx),
      'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', 250, 'date', null,
      'assigned_to', 'a1000000-0000-0000-0000-000000000001',
      'member_ids', jsonb_build_array('a1000000-0000-0000-0000-000000000001'),
      'category_id', 'c0000000-0000-0000-0000-000000000003', 'loan_id', null, 'loan_tag', null,
      'tagged_description', 'Salário [members:a1000000-0000-0000-0000-000000000001]'));
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1100, 'A = 1050 + 50';
  assert (r -> 'transaction' ->> 'amount')::numeric = 250;

  r := public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx,
    jsonb_build_object(
      'kind', 'normal', 'type', 'income', 'expected', hf_test.expected(v_tx),
      'bank_account_id', 'b0000000-0000-0000-0000-00000000000b', 'amount', 250, 'date', '2026-01-09',
      'assigned_to', 'a1000000-0000-0000-0000-000000000001',
      'member_ids', jsonb_build_array('a1000000-0000-0000-0000-000000000001'),
      'category_id', 'c0000000-0000-0000-0000-000000000003', 'loan_id', null, 'loan_tag', null,
      'tagged_description', 'Salário [members:a1000000-0000-0000-0000-000000000001]'));
  select * into t from public.transactions where id = v_tx;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 850, 'A = 1100 - 250';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 800, 'B = 550 + 250';
  assert t.bank_account_id = 'b0000000-0000-0000-0000-00000000000b' and t.account_id is null and t.category is null;
  assert t.date = '2026-01-09';
  raise notice 'ok   update_transaction_v1 normal (amount, account)';
end $$;

-- Normal loan expense: 100 → 150 on the same loan: A −50, Casa −50 (one combined delta).
do $$
declare
  v_tx uuid := (select id from public.transactions where description like '%[loan:d0000000-0000-0000-0000-000000000001]%');
  t public.transactions%rowtype;
begin
  perform public.update_transaction_v1(
    '22222222-2222-2222-2222-222222222222', 'f1000000-0000-0000-0000-000000000001', v_tx,
    jsonb_build_object(
      'kind', 'normal', 'type', 'expense', 'expected', hf_test.expected(v_tx),
      'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', 150, 'date', null,
      'assigned_to', 'a1000000-0000-0000-0000-000000000001',
      'member_ids', jsonb_build_array('a1000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000002'),
      'category_id', 'c0000000-0000-0000-0000-000000000002',
      'loan_id', 'd0000000-0000-0000-0000-000000000001', 'loan_tag', '[loan:d0000000-0000-0000-0000-000000000001]',
      'tagged_description', 'Prestação [members:a1000000-0000-0000-0000-000000000001,a2000000-0000-0000-0000-000000000002]'));
  select * into t from public.transactions where id = v_tx;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 800, 'A = 850 - 50';
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 4850, 'Casa = 4900 - 50';
  assert t.amount = 150 and t.description like '% [loan:d0000000-0000-0000-0000-000000000001]', t.description;
  raise notice 'ok   update_transaction_v1 loan expense';
end $$;

-- Normal loan expense: category → Food without loan (Casa +150, [loan:] tag dropped), then back.
do $$
declare
  v_tx uuid := (select id from public.transactions where description like '%[loan:d0000000-0000-0000-0000-000000000001]%');
  v_patch jsonb;
begin
  v_patch := jsonb_build_object(
    'kind', 'normal', 'type', 'expense', 'expected', hf_test.expected(v_tx),
    'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', 150, 'date', null,
    'assigned_to', 'a1000000-0000-0000-0000-000000000001',
    'member_ids', jsonb_build_array('a1000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000002'),
    'category_id', 'c0000000-0000-0000-0000-000000000001', 'loan_id', null, 'loan_tag', null,
    'tagged_description', 'Prestação [members:a1000000-0000-0000-0000-000000000001,a2000000-0000-0000-0000-000000000002]');
  perform public.update_transaction_v1('22222222-2222-2222-2222-222222222222', 'f1000000-0000-0000-0000-000000000001', v_tx, v_patch);
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 5000, 'Casa = 4850 + 150';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 800, 'A unchanged';
  assert (select description from public.transactions where id = v_tx) not like '%[loan:%';

  v_patch := v_patch || jsonb_build_object(
    'expected', hf_test.expected(v_tx),
    'category_id', 'c0000000-0000-0000-0000-000000000002',
    'loan_id', 'd0000000-0000-0000-0000-000000000001', 'loan_tag', '[loan:d0000000-0000-0000-0000-000000000001]');
  perform public.update_transaction_v1('22222222-2222-2222-2222-222222222222', 'f1000000-0000-0000-0000-000000000001', v_tx, v_patch);
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 4850, 'Casa = 5000 - 150';
  assert (select description from public.transactions where id = v_tx) like '% [loan:d0000000-0000-0000-0000-000000000001]';
  raise notice 'ok   update_transaction_v1 loan removed / re-added';
end $$;

-- Normal: type income → expense (B −500) and back (B +500).
do $$
declare
  v_tx uuid := (select id from public.transactions where type::text = 'income' and amount = 250);
  v_patch jsonb;
begin
  v_patch := jsonb_build_object(
    'kind', 'normal', 'type', 'expense', 'expected', hf_test.expected(v_tx),
    'bank_account_id', 'b0000000-0000-0000-0000-00000000000b', 'amount', 250, 'date', null,
    'assigned_to', 'a1000000-0000-0000-0000-000000000001',
    'member_ids', jsonb_build_array('a1000000-0000-0000-0000-000000000001'),
    'category_id', null, 'loan_id', null, 'loan_tag', null,
    'tagged_description', 'Salário [members:a1000000-0000-0000-0000-000000000001]');
  perform public.update_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, v_patch);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 300, 'B = 800 - 2 * 250';
  assert (select type::text from public.transactions where id = v_tx) = 'expense';
  v_patch := v_patch || jsonb_build_object('type', 'income', 'expected', hf_test.expected(v_tx),
                                           'category_id', 'c0000000-0000-0000-0000-000000000003');
  perform public.update_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, v_patch);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 800, 'B back to 800';
  raise notice 'ok   update_transaction_v1 type change';
end $$;

-- Stale read (expected differs from the locked row) → HF409 and nothing changes.
do $$
declare
  v_tx uuid := (select id from public.transactions where type::text = 'income' and amount = 250);
begin
  perform hf_test.expect_error('update: stale expected → 409',
    format($q$select public.update_transaction_v1('11111111-1111-1111-1111-111111111111',
      'f1000000-0000-0000-0000-000000000001', %L,
      jsonb_build_object('kind', 'normal', 'type', 'income',
        'expected', hf_test.expected(%L) || '{"amount": 249}'::jsonb,
        'bank_account_id', 'b0000000-0000-0000-0000-00000000000b', 'amount', 1, 'date', null,
        'assigned_to', 'a1000000-0000-0000-0000-000000000001', 'member_ids', '[]'::jsonb,
        'category_id', null, 'loan_id', null, 'loan_tag', null, 'tagged_description', null))$q$, v_tx, v_tx),
    'HF409', 'transaction_changed');
  perform hf_test.expect_error('update: move to an account of another family',
    format($q$select public.update_transaction_v1('11111111-1111-1111-1111-111111111111',
      'f1000000-0000-0000-0000-000000000001', %L,
      jsonb_build_object('kind', 'normal', 'type', 'income', 'expected', hf_test.expected(%L),
        'bank_account_id', 'b0000000-0000-0000-0000-0000000000ff', 'amount', 1, 'date', null,
        'assigned_to', 'a1000000-0000-0000-0000-000000000001', 'member_ids', '[]'::jsonb,
        'category_id', null, 'loan_id', null, 'loan_tag', null, 'tagged_description', null))$q$, v_tx, v_tx),
    'HF400', 'account_wrong_family');
end $$;

-- Transfer edit, from the dest row: amount 50 → 80 (A −30, B +30), both rows and transfers updated.
do $$
declare
  v_tr uuid := '70000000-0000-0000-0000-000000000001';
  v_tx uuid := (select id from public.transactions where description like '%[transfer:70000000-0000-0000-0000-000000000001:dest]');
  r jsonb;
begin
  r := public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx,
    jsonb_build_object(
      'kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(v_tx),
      'transfer_id', v_tr,
      'expected_source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'expected_dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
      'source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
      'amount', 80, 'date', '2026-01-07', 'assigned_to', null, 'member_ids', '[]'::jsonb,
      'tagged_description', null,
      'transfer_source_tag', format('[transfer:%s:source]', v_tr),
      'transfer_dest_tag', format('[transfer:%s:dest]', v_tr)));
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 770, 'A = 800 + 50 - 80';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 830, 'B = 800 - 50 + 80';
  assert (select amount from public.transfers where id = v_tr) = 80;
  assert (select count(*) from public.transactions where description like '%[transfer:' || v_tr || '%' and amount = 80) = 2;
  assert (r -> 'transaction' ->> 'id')::uuid = v_tx, 'the edited (dest) row is returned';
  raise notice 'ok   update_transaction_v1 transfer amount';
end $$;

-- Transfer edit, from the source row: destination B → C (to_bank_account_id). Undo A +80 / B −80,
-- apply A −80 / C +80; the dest row moves to C.
do $$
declare
  v_tr uuid := '70000000-0000-0000-0000-000000000001';
  v_tx uuid := (select id from public.transactions where description like '%[transfer:70000000-0000-0000-0000-000000000001:source]');
  d public.transactions%rowtype;
begin
  perform public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx,
    jsonb_build_object(
      'kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(v_tx),
      'transfer_id', v_tr,
      'expected_source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'expected_dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
      'source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'dest_account_id', 'b0000000-0000-0000-0000-00000000000c',
      'amount', 80, 'date', '2026-01-07', 'assigned_to', null, 'member_ids', '[]'::jsonb,
      'tagged_description', null,
      'transfer_source_tag', format('[transfer:%s:source]', v_tr),
      'transfer_dest_tag', format('[transfer:%s:dest]', v_tr)));
  select * into d from public.transactions where description like '%[transfer:70000000-0000-0000-0000-000000000001:dest]';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 770, 'A = 770 + 80 - 80';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 750, 'B = 830 - 80';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000c') = 80, 'C = 0 + 80';
  assert d.bank_account_id = 'b0000000-0000-0000-0000-00000000000c' and d.account_id is null;
  assert d.description = format('Transfer from Conta A [transfer:%s:dest]', v_tr), d.description;
  assert (select dest_account_id from public.transfers where id = v_tr) = 'b0000000-0000-0000-0000-00000000000c';
  assert not exists (select 1 from public.accounts where id = 'b0000000-0000-0000-0000-00000000000c'), 'T407: no legacy mirror';
  raise notice 'ok   update_transaction_v1 transfer destination';
end $$;

-- Transfer edit: wrong transfer_id for the row → transfer_mismatch, nothing changes.
do $$
declare
  v_tx uuid := (select id from public.transactions where description like '%[transfer:70000000-0000-0000-0000-000000000001:source]');
begin
  insert into public.transfers (id, family_id, source_account_id, dest_account_id, amount, date)
  values ('70000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001',
          'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b', 1, '2026-01-01');
  perform hf_test.expect_error('update: transfer of another row',
    format($q$select public.update_transaction_v1('11111111-1111-1111-1111-111111111111',
      'f1000000-0000-0000-0000-000000000001', %L,
      jsonb_build_object('kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(%L),
        'transfer_id', '70000000-0000-0000-0000-000000000002',
        'expected_source_account_id', 'b0000000-0000-0000-0000-00000000000a',
        'expected_dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
        'source_account_id', 'b0000000-0000-0000-0000-00000000000a',
        'dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
        'amount', 5, 'date', '2026-01-07', 'assigned_to', null, 'member_ids', '[]'::jsonb,
        'tagged_description', null,
        'transfer_source_tag', '[transfer:70000000-0000-0000-0000-000000000002:source]',
        'transfer_dest_tag', '[transfer:70000000-0000-0000-0000-000000000002:dest]'))$q$, v_tx, v_tx),
    'HF400', 'transfer_mismatch');
  delete from public.transfers where id = '70000000-0000-0000-0000-000000000002';
end $$;

-- ============================================================================ SQL 14 + 18 + 19: goal movements
-- Allocate 100 from A (A −100, G1 +100) and release 30 (A +30, G1 −30) through SQL 14.
do $$
declare r jsonb;
begin
  r := public.apply_goal_movement_v1(
    '60000000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001',
    'e0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a',
    '11111111-1111-1111-1111-111111111111', 'allocate', 10000, '2026-01-10', null, null, null, null);
  r := public.apply_goal_movement_v1(
    '60000000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001',
    'e0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a',
    '11111111-1111-1111-1111-111111111111', 'release', 3000, '2026-01-11', null, null, null, null);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 700, 'A = 770 - 100 + 30';
  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = 70, 'G1 = 100 - 30';
  raise notice 'ok   apply_goal_movement_v1 allocate/release (setup)';
end $$;

-- Goal movement edit: allocate 100 → 120 (A −20, G1 +20).
do $$
declare
  v_tx uuid := (select id from public.transactions where description like '%[goal-move:allocate]%');
  t public.transactions%rowtype;
begin
  perform public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx,
    jsonb_build_object(
      'kind', 'goal_move', 'expected', hf_test.expected(v_tx),
      'goal_id', 'e0000000-0000-0000-0000-000000000001', 'move_type', 'allocate',
      'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', 120, 'date', '2026-01-10',
      'description', 'Transferência para goal: Férias',
      'goal_tags', '[goal:e0000000-0000-0000-0000-000000000001] [goal-move:allocate]'));
  select * into t from public.transactions where id = v_tx;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 680, 'A = 700 - 20';
  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = 90, 'G1 = 70 + 20';
  assert t.amount = 120 and t.description = 'Transferência para goal: Férias [goal:e0000000-0000-0000-0000-000000000001] [goal-move:allocate]', t.description;
  raise notice 'ok   update_transaction_v1 goal movement';
end $$;

-- ============================================================================ SQL 18
-- Deleting the allocate (120) while the release (30) exists would leave G1 at 90 − 120 < 0.
do $$
declare
  v_alloc uuid := (select id from public.transactions where description like '%[goal-move:allocate]%');
begin
  perform hf_test.expect_error('delete: goal allocate below zero',
    format($q$select public.delete_transaction_v1('11111111-1111-1111-1111-111111111111',
      'f1000000-0000-0000-0000-000000000001', %L, null)$q$, v_alloc),
    'HF400', 'goal_insufficient_funds');
end $$;

-- Release first (A −30, G1 +30), then allocate (A +120, G1 −120).
do $$
declare
  v_release uuid := (select id from public.transactions where description like '%[goal-move:release]%');
  v_alloc uuid := (select id from public.transactions where description like '%[goal-move:allocate]%');
  r jsonb;
begin
  r := public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_release, null);
  assert r ->> 'kind' = 'goal_move' and (r ->> 'deleted_count')::int = 1;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 650, 'A = 680 - 30';
  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = 120, 'G1 = 90 + 30';
  r := public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_alloc, null);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 770, 'A = 650 + 120';
  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = 0, 'G1 = 120 - 120';
  assert not exists (select 1 from public.transactions where description like '%[goal:%');
  raise notice 'ok   delete_transaction_v1 goal allocate/release';
end $$;

-- Goal of ANOTHER family in the tag (N-01): 404 goal_not_found, nothing changes (GX stays 40).
do $$
declare v_tx uuid := '50000000-0000-0000-0000-000000000001';
begin
  insert into public.transactions (id, family_id, bank_account_id, account_id, created_by, user_id,
                                   amount, type, category, description, date)
  values (v_tx, 'f1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a',
          'b0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111',
          '11111111-1111-1111-1111-111111111111', 10, 'transfer', 'Goal movement',
          'x [goal:e0000000-0000-0000-0000-0000000000ff] [goal-move:allocate]', '2026-01-12');
  perform hf_test.expect_error('delete: goal of another family',
    format($q$select public.delete_transaction_v1('11111111-1111-1111-1111-111111111111',
      'f1000000-0000-0000-0000-000000000001', %L, null)$q$, v_tx),
    'HF404', 'goal_not_found');
  assert hf_test.goal('e0000000-0000-0000-0000-0000000000ff') = 40;
  delete from public.transactions where id = v_tx;
end $$;

-- A transaction of another family / a non-member caller.
do $$
declare v_tx uuid := (select id from public.transactions where type::text = 'income' and amount = 250);
begin
  perform hf_test.expect_error('delete: transaction of another family',
    format($q$select public.delete_transaction_v1('33333333-3333-3333-3333-333333333333',
      'f2000000-0000-0000-0000-000000000002', %L, null)$q$, v_tx),
    'HF404', 'transaction_not_found');
  perform hf_test.expect_error('delete: not a member',
    format($q$select public.delete_transaction_v1('33333333-3333-3333-3333-333333333333',
      'f1000000-0000-0000-0000-000000000001', %L, null)$q$, v_tx),
    'HF403', 'not_family_member');
end $$;

-- Normal income 250 on B: B −250.
do $$
declare
  v_tx uuid := (select id from public.transactions where type::text = 'income' and amount = 250);
  r jsonb;
begin
  r := public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, null);
  assert r ->> 'kind' = 'normal';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 500, 'B = 750 - 250';
  assert not exists (select 1 from public.transactions where id = v_tx);
  raise notice 'ok   delete_transaction_v1 normal';
end $$;

-- Loan expense 150: A +150, Casa +150.
do $$
declare
  v_tx uuid := (select id from public.transactions where description like '%[loan:d0000000-0000-0000-0000-000000000001]%');
begin
  perform public.delete_transaction_v1('22222222-2222-2222-2222-222222222222', 'f1000000-0000-0000-0000-000000000001', v_tx, null);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 920, 'A = 770 + 150';
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 5000, 'Casa = 4850 + 150';
  raise notice 'ok   delete_transaction_v1 loan expense';
end $$;

-- Transfer (80, A → B): wrong / missing p_transfer_id are refused; then A +80, B −80, both rows and
-- the transfers row deleted.
do $$
declare
  v_tr uuid := '70000000-0000-0000-0000-000000000001';
  v_tx uuid := (select id from public.transactions where description like '%[transfer:70000000-0000-0000-0000-000000000001:source]');
  r jsonb;
begin
  perform hf_test.expect_error('delete: transfer without p_transfer_id',
    format($q$select public.delete_transaction_v1('11111111-1111-1111-1111-111111111111',
      'f1000000-0000-0000-0000-000000000001', %L, null)$q$, v_tx),
    'HF400', 'invalid_payload');
  r := public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, v_tr);
  assert r ->> 'kind' = 'transfer' and (r ->> 'deleted_count')::int = 2, r::text;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000, 'A = 920 + 80';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000c') = 0, 'C = 80 - 80';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 500, 'B unchanged';
  assert not exists (select 1 from public.transfers where id = v_tr);
  assert not exists (select 1 from public.transactions where description like '%[transfer:%');
  raise notice 'ok   delete_transaction_v1 transfer';
end $$;

-- Back to the initial balances: every create/update/delete above was symmetric.
do $$
begin
  assert (select count(*) from public.transactions) = 0, 'no transactions left';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = 500;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000c') = 0;
  assert hf_test.balance('b0000000-0000-0000-0000-0000000000ff') = 300;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 5000;
  raise notice 'ok   balances back to the initial state';
end $$;

-- ============================================================================ SQL 20
select hf_test.expect_error('loan payment: amount > remaining',
  $q$select public.record_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       'd0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a', null, 5000.01, '2026-02-01', null)$q$,
  'HF400', 'amount_exceeds_remaining');
select hf_test.expect_error('loan payment: loan of another family',
  $q$select public.record_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       'd0000000-0000-0000-0000-0000000000ff', 'b0000000-0000-0000-0000-00000000000a', null, 10, '2026-02-01', null)$q$,
  'HF400', 'loan_wrong_family');
select hf_test.expect_error('loan payment: account of another family',
  $q$select public.record_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       'd0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-0000000000ff', null, 10, '2026-02-01', null)$q$,
  'HF400', 'account_wrong_family');

-- With an account: expense transaction + A −200 + Casa −200; delete reverts all three.
do $$
declare
  r jsonb;
  v_payment uuid;
  v_tx uuid;
  t public.transactions%rowtype;
begin
  r := public.record_loan_payment_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    'd0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a',
    'c0000000-0000-0000-0000-000000000002', 200, '2026-02-01', null);
  v_payment := (r -> 'payment' ->> 'id')::uuid;
  v_tx := (r ->> 'transaction_id')::uuid;
  select * into t from public.transactions where id = v_tx;
  assert found and t.type::text = 'expense' and t.amount = 200 and t.description = 'Loan payment'
     and t.category_id = 'c0000000-0000-0000-0000-000000000002' and t.category is null and t.account_id is null and t.user_id is null;
  assert (select transaction_id from public.loan_payments where id = v_payment) = v_tx;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 800, 'A = 1000 - 200';
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 4800, 'Casa = 5000 - 200';
  assert (r ->> 'remaining_amount')::numeric = 4800;

  r := public.delete_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_payment);
  assert (r ->> 'legacy')::boolean = false;
  assert not exists (select 1 from public.loan_payments where id = v_payment);
  assert not exists (select 1 from public.transactions where id = v_tx);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000, 'A back to 1000';
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 5000, 'Casa back to 5000';
  raise notice 'ok   record/delete_loan_payment_v1 with account';
end $$;

-- Without an account (and legacy payment without transaction_id): only remaining_amount moves.
do $$
declare
  r jsonb;
  v_payment uuid;
begin
  r := public.record_loan_payment_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    'd0000000-0000-0000-0000-000000000001', null, null, 50, '2026-02-02', 'Manual');
  v_payment := (r -> 'payment' ->> 'id')::uuid;
  assert r -> 'transaction_id' = 'null'::jsonb;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 4950;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000;
  r := public.delete_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_payment);
  assert (r ->> 'legacy')::boolean = true;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 5000;

  -- A payment recorded before SQL 20 (no transaction_id).
  insert into public.loan_payments (id, loan_id, amount, paid_at)
  values ('40000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000001', 25, '2025-12-01');
  update public.loans set remaining_amount = 4975 where id = 'd0000000-0000-0000-0000-000000000001';
  perform public.delete_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
                                        '40000000-0000-0000-0000-000000000001');
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 5000;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000;
  raise notice 'ok   record/delete_loan_payment_v1 without account / legacy';
end $$;

select hf_test.expect_error('delete payment: unknown payment',
  $q$select public.delete_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       '40000000-0000-0000-0000-000000000999')$q$,
  'HF404', 'payment_not_found');

-- Deleting the payment's transaction in Activity (SQL 18) unlinks the payment (ON DELETE SET NULL);
-- deleting the payment afterwards only reverts remaining_amount (the balance was reverted by SQL 18).
do $$
declare
  r jsonb;
  v_payment uuid;
begin
  r := public.record_loan_payment_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    'd0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a', null, 100, '2026-02-03', null);
  v_payment := (r -> 'payment' ->> 'id')::uuid;
  perform public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
                                       (r ->> 'transaction_id')::uuid, null);
  assert (select transaction_id from public.loan_payments where id = v_payment) is null;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000;
  r := public.delete_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_payment);
  assert (r ->> 'legacy')::boolean = true;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = 1000;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = 5000;
  raise notice 'ok   loan payment whose transaction was deleted in Activity';
end $$;

\echo 10_finance_rpc_test: all assertions passed
