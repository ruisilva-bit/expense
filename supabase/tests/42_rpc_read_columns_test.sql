-- SQL 21c (T403) with data: update_transaction_v1 reads the metadata COLUMNS first (tags only as
-- fallback) and keeps the recurring link coherent (column AND tag) when an occurrence is edited.
-- Rows with: only the columns, only the tags, both. DISPOSABLE local database only.
-- Needs the fixtures and helpers (hf_test) of 10_finance_rpc_test.sql.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

create function pg_temp.cols(p_id uuid) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'goal_id', goal_id, 'goal_move_type', goal_move_type, 'transfer_id', transfer_id,
    'transfer_side', transfer_side, 'loan_id', loan_id, 'recurring_id', recurring_id,
    'recurring_occurrence_date', recurring_occurrence_date))
  from public.transactions where id = p_id
$$;

create function pg_temp.mk(p_desc text, p_amount numeric, p_cols jsonb default '{}'::jsonb, p_type text default 'expense')
returns uuid language plpgsql as $$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.transactions (id, family_id, bank_account_id, account_id, created_by, user_id,
                                   amount, type, category, description, date,
                                   goal_id, goal_move_type, transfer_id, transfer_side, loan_id,
                                   recurring_id, recurring_occurrence_date)
  values (v_id, 'f1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a',
          'b0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111',
          '11111111-1111-1111-1111-111111111111', p_amount, p_type::public.transaction_kind, 'Other', p_desc, '2026-04-01',
          (p_cols ->> 'goal_id')::uuid, p_cols ->> 'goal_move_type', (p_cols ->> 'transfer_id')::uuid,
          p_cols ->> 'transfer_side', (p_cols ->> 'loan_id')::uuid,
          (p_cols ->> 'recurring_id')::uuid, (p_cols ->> 'recurring_occurrence_date')::date);
  return v_id;
end $$;

create function pg_temp.normal_patch(p_tx uuid, p_amount numeric, p_tagged text) returns jsonb language sql as $$
  select jsonb_build_object(
    'kind', 'normal', 'type', 'expense', 'expected', hf_test.expected(p_tx),
    'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', p_amount, 'date', null,
    'assigned_to', 'a1000000-0000-0000-0000-000000000001', 'member_ids', '[]'::jsonb,
    'category_id', 'c0000000-0000-0000-0000-000000000001', 'loan_id', null, 'loan_tag', null,
    'tagged_description', p_tagged)
$$;

-- ============================================================================ recurring occurrence edit
do $$
declare
  c_user constant uuid := '11111111-1111-1111-1111-111111111111';
  c_fam constant uuid := 'f1000000-0000-0000-0000-000000000001';
  c_rec constant uuid := 'c4030000-0000-0000-0000-000000000001';
  c_goal constant uuid := 'e0000000-0000-0000-0000-000000000001';
  v_both uuid; v_col uuid; v_tag uuid; v_goalrec uuid;
  v_a numeric := hf_test.balance('b0000000-0000-0000-0000-00000000000a');
  v_g numeric := hf_test.goal('e0000000-0000-0000-0000-000000000001');
  v_tagtxt text := format('[recurring:%s:2026-04-01]', c_rec);
