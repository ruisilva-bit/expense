-- SQL 21b (T402) with data: every RPC that writes a tagged transaction fills the SQL 21 metadata
-- columns AND keeps exactly the same tags in `description`; the reversal branches (SQL 18 delete,
-- SQL 20 delete_loan_payment) read the columns first and the tags only as a fallback.
-- DISPOSABLE local database only. Needs the fixtures and helpers (hf_test) of 10_finance_rpc_test.sql.
-- Balances / remaining / goals are checked as deltas (40 inserted rows without moving balances).

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- The 7 metadata columns of one row (absent keys = NULL).
create function pg_temp.cols(p_id uuid) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'goal_id', goal_id, 'goal_move_type', goal_move_type, 'transfer_id', transfer_id,
    'transfer_side', transfer_side, 'loan_id', loan_id, 'recurring_id', recurring_id,
    'recurring_occurrence_date', recurring_occurrence_date))
  from public.transactions where id = p_id
$$;

-- ============================================================================ create_transaction_v1
do $$
declare
  r jsonb;
  t public.transactions%rowtype;
  v_a numeric := hf_test.balance('b0000000-0000-0000-0000-00000000000a');
  v_casa numeric := hf_test.remaining('d0000000-0000-0000-0000-000000000001');
begin
  -- Expense, affects_loan category + loan: loan_id = loan, [loan:] tag as before.
  r := public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 40, '2026-03-01', 'T402 loan',
      'a1000000-0000-0000-0000-000000000001', array[]::text[], 'c0000000-0000-0000-0000-000000000002',
      'd0000000-0000-0000-0000-000000000001', null));
  select * into t from public.transactions where id = (r -> 'transaction' ->> 'id')::uuid;
  assert t.description = 'T402 loan [members:a1000000-0000-0000-0000-000000000001] [loan:d0000000-0000-0000-0000-000000000001]', t.description;
  assert pg_temp.cols(t.id) = '{"loan_id": "d0000000-0000-0000-0000-000000000001"}'::jsonb, pg_temp.cols(t.id)::text;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa - 40;

  -- Expense with a loan but a category that does NOT affect loans: no tag, so no column either.
  r := public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 5, '2026-03-01', 'T402 food',
      'a1000000-0000-0000-0000-000000000001', array[]::text[], 'c0000000-0000-0000-0000-000000000001',
      'd0000000-0000-0000-0000-000000000001', null));
  select * into t from public.transactions where id = (r -> 'transaction' ->> 'id')::uuid;
  assert t.description = 'T402 food [members:a1000000-0000-0000-0000-000000000001]', t.description;
  assert pg_temp.cols(t.id) = '{}'::jsonb, pg_temp.cols(t.id)::text;

  -- Income without metadata: every column NULL.
  r := public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('income', 'b0000000-0000-0000-0000-00000000000a', null, 45, '2026-03-01', 'T402 income',
      'a1000000-0000-0000-0000-000000000001', array[]::text[], null, null, null));
  assert pg_temp.cols((r -> 'transaction' ->> 'id')::uuid) = '{}'::jsonb;

  -- Upper-case hex in the tag (loan id typed in upper case): accepted, the column holds the uuid.
  r := public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 1, '2026-03-01', 'T402 upper',
      'a1000000-0000-0000-0000-000000000001', array[]::text[], 'c0000000-0000-0000-0000-000000000002', null, null)
    || jsonb_build_object('loan_id', 'D0000000-0000-0000-0000-000000000001',
                          'loan_tag', '[loan:D0000000-0000-0000-0000-000000000001]'));
  select * into t from public.transactions where id = (r -> 'transaction' ->> 'id')::uuid;
  assert t.description like '% [loan:D0000000-0000-0000-0000-000000000001]', t.description;
  assert t.loan_id = 'd0000000-0000-0000-0000-000000000001';

  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = v_a - 40 - 5 + 45 - 1;
  raise notice 'ok   create_transaction_v1 normal: loan_id only with the [loan:] tag, tags unchanged';
end $$;

do $$
declare
  v_tr uuid := '74020000-0000-0000-0000-000000000001';
  r jsonb;
  s public.transactions%rowtype;
  d public.transactions%rowtype;
begin
  r := public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    hf_test.create_payload('transfer', 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b',
      25, '2026-03-02', null, null, array[]::text[], null, null, v_tr));
  select * into s from public.transactions where id = (r -> 'transactions' -> 0 ->> 'id')::uuid;
  select * into d from public.transactions where id = (r -> 'transactions' -> 1 ->> 'id')::uuid;
  assert s.description = format('Transfer to Conta B [transfer:%s:source]', v_tr), s.description;
  assert d.description = format('Transfer from Conta A [transfer:%s:dest]', v_tr), d.description;
  assert pg_temp.cols(s.id) = jsonb_build_object('transfer_id', v_tr, 'transfer_side', 'source'), pg_temp.cols(s.id)::text;
  assert pg_temp.cols(d.id) = jsonb_build_object('transfer_id', v_tr, 'transfer_side', 'dest'), pg_temp.cols(d.id)::text;
  raise notice 'ok   create_transaction_v1 transfer: transfer_id + source/dest on both rows, tags unchanged';
end $$;

-- Tags that name another id than the one written to the columns are refused (nothing written).
select hf_test.expect_error('create: transfer tag of another transfer',
  $q$select public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('transfer', 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b',
         10, '2026-03-02', null, null, array[]::text[], null, null, '74020000-0000-0000-0000-000000000002')
       || jsonb_build_object('transfer_dest_tag', '[transfer:74020000-0000-0000-0000-000000000099:dest]'))$q$,
  'HF400', 'invalid_payload');
select hf_test.expect_error('create: loan tag of another loan',
  $q$select public.create_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
       hf_test.create_payload('expense', 'b0000000-0000-0000-0000-00000000000a', null, 10, '2026-03-02', null,
         'a1000000-0000-0000-0000-000000000001', array[]::text[], 'c0000000-0000-0000-0000-000000000002',
         'd0000000-0000-0000-0000-000000000001', null)
       || jsonb_build_object('loan_tag', '[loan:d0000000-0000-0000-0000-000000000009]'))$q$,
  'HF400', 'invalid_payload');

-- ============================================================================ update_transaction_v1
-- Normal: loan dropped → loan_id NULL with the tag; re-added → both back. recurring_* is kept
-- (never recalculated from the input) and, since 21c (T403), its tag is written back at the end of
-- the rebuilt description, so column and tag stay coherent.
do $$
declare
  v_tx uuid := (select id from public.transactions where description like 'T402 loan %');
  v_patch jsonb;
  v_casa numeric := hf_test.remaining('d0000000-0000-0000-0000-000000000001');
begin
  update public.transactions
     set recurring_id = 'c4020000-0000-0000-0000-000000000001', recurring_occurrence_date = '2026-03-01'
   where id = v_tx;
  v_patch := jsonb_build_object(
    'kind', 'normal', 'type', 'expense', 'expected', hf_test.expected(v_tx),
    'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', 40, 'date', null,
    'assigned_to', 'a1000000-0000-0000-0000-000000000001', 'member_ids', '[]'::jsonb,
    'category_id', 'c0000000-0000-0000-0000-000000000001', 'loan_id', null, 'loan_tag', null,
    'tagged_description', 'T402 loan [members:a1000000-0000-0000-0000-000000000001]');
  perform public.update_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, v_patch);
  assert (select description from public.transactions where id = v_tx) = 'T402 loan [members:a1000000-0000-0000-0000-000000000001] [recurring:c4020000-0000-0000-0000-000000000001:2026-03-01]';
  assert pg_temp.cols(v_tx) = '{"recurring_id": "c4020000-0000-0000-0000-000000000001", "recurring_occurrence_date": "2026-03-01"}'::jsonb,
    pg_temp.cols(v_tx)::text;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa + 40;

  v_patch := v_patch || jsonb_build_object(
    'expected', hf_test.expected(v_tx), 'category_id', 'c0000000-0000-0000-0000-000000000002',
    'loan_id', 'd0000000-0000-0000-0000-000000000001', 'loan_tag', '[loan:d0000000-0000-0000-0000-000000000001]');
  perform public.update_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, v_patch);
  assert (select description from public.transactions where id = v_tx)
         = 'T402 loan [members:a1000000-0000-0000-0000-000000000001] [loan:d0000000-0000-0000-0000-000000000001] [recurring:c4020000-0000-0000-0000-000000000001:2026-03-01]';
  assert pg_temp.cols(v_tx) = '{"loan_id": "d0000000-0000-0000-0000-000000000001", "recurring_id": "c4020000-0000-0000-0000-000000000001", "recurring_occurrence_date": "2026-03-01"}'::jsonb,
    pg_temp.cols(v_tx)::text;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa;

  update public.transactions set recurring_id = null, recurring_occurrence_date = null where id = v_tx;
  raise notice 'ok   update_transaction_v1 normal: loan_id follows the [loan:] tag, other columns kept';
end $$;