begin
  -- Both column and tag (a row written by the T402 code).
  v_both := pg_temp.mk('T403 both ' || v_tagtxt, 20, jsonb_build_object('recurring_id', c_rec, 'recurring_occurrence_date', '2026-04-01'));
  perform public.update_transaction_v1(c_user, c_fam, v_both, pg_temp.normal_patch(v_both, 30, 'T403 both'));
  assert (select description from public.transactions where id = v_both) = 'T403 both ' || v_tagtxt,
    (select description from public.transactions where id = v_both);
  assert pg_temp.cols(v_both) = jsonb_build_object('recurring_id', c_rec, 'recurring_occurrence_date', '2026-04-01'),
    pg_temp.cols(v_both)::text;

  -- Column only (the tag was lost by an old edit): the tag comes back.
  v_col := pg_temp.mk('T403 col', 20, jsonb_build_object('recurring_id', c_rec, 'recurring_occurrence_date', '2026-05-01'));
  perform public.update_transaction_v1(c_user, c_fam, v_col, pg_temp.normal_patch(v_col, 20, 'T403 col edited'));
  assert (select description from public.transactions where id = v_col) = format('T403 col edited [recurring:%s:2026-05-01]', c_rec),
    (select description from public.transactions where id = v_col);
  assert pg_temp.cols(v_col) = jsonb_build_object('recurring_id', c_rec, 'recurring_occurrence_date', '2026-05-01');

  -- Tag only (not backfilled): the tag is kept, columns stay NULL (backfill is SQL 21's job).
  v_tag := pg_temp.mk('T403 tag ' || v_tagtxt, 20);
  perform public.update_transaction_v1(c_user, c_fam, v_tag, pg_temp.normal_patch(v_tag, 25, 'T403 tag'));
  assert (select description from public.transactions where id = v_tag) = 'T403 tag ' || v_tagtxt;
  assert pg_temp.cols(v_tag) = '{}'::jsonb, pg_temp.cols(v_tag)::text;

  -- Recurring with a goal tag (no goal-move): the normal branch drops the goal tag as it always
  -- did, so the goal columns are cleared with it; the recurring link stays in column and tag.
  v_goalrec := pg_temp.mk(format('T403 goalrec [goal:%s] %s', c_goal, v_tagtxt), 20,
    jsonb_build_object('goal_id', c_goal, 'recurring_id', c_rec, 'recurring_occurrence_date', '2026-04-01'));
  perform public.update_transaction_v1(c_user, c_fam, v_goalrec, pg_temp.normal_patch(v_goalrec, 20, 'T403 goalrec'));
  assert (select description from public.transactions where id = v_goalrec) = 'T403 goalrec ' || v_tagtxt;
  assert pg_temp.cols(v_goalrec) = jsonb_build_object('recurring_id', c_rec, 'recurring_occurrence_date', '2026-04-01'),
    pg_temp.cols(v_goalrec)::text;

  -- Column and tag agree on every edited row.
  assert not exists (
    select 1 from public.transactions
     where id in (v_both, v_col, v_goalrec)
       and (recurring_id is null or description !~ format('\[recurring:%s:%s\]', recurring_id, recurring_occurrence_date)
            or goal_id is not null));
  -- Balances: +(-10) −(0) −(5) −0.
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = v_a - 10 - 5;
  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = v_g;
  raise notice 'ok   update_transaction_v1 normal: recurring tag kept with its column (both / column only / tag only), goal columns follow the dropped goal tag';
end $$;

-- ============================================================================ goal movement by column
do $$
declare
  c_user constant uuid := '11111111-1111-1111-1111-111111111111';
  c_fam constant uuid := 'f1000000-0000-0000-0000-000000000001';
  c_goal constant uuid := 'e0000000-0000-0000-0000-000000000001';
  c_rec constant uuid := 'c4030000-0000-0000-0000-000000000002';
  v_tx uuid; v_tag uuid; v_tags text := format('[goal:%s] [goal-move:allocate]', c_goal);
  v_g numeric := hf_test.goal('e0000000-0000-0000-0000-000000000001');
  v_a numeric := hf_test.balance('b0000000-0000-0000-0000-00000000000a');
  v_patch jsonb;
begin
  -- Column only (no tags in the description): still a goal movement; recurring link comes back.
  v_tx := pg_temp.mk('T403 gm', 10,
    jsonb_build_object('goal_id', c_goal, 'goal_move_type', 'allocate', 'recurring_id', c_rec, 'recurring_occurrence_date', '2026-04-01'),
    'transfer');
  v_patch := jsonb_build_object('kind', 'goal_move', 'expected', hf_test.expected(v_tx),
    'goal_id', c_goal, 'move_type', 'allocate', 'bank_account_id', 'b0000000-0000-0000-0000-00000000000a',
    'amount', 10, 'date', '2026-04-01', 'description', 'T403 gm', 'goal_tags', v_tags);
  perform public.update_transaction_v1(c_user, c_fam, v_tx, v_patch);
  assert (select description from public.transactions where id = v_tx)
         = format('T403 gm %s [recurring:%s:2026-04-01]', v_tags, c_rec), (select description from public.transactions where id = v_tx);
  assert pg_temp.cols(v_tx) = jsonb_build_object('goal_id', c_goal, 'goal_move_type', 'allocate',
    'recurring_id', c_rec, 'recurring_occurrence_date', '2026-04-01'), pg_temp.cols(v_tx)::text;

  -- The column wins over a tag naming another goal: the patch must carry the column's goal.
  v_tag := pg_temp.mk('T403 gm2 [goal:e0000000-0000-0000-0000-0000000000aa] [goal-move:allocate]', 10,
    jsonb_build_object('goal_id', c_goal, 'goal_move_type', 'allocate'), 'transfer');
  perform hf_test.expect_error('update: goal tags of the stale tag, not of the column',
    format($q$select public.update_transaction_v1(%L, %L, %L, %L::jsonb)$q$, c_user, c_fam, v_tag,
      jsonb_build_object('kind', 'goal_move', 'expected', hf_test.expected(v_tag),
        'goal_id', 'e0000000-0000-0000-0000-0000000000aa', 'move_type', 'allocate',
        'bank_account_id', 'b0000000-0000-0000-0000-00000000000a', 'amount', 10, 'date', '2026-04-01',
        'description', 'T403 gm2', 'goal_tags', '[goal:e0000000-0000-0000-0000-0000000000aa] [goal-move:allocate]')),
    'HF400', 'invalid_payload');
  perform public.update_transaction_v1(c_user, c_fam, v_tag,
    jsonb_build_object('kind', 'goal_move', 'expected', hf_test.expected(v_tag),
      'goal_id', c_goal, 'move_type', 'allocate', 'bank_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'amount', 10, 'date', '2026-04-01', 'description', 'T403 gm2', 'goal_tags', v_tags));
  assert (select description from public.transactions where id = v_tag) = 'T403 gm2 ' || v_tags;

  -- A row the TypeScript side read as a normal one but that is a goal movement by column → 409.
  perform hf_test.expect_error('update: normal patch on a goal movement known only by columns',
    format($q$select public.update_transaction_v1(%L, %L, %L, %L::jsonb)$q$, c_user, c_fam, v_tx,
      pg_temp.normal_patch(v_tx, 10, 'x')),
    'HF409', 'transaction_changed');

  assert hf_test.goal('e0000000-0000-0000-0000-000000000001') = v_g and hf_test.balance('b0000000-0000-0000-0000-00000000000a') = v_a;
  raise notice 'ok   update_transaction_v1 goal movement: kind and goal come from the columns first';
end $$;

-- ============================================================================ transfer by column
-- A transfer whose rows have NO tags in the description, only transfer_id / transfer_side.
do $$
declare
  c_user constant uuid := '11111111-1111-1111-1111-111111111111';
  c_fam constant uuid := 'f1000000-0000-0000-0000-000000000001';
  c_tr constant uuid := '74030000-0000-0000-0000-000000000001';
  v_src uuid; v_dst uuid; v_tag_only uuid;
  v_a numeric; v_b numeric; v_c numeric;
begin
  insert into public.transfers (id, family_id, source_account_id, dest_account_id, amount, date)
  values (c_tr, c_fam, 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b', 12, '2026-04-01');
  v_src := pg_temp.mk('col source', 12, jsonb_build_object('transfer_id', c_tr, 'transfer_side', 'source'), 'transfer');
  v_dst := pg_temp.mk('col dest', 12, jsonb_build_object('transfer_id', c_tr, 'transfer_side', 'dest'), 'transfer');
  update public.transactions set bank_account_id = 'b0000000-0000-0000-0000-00000000000b', account_id = 'b0000000-0000-0000-0000-00000000000b' where id = v_dst;
  v_a := hf_test.balance('b0000000-0000-0000-0000-00000000000a');
  v_b := hf_test.balance('b0000000-0000-0000-0000-00000000000b');
  v_c := hf_test.balance('b0000000-0000-0000-0000-00000000000c');

  -- Edit from the DEST row, move the destination B → C: both rows are found by transfer_id/side.
  perform public.update_transaction_v1(c_user, c_fam, v_dst,
    jsonb_build_object('kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(v_dst),
      'transfer_id', c_tr,
      'expected_source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'expected_dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
      'source_account_id', 'b0000000-0000-0000-0000-00000000000a',
      'dest_account_id', 'b0000000-0000-0000-0000-00000000000c',
      'amount', 12, 'date', '2026-04-01', 'assigned_to', null, 'member_ids', '[]'::jsonb,
      'tagged_description', null,
      'transfer_source_tag', format('[transfer:%s:source]', c_tr),
      'transfer_dest_tag', format('[transfer:%s:dest]', c_tr)));
  assert (select count(*) from public.transactions where transfer_id = c_tr) = 2, 'no row inserted or lost';
  assert (select bank_account_id from public.transactions where id = v_src) = 'b0000000-0000-0000-0000-00000000000a';
  assert (select bank_account_id from public.transactions where id = v_dst) = 'b0000000-0000-0000-0000-00000000000c';
  assert (select description from public.transactions where id = v_src) = format('Transfer to Conta C [transfer:%s:source]', c_tr);
  assert (select description from public.transactions where id = v_dst) = format('Transfer from Conta A [transfer:%s:dest]', c_tr);
  assert pg_temp.cols(v_dst) = jsonb_build_object('transfer_id', c_tr, 'transfer_side', 'dest');
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000a') = v_a;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000b') = v_b - 12;
  assert hf_test.balance('b0000000-0000-0000-0000-00000000000c') = v_c + 12;

  -- A column that names another transfer than the one in the patch is refused.
  insert into public.transfers (id, family_id, source_account_id, dest_account_id, amount, date)
  values ('74030000-0000-0000-0000-000000000002', c_fam, 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000b', 1, '2026-04-01');
  perform hf_test.expect_error('update: transfer_id column of another transfer',
    format($q$select public.update_transaction_v1(%L, %L, %L, %L::jsonb)$q$, c_user, c_fam, v_dst,
      jsonb_build_object('kind', 'transfer', 'type', 'transfer', 'expected', hf_test.expected(v_dst),
        'transfer_id', '74030000-0000-0000-0000-000000000002',
        'expected_source_account_id', 'b0000000-0000-0000-0000-00000000000a',
        'expected_dest_account_id', 'b0000000-0000-0000-0000-00000000000b',
        'source_account_id', 'b0000000-0000-0000-0000-00000000000a',
        'dest_account_id', 'b0000000-0000-0000-0000-00000000000c',
        'amount', 1, 'date', '2026-04-01', 'assigned_to', null, 'member_ids', '[]'::jsonb, 'tagged_description', null,
        'transfer_source_tag', '[transfer:74030000-0000-0000-0000-000000000002:source]',
        'transfer_dest_tag', '[transfer:74030000-0000-0000-0000-000000000002:dest]')),
    'HF400', 'transfer_mismatch');
  raise notice 'ok   update_transaction_v1 transfer: linked rows and side found by transfer_id/transfer_side without tags';
end $$;

-- ============================================================================ loan by column
-- Old [loan:] effect read from loan_id when the tag is gone: dropping the loan gives the amount back.
do $$
declare
  c_user constant uuid := '11111111-1111-1111-1111-111111111111';
  c_fam constant uuid := 'f1000000-0000-0000-0000-000000000001';
  c_loan constant uuid := 'd0000000-0000-0000-0000-000000000001';
  v_tx uuid;
  v_casa numeric := hf_test.remaining('d0000000-0000-0000-0000-000000000001');
begin
  v_tx := pg_temp.mk('T403 loan col', 33, jsonb_build_object('loan_id', c_loan));
  update public.transactions set category_id = 'c0000000-0000-0000-0000-000000000002' where id = v_tx;
  perform public.update_transaction_v1(c_user, c_fam, v_tx, pg_temp.normal_patch(v_tx, 33, 'T403 loan col'));
  assert hf_test.remaining('d0000000-0000-0000-0000-000000000001') = v_casa + 33, 'effect of the loan_id column reverted';
  assert pg_temp.cols(v_tx) = '{}'::jsonb, pg_temp.cols(v_tx)::text;
  raise notice 'ok   update_transaction_v1 normal: old loan effect read from loan_id';
end $$;

\echo 42_rpc_read_columns_test: all assertions passed