-- Transfer: a row created before 21b (tags only, columns NULL) gets transfer_id/side on edit;
-- descriptions identical to the old function's.
do $$
declare
  v_tr uuid := '74020000-0000-0000-0000-000000000001';
  v_dest uuid := (select id from public.transactions where description = format('Transfer from Conta A [transfer:%s:dest]', v_tr));
  v_src uuid := (select id from public.transactions where description = format('Transfer to Conta B [transfer:%s:source]', v_tr));
begin
  update public.transactions set transfer_id = null, transfer_side = null where id in (v_src, v_dest);
  perform public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_dest,
    jsonb_build_object(
      'kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(v_dest),
      'transfer_id', v_tr,
      'expected_source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'expected_dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
      'source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'dest_account_id', 'b0000000-0000-0000-0000-00000000000c',
      'amount', 30, 'date', '2026-03-02', 'assigned_to', null, 'member_ids', '[]'::jsonb,
      'tagged_description', null,
      'transfer_source_tag', format('[transfer:%s:source]', v_tr),
      'transfer_dest_tag', format('[transfer:%s:dest]', v_tr)));
  assert (select description from public.transactions where id = v_src) = format('Transfer to Conta C [transfer:%s:source]', v_tr);
  assert (select description from public.transactions where id = v_dest) = format('Transfer from Conta A [transfer:%s:dest]', v_tr);
  assert pg_temp.cols(v_src) = jsonb_build_object('transfer_id', v_tr, 'transfer_side', 'source'), pg_temp.cols(v_src)::text;
  assert pg_temp.cols(v_dest) = jsonb_build_object('transfer_id', v_tr, 'transfer_side', 'dest'), pg_temp.cols(v_dest)::text;
  raise notice 'ok   update_transaction_v1 transfer: transfer_id/side written on both rows, tags unchanged';
end $$;

-- Transfer whose dest row is missing: the inserted row gets the columns too.
do $$
declare
  v_tr uuid := '74020000-0000-0000-0000-000000000001';
  v_src uuid := (select id from public.transactions where description = format('Transfer to Conta C [transfer:%s:source]', v_tr));
  v_dest uuid := (select id from public.transactions where description = format('Transfer from Conta A [transfer:%s:dest]', v_tr));
  v_new uuid;
begin
  -- Simulate a lost dest row (its balance effect stays: the edit undoes transfers.amount anyway).
  delete from public.transactions where id = v_dest;
  perform public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_src,
    jsonb_build_object(
      'kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(v_src),
      'transfer_id', v_tr,
      'expected_source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'expected_dest_account_id', 'b0000000-0000-0000-0000-00000000000c',
      'source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'dest_account_id', 'b0000000-0000-0000-0000-00000000000c',
      'amount', 30, 'date', '2026-03-02', 'assigned_to', null, 'member_ids', '[]'::jsonb,
      'tagged_description', null,
      'transfer_source_tag', format('[transfer:%s:source]', v_tr),
      'transfer_dest_tag', format('[transfer:%s:dest]', v_tr)));
  select id into v_new from public.transactions where description = format('Transfer from Conta A [transfer:%s:dest]', v_tr);
  assert v_new is not null and v_new <> v_dest;
  assert pg_temp.cols(v_new) = jsonb_build_object('transfer_id', v_tr, 'transfer_side', 'dest'), pg_temp.cols(v_new)::text;
  raise notice 'ok   update_transaction_v1 transfer: re-inserted dest row has transfer_id/side';
end $$;

-- ============================================================================ delete_transaction_v1
-- Transfer: linked rows are found by transfer_id even without the tag; both deleted, balances reverted.
do $$
declare
  v_tr uuid := '74020000-0000-0000-0000-000000000001';
  v_src uuid := (select id from public.transactions where transfer_id = '74020000-0000-0000-0000-000000000001' and transfer_side = 'source');
  v_dest uuid := (select id from public.transactions where transfer_id = '74020000-0000-0000-0000-000000000001' and transfer_side = 'dest');
  v_a numeric := hf_test.balance('b0000000-0000-0000-0000-00000000000a');
  v_c numeric := hf_test.balance('b0000000-0000-0000-0000-00000000000c');
  r jsonb;
begin
  update public.transactions set description = 'untagged dest' where id = v_dest;
  r := public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_src, v_tr);
  assert (r ->> 'deleted_count')::int = 2, r::text;
  assert not exists (select 1 from public.transactions where id in (v_src, v_dest));
  assert not exists (select 1 from public.transfers where id = v_tr);
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = v_a + 30;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000c') = v_c - 30;
  raise notice 'ok   delete_transaction_v1 transfer: linked row found by transfer_id';
end $$;

-- Loan: the column wins over the tag (tag removed by hand → still reverted); without the column
-- (row not backfilled) the tag is still used.
do $$
declare
  v_tx uuid := (select id from public.transactions where description like 'T402 loan %');
  v_up uuid := (select id from public.transactions where description like 'T402 upper %');
  v_casa numeric := hf_test.remaining('d0000000-0000-0000-0000-000000000001');
begin
  update public.transactions set description = 'T402 loan (tag lost)' where id = v_tx;
  perform public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, null);
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa + 40, 'reverted through loan_id';

  update public.transactions set loan_id = null where id = v_up;
  perform public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_up, null);
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa + 41, 'reverted through the [loan:] tag';
  raise notice 'ok   delete_transaction_v1 loan: column first, tag fallback';
end $$;

-- ============================================================================ apply_goal_movement_v1
do $$
declare
  r jsonb;
  t public.transactions%rowtype;
  v_goal uuid := 'e0000000-0000-0000-0000-000000000001';
  v_g numeric := hf_test.goal('e0000000-0000-0000-0000-000000000001');
  v_casa numeric := hf_test.remaining('d0000000-0000-0000-0000-000000000001');
begin
  r := public.apply_goal_movement_v1(
    '64020000-0000-0000-0000-000000000001', 'f1000000-0000-0000-0000-000000000001', v_goal,
    'b0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'allocate', 5000, '2026-03-03',
    null, null, null, null);
  select * into t from public.transactions where id = (r ->> 'transaction_id')::uuid;
  assert t.description = format('Transferência para goal: Férias [goal:%s] [goal-move:allocate]', v_goal), t.description;
  assert pg_temp.cols(t.id) = jsonb_build_object('goal_id', v_goal, 'goal_move_type', 'allocate'), pg_temp.cols(t.id)::text;

  -- Buffer so that the allocate above can be deleted later despite the spends below.
  perform public.apply_goal_movement_v1(
    '64020000-0000-0000-0000-000000000004', 'f1000000-0000-0000-0000-000000000001', v_goal,
    'b0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'allocate', 2000, '2026-03-03',
    'T402 buffer', null, null, null);

  -- Spend with an affects_loan category + loan: [loan:] tag and loan_id.
  r := public.apply_goal_movement_v1(
    '64020000-0000-0000-0000-000000000002', 'f1000000-0000-0000-0000-000000000001', v_goal,
    'b0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'spend', 1000, '2026-03-03',
    'Prestação', 'c0000000-0000-0000-0000-000000000002', 'd0000000-0000-0000-0000-000000000001', null);
  select * into t from public.transactions where id = (r ->> 'transaction_id')::uuid;
  assert t.description = format('Prestação [loan:d0000000-0000-0000-0000-000000000001] [goal:%s] [goal-move:spend]', v_goal), t.description;
  assert pg_temp.cols(t.id) = jsonb_build_object('goal_id', v_goal, 'goal_move_type', 'spend',
                                                 'loan_id', 'd0000000-0000-0000-0000-000000000001'), pg_temp.cols(t.id)::text;
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa - 10;

  -- Spend with a loan but a category that does not affect loans: no tag, no loan_id.
  r := public.apply_goal_movement_v1(
    '64020000-0000-0000-0000-000000000003', 'f1000000-0000-0000-0000-000000000001', v_goal,
    'b0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'spend', 500, '2026-03-03',
    'Jantar', 'c0000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000001', null);
  select * into t from public.transactions where id = (r ->> 'transaction_id')::uuid;
  assert t.description = format('Jantar [goal:%s] [goal-move:spend]', v_goal), t.description;
  assert pg_temp.cols(t.id) = jsonb_build_object('goal_id', v_goal, 'goal_move_type', 'spend'), pg_temp.cols(t.id)::text;

  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = v_g + 50 + 20 - 10 - 5;
  raise notice 'ok   apply_goal_movement_v1: goal_id, goal_move_type and loan_id (only with the tag)';
end $$;

-- update (goal movement) writes goal_id/goal_move_type on a row without them; delete reads the
-- columns first (tags removed by hand → still a goal movement, goal reverted).
do $$
declare
  v_goal uuid := 'e0000000-0000-0000-0000-000000000001';
  v_tx uuid := (select id from public.transactions where description = 'Transferência para goal: Férias [goal:e0000000-0000-0000-0000-000000000001] [goal-move:allocate]'
                 and date = '2026-03-03');
  v_g numeric := hf_test.goal('e0000000-0000-0000-0000-000000000001');
  v_a numeric := hf_test.balance('b0000000-0000-0000-0000-00000000000a');
  r jsonb;
begin
  update public.transactions set goal_id = null, goal_move_type = null where id = v_tx;
  perform public.update_transaction_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx,
    jsonb_build_object(
      'kind', 'goal_move', 'expected', hf_test.expected(v_tx),
      'goal_id', v_goal, 'move_type', 'allocate',
      'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', 60, 'date', '2026-03-03',
      'description', 'Transferência para goal: Férias',
      'goal_tags', format('[goal:%s] [goal-move:allocate]', v_goal)));
  assert (select description from public.transactions where id = v_tx)
         = format('Transferência para goal: Férias [goal:%s] [goal-move:allocate]', v_goal);
  assert pg_temp.cols(v_tx) = jsonb_build_object('goal_id', v_goal, 'goal_move_type', 'allocate'), pg_temp.cols(v_tx)::text;
  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = v_g + 10;

  update public.transactions set description = 'goal tags lost' where id = v_tx;
  r := public.delete_transaction_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_tx, null);
  assert r ->> 'kind' = 'goal_move', r::text;
  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = v_g + 10 - 60;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = v_a - 10 + 60;
  raise notice 'ok   update/delete goal movement: columns written, delete reads them first';
end $$;

-- A spend found through goal_move_type alone is still not deletable.
select hf_test.expect_error('delete: spend by column',
  format($q$select public.delete_transaction_v1('11111111-1111-1111-1111-111111111111',
           'f1000000-0000-0000-0000-000000000001', %L, null)$q$,
         (select id from public.transactions where description like 'Jantar [goal:%')),
  'HF400', 'goal_spend_not_deletable');

-- ============================================================================ loan payments (SQL 20)
-- record_loan_payment_v1 is unchanged: no [loan:] tag, so loan_id stays NULL. delete_loan_payment_v1
-- reads loan_id first for the effect of a transaction edited into a loan expense.
do $$
declare
  r jsonb;
  v_payment uuid;
  v_tx uuid;
  v_casa numeric := hf_test.remaining('d0000000-0000-0000-0000-000000000001');
  v_a numeric := hf_test.balance('b0000000-0000-0000-0000-00000000000a');
begin
  r := public.record_loan_payment_v1(
    '11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001',
    'd0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a',
    'c0000000-0000-0000-0000-000000000002', 70, '2026-03-04', null);
  v_payment := (r -> 'payment' ->> 'id')::uuid;
  v_tx := (r ->> 'transaction_id')::uuid;
  assert (select description from public.transactions where id = v_tx) = 'Loan payment';
  assert pg_temp.cols(v_tx) = '{}'::jsonb, pg_temp.cols(v_tx)::text;

  -- As if edited in Activity into a loan expense written by 21b (column set; tag removed to prove
  -- the column is read).
  update public.transactions set loan_id = 'd0000000-0000-0000-0000-000000000001' where id = v_tx;
  r := public.delete_loan_payment_v1('11111111-1111-1111-1111-111111111111', 'f1000000-0000-0000-0000-000000000001', v_payment);
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa + 70, 'payment −70, then +70 (payment) +70 (loan_id effect)';
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = v_a;
  perform public.apply_loan_remaining_delta_v1('d0000000-0000-0000-0000-000000000001', -70);
  raise notice 'ok   record/delete_loan_payment_v1: no loan_id on the payment row; delete reads loan_id first';
end $$;

-- ============================================================================ coherence
-- Every row written by the RPCs above: a column is set iff its tag is in the description.
do $$
declare v_bad int;
begin
  select count(*) into v_bad
    from public.transactions
   where (description like 'T402%' or description like 'Prestação [loan:%' or description like 'Jantar%'
          or description like 'Transfer % [transfer:74020000-%' or description = 'Loan payment')
     and ((goal_id is not null) <> (description ~ '\[goal:[0-9a-fA-F-]{36}\]')
       or (goal_move_type is not null) <> (description ~ '\[goal-move:(allocate|release|spend)\]')
       or (transfer_id is not null) <> (description ~ '\[transfer:[0-9a-fA-F-]{36}(:(source|dest))?\]')
       or (loan_id is not null) <> (description ~ '\[loan:[0-9a-fA-F-]{36}\]')
       or lower(loan_id::text) is distinct from lower((regexp_match(description, '\[loan:([0-9a-fA-F-]{36})\]'))[1]));
  assert v_bad = 0, format('%s rows with column/tag divergence', v_bad);
  raise notice 'ok   column and tag coherent on every row written by the RPCs';
end $$;

\echo 41_rpc_dual_write_test: all assertions passed
