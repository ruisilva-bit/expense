-- SQL 22 (T404) with data: recurrence_next_occurrence_v1 (same cases as src/lib/recurrence.test.ts),
-- recurring_occurrence_id_v1 (same vectors as src/server/recurring/occurrence-id.test.ts),
-- materialize_recurring_v1 (backlog of several occurrences, descriptions/columns/ids identical to the
-- TypeScript path, balance / goal / loan deltas, idempotency, anchor_day, scoping by family,
-- pre-existing occurrences) and the unique index (not created while duplicates exist).
-- Concurrency is in materialize-concurrency.sh. DISPOSABLE local database only.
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

-- A rule on the test account R (F1). Returns its id.
create function pg_temp.rule(p_id uuid, p_desc text, p_amount numeric, p_category uuid, p_frequency text,
                             p_next date, p_anchor smallint default null,
                             p_account uuid default 'b0000000-0000-0000-0000-0000000004a1',
                             p_family uuid default 'f1000000-0000-0000-0000-000000000001',
                             p_created_by uuid default '11111111-1111-1111-1111-111111111111',
                             p_assigned uuid default 'a1000000-0000-0000-0000-000000000001')
returns uuid language sql as $$
  insert into public.recurring_transactions (id, family_id, bank_account_id, assigned_to, amount, category_id,
                                             frequency, next_execution_date, anchor_day, description, created_by)
  values (p_id, p_family, p_account, p_assigned, p_amount, p_category, p_frequency, p_next, p_anchor, p_desc, p_created_by)
  returning id
$$;

create function pg_temp.occurrences(p_rule uuid) returns text[] language sql as $$
  select coalesce(array_agg(recurring_occurrence_date::text order by recurring_occurrence_date), '{}')
    from public.transactions where recurring_id = p_rule
$$;

-- Test accounts (balances start at 0): R in F1, RX in F2.
insert into public.bank_accounts (id, family_id, name, balance) values
  ('b0000000-0000-0000-0000-0000000004a1', 'f1000000-0000-0000-0000-000000000001', 'Conta R', 0),
  ('b0000000-0000-0000-0000-0000000004a2', 'f2000000-0000-0000-0000-000000000002', 'Conta RX', 0);

-- ============================================================================ unique index vs duplicates
-- 40_transaction_metadata_test.sql re-created the SQL 21 columns (the unique index went with them)
-- and left a duplicated occurrence (its case 19 = case 8); 42 left three rows of one occurrence.
-- Re-applying SQL 22 now must NOT create the index, must not fail and must apply the rest (NOTICE, as SQL 15).
do $$
begin
  assert to_regclass('public.transactions_recurring_occurrence_uidx') is null;
  assert (select count(*) from public.transactions
           where recurring_id = 'c0000000-0000-0000-0000-000000000008' and recurring_occurrence_date = '2026-01-05') = 2;
end $$;
\ir ../sql/22_materialize_recurring_v1.sql
do $$
begin
  assert to_regclass('public.transactions_recurring_occurrence_uidx') is null, 'unique index created despite duplicates';
  assert to_regprocedure('public.materialize_recurring_v1(date, uuid)') is not null;
  raise notice 'ok   SQL 22 with duplicates: unique index not created, no error, the rest applied';
end $$;

-- The human resolves the duplicates (CP3; here: keep the oldest row of each occurrence) and runs
-- SQL 22 again: index created.
delete from public.transactions t
 using (select id, row_number() over (partition by recurring_id, recurring_occurrence_date order by created_at, id) as rn
          from public.transactions where recurring_id is not null) d
 where t.id = d.id and d.rn > 1;
\ir ../sql/22_materialize_recurring_v1.sql
-- Re-applying 22 put back its materialize_recurring_v1 body; 23b (T407) must follow it (as in a deploy).
\ir ../sql/23b_rpc_no_legacy.sql

-- ============================================================================ schema
do $$
begin
  assert to_regclass('public.transactions_recurring_occurrence_uidx') is not null, 'unique index missing';
  assert (select indisunique and pg_get_expr(indpred, indrelid) like '%recurring_id IS NOT NULL%'
            from pg_index where indexrelid = 'public.transactions_recurring_occurrence_uidx'::regclass);
  assert exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'recurring_transactions'
                    and column_name = 'anchor_day' and data_type = 'smallint');
  assert (select convalidated from pg_constraint where conname = 'recurring_transactions_anchor_day_check');
  raise notice 'ok   schema: anchor_day (smallint, check 1–31 validated) and the partial unique index';
end $$;

-- ============================================================================ helpers vs TypeScript
do $$
declare
  v_series text[];
  v_d date;
begin
  -- Same cases as src/lib/recurrence.test.ts.
  v_d := '2025-01-31'; v_series := array[v_d::text];
  for i in 1..4 loop v_d := public.recurrence_next_occurrence_v1(v_d, 'every:1:month', 31); v_series := v_series || v_d::text; end loop;
  assert v_series = array['2025-01-31','2025-02-28','2025-03-31','2025-04-30','2025-05-31'], v_series::text;

  assert public.recurrence_next_occurrence_v1('2024-01-31', 'monthly', 31) = '2024-02-29';
  assert public.recurrence_next_occurrence_v1('2024-02-29', 'monthly', 31) = '2024-03-31';
  assert public.recurrence_next_occurrence_v1('2025-01-30', 'monthly', 30) = '2025-02-28';
  assert public.recurrence_next_occurrence_v1('2025-02-28', 'monthly', 30) = '2025-03-30';
  assert public.recurrence_next_occurrence_v1('2025-02-28', 'every:1:month', 28) = '2025-03-28';
  assert public.recurrence_next_occurrence_v1('2025-11-30', 'quarterly', 30) = '2026-02-28';
  assert public.recurrence_next_occurrence_v1('2026-02-28', 'quarterly', 30) = '2026-05-30';
  assert public.recurrence_next_occurrence_v1('2025-12-31', 'every:2:month', 31) = '2026-02-28';
  assert public.recurrence_next_occurrence_v1('2026-02-28', 'every:2:month', 31) = '2026-04-30';
  assert public.recurrence_next_occurrence_v1('2025-12-15', 'monthly', 15) = '2026-01-15';
  assert public.recurrence_next_occurrence_v1('2025-01-31', 'every:13:month', 31) = '2026-02-28';
  assert public.recurrence_next_occurrence_v1('2025-12-25', 'weekly', 25) = '2026-01-01';
  assert public.recurrence_next_occurrence_v1('2024-02-28', 'daily', 28) = '2024-02-29';
  assert public.recurrence_next_occurrence_v1('2025-12-31', 'every:1:day', 31) = '2026-01-01';
  assert public.recurrence_next_occurrence_v1('2025-03-29', 'every:2:week', 29) = '2025-04-12';
  assert public.recurrence_next_occurrence_v1('2025-03-29', 'daily', 29) = '2025-03-30';
  assert public.recurrence_next_occurrence_v1('2024-02-29', 'yearly', 29) = '2025-02-28';
  assert public.recurrence_next_occurrence_v1('2025-02-28', 'yearly', 29) = '2026-02-28';
  assert public.recurrence_next_occurrence_v1('2027-02-28', 'yearly', 29) = '2028-02-29';
  assert public.recurrence_next_occurrence_v1('2025-06-15', 'every:2:year', 15) = '2027-06-15';
  -- NULL anchor → day of the current date.
  assert public.recurrence_next_occurrence_v1('2025-01-31', 'monthly', null) = '2025-02-28';

  -- normalizeFrequency.
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('every:2:weeks')) = '(2,week)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1(' Every 3 Months ')) = '(3,month)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('every:0:day')) = '(1,day)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('daily')) = '(1,day)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('weekly')) = '(1,week)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('quarterly')) = '(3,month)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('yearly')) = '(1,year)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('')) = '(1,month)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1(null)) = '(1,month)';
  assert (select row(interval_count, unit)::text from public.recurrence_parse_frequency_v1('fortnightly')) = '(1,month)';

  -- Same vectors as src/server/recurring/occurrence-id.test.ts.
  assert public.recurring_occurrence_id_v1('c4040000-0000-0000-0000-000000000001', '2026-01-31', 'b0000000-0000-0000-0000-00000000000a')
         = 'c88e10a1-f5b9-5068-889c-12c78b902642';
  assert public.recurring_occurrence_id_v1('c4040000-0000-0000-0000-000000000002', '2024-02-29', 'b0000000-0000-0000-0000-00000000000b')
         = 'ab1e9db0-1c1a-5ca8-b37b-8c9f0a0b7351';
  assert public.recurring_occurrence_id_v1('0f9d3a2e-7b1c-4e5f-9a8b-123456789abc', '2026-12-14', 'b0000000-0000-0000-0000-0000000000ff')
         = 'fbba3cc1-f982-5f82-b10d-d945e859a042';
  raise notice 'ok   recurrence_next_occurrence_v1 / parse_frequency / occurrence_id identical to the TypeScript cases';
end $$;

-- ============================================================================ backlog + idempotency
-- Monthly rule anchored on 31, four occurrences overdue: 31 Jan, 28 Feb, 31 Mar, 30 Apr.
do $$
declare
  c_rule constant uuid := 'c4040000-0000-0000-0000-000000000001';
  c_acc constant uuid := 'b0000000-0000-0000-0000-0000000004a1';
  c_desc constant text := 'Renda [members:a1000000-0000-0000-0000-000000000001]';
  v_n integer;
  v_t public.transactions%rowtype;
  v_r public.recurring_transactions%rowtype;
  v_before jsonb;
begin
  perform pg_temp.rule(c_rule, c_desc, 10, 'c0000000-0000-0000-0000-000000000001', 'every:1:month', '2026-01-31', 31::smallint);
  v_n := public.materialize_recurring_v1('2026-05-15', 'f1000000-0000-0000-0000-000000000001');
  assert v_n = 4, format('created %s', v_n);
  assert pg_temp.occurrences(c_rule) = array['2026-01-31','2026-02-28','2026-03-31','2026-04-30'], pg_temp.occurrences(c_rule)::text;
  assert hf_test.balance(c_acc) = -40, hf_test.balance(c_acc)::text;

  select * into v_r from public.recurring_transactions where id = c_rule;
  assert v_r.next_execution_date = '2026-05-31' and v_r.anchor_day = 31, format('%s %s', v_r.next_execution_date, v_r.anchor_day);

  -- One occurrence in detail: what the TypeScript path would have written.
  select * into v_t from public.transactions where recurring_id = c_rule and recurring_occurrence_date = '2026-02-28';
  assert v_t.id = public.recurring_occurrence_id_v1(c_rule, '2026-02-28', c_acc);
  assert v_t.description = c_desc || ' [recurring:c4040000-0000-0000-0000-000000000001:2026-02-28]', v_t.description;
  assert pg_temp.cols(v_t.id) = '{"recurring_id": "c4040000-0000-0000-0000-000000000001", "recurring_occurrence_date": "2026-02-28"}'::jsonb,
    pg_temp.cols(v_t.id)::text;
  assert v_t.type::text = 'expense' and v_t.amount = 10
     and v_t.category_id = 'c0000000-0000-0000-0000-000000000001' and v_t.date = '2026-02-28'
     and v_t.family_id = 'f1000000-0000-0000-0000-000000000001' and v_t.bank_account_id = c_acc
     and v_t.assigned_to = 'a1000000-0000-0000-0000-000000000001'
     and v_t.created_by = '11111111-1111-1111-1111-111111111111';
  -- T407 (SQL 23b): no legacy columns and no legacy mirror for the account.
  assert v_t.account_id is null and v_t.user_id is null and v_t.category is null, 'legacy columns stay NULL';
  assert not exists (select 1 from public.accounts where id = c_acc), 'no legacy mirror created';

  -- Second call, same day: nothing at all changes.
  v_before := hf_test.snapshot() || jsonb_build_object('rules', (select jsonb_agg(to_jsonb(r) order by r.id) from public.recurring_transactions r));
  v_n := public.materialize_recurring_v1('2026-05-15', 'f1000000-0000-0000-0000-000000000001');
  assert v_n = 0, format('second call created %s', v_n);
  assert hf_test.snapshot() || jsonb_build_object('rules', (select jsonb_agg(to_jsonb(r) order by r.id) from public.recurring_transactions r)) = v_before,
    'second call changed state';

  -- The next day the 31 May occurrence (anchor 31 again after 30 Apr) is created.
  v_n := public.materialize_recurring_v1('2026-05-31', 'f1000000-0000-0000-0000-000000000001');
  assert v_n = 1 and (pg_temp.occurrences(c_rule))[5] = '2026-05-31', pg_temp.occurrences(c_rule)::text;
  assert hf_test.balance(c_acc) = -50;
  assert (select next_execution_date from public.recurring_transactions where id = c_rule) = '2026-06-30';
  raise notice 'ok   materialize: 4 overdue monthly occurrences (31/28/31/30), TS-identical rows, 2nd call creates 0 and changes nothing';
end $$;

-- ============================================================================ goal / loan / income
do $$
declare
  c_acc constant uuid := 'b0000000-0000-0000-0000-0000000004a1';
  c_goal constant uuid := 'e0000000-0000-0000-0000-000000000001';
  c_loan constant uuid := 'd0000000-0000-0000-0000-000000000001';
  v_bal numeric := hf_test.balance('b0000000-0000-0000-0000-0000000004a1');
  v_goal numeric := hf_test.goal('e0000000-0000-0000-0000-000000000001');
  v_loan numeric := hf_test.remaining('d0000000-0000-0000-0000-000000000001');
  v_loan_x numeric := hf_test.remaining('d0000000-0000-0000-0000-0000000000ff');
  v_n integer;
  v_id uuid;
begin
  -- Income, weekly, with a [goal:] tag: balance + and goal + per occurrence.
  perform pg_temp.rule('c4040000-0000-0000-0000-000000000002',
    'Poupança [goal:e0000000-0000-0000-0000-000000000001] [goal-move:allocate]', 25,
    'c0000000-0000-0000-0000-000000000003', 'weekly', '2026-04-20');
  -- Expense on a loan category with a [loan:] tag: balance −, remaining −.
  perform pg_temp.rule('c4040000-0000-0000-0000-000000000003',
    'Prestação [loan:d0000000-0000-0000-0000-000000000001]', 100,
    'c0000000-0000-0000-0000-000000000002', 'every:1:month', '2026-03-15');
  -- Loan of ANOTHER family in the tag: column written (as the TS), but no loan delta.
  perform pg_temp.rule('c4040000-0000-0000-0000-000000000004',
    'Estranho [loan:d0000000-0000-0000-0000-0000000000ff]', 7,
    'c0000000-0000-0000-0000-000000000002', 'monthly', '2026-05-01');
  -- No category: expense labelled 'Recurring'; trailing [recurring:] tag of the rule is replaced.
  perform pg_temp.rule('c4040000-0000-0000-0000-000000000005',
    '  Ginásio [recurring:c4040000-0000-0000-0000-000000000005:2020-01-01] ', 3, null, 'every 2 weeks', '2026-05-01');

  v_n := public.materialize_recurring_v1('2026-05-15', 'f1000000-0000-0000-0000-000000000001');
  assert v_n = 4 + 3 + 1 + 2, format('created %s', v_n);

  assert pg_temp.occurrences('c4040000-0000-0000-0000-000000000002') = array['2026-04-20','2026-04-27','2026-05-04','2026-05-11'],
    pg_temp.occurrences('c4040000-0000-0000-0000-000000000002')::text;
  assert pg_temp.occurrences('c4040000-0000-0000-0000-000000000003') = array['2026-03-15','2026-04-15','2026-05-15'];
  assert pg_temp.occurrences('c4040000-0000-0000-0000-000000000005') = array['2026-05-01','2026-05-15'];

  assert hf_test.balance(c_acc) = v_bal + 100 - 300 - 7 - 6, hf_test.balance(c_acc)::text;
  assert hf_test.goal(c_goal) = v_goal + 100, hf_test.goal(c_goal)::text;
  assert hf_test.remaining(c_loan) = v_loan - 300, hf_test.remaining(c_loan)::text;
  assert hf_test.remaining('d0000000-0000-0000-0000-0000000000ff') = v_loan_x;

  v_id := public.recurring_occurrence_id_v1('c4040000-0000-0000-0000-000000000002', '2026-04-27', c_acc);
  assert (select type::text from public.transactions where id = v_id) = 'income';
  assert (select category_id from public.transactions where id = v_id) = 'c0000000-0000-0000-0000-000000000003'
     and (select category from public.transactions where id = v_id) is null;
  assert pg_temp.cols(v_id) = jsonb_build_object('goal_id', c_goal, 'goal_move_type', 'allocate',
    'recurring_id', 'c4040000-0000-0000-0000-000000000002', 'recurring_occurrence_date', '2026-04-27'), pg_temp.cols(v_id)::text;

  v_id := public.recurring_occurrence_id_v1('c4040000-0000-0000-0000-000000000003', '2026-04-15', c_acc);
  assert (select description from public.transactions where id = v_id)
         = 'Prestação [loan:d0000000-0000-0000-0000-000000000001] [recurring:c4040000-0000-0000-0000-000000000003:2026-04-15]';
  assert pg_temp.cols(v_id) = jsonb_build_object('loan_id', c_loan,
    'recurring_id', 'c4040000-0000-0000-0000-000000000003', 'recurring_occurrence_date', '2026-04-15');

  v_id := public.recurring_occurrence_id_v1('c4040000-0000-0000-0000-000000000004', '2026-05-01', c_acc);
  assert (select loan_id from public.transactions where id = v_id) = 'd0000000-0000-0000-0000-0000000000ff';

  v_id := public.recurring_occurrence_id_v1('c4040000-0000-0000-0000-000000000005', '2026-05-15', c_acc);
  assert (select description from public.transactions where id = v_id)
         = 'Ginásio [recurring:c4040000-0000-0000-0000-000000000005:2026-05-15]',
    (select description from public.transactions where id = v_id);
  assert (select category from public.transactions where id = v_id) is null  -- T407: was the 'Recurring' label
     and (select type::text from public.transactions where id = v_id) = 'expense'
     and (select category_id from public.transactions where id = v_id) is null;
  raise notice 'ok   materialize: income + goal delta, loan delta (own family only), no category, rule tag replaced';
end $$;

-- ============================================================================ pre-existing occurrences
do $$
declare
  c_rule constant uuid := 'c4040000-0000-0000-0000-000000000006';
  c_acc constant uuid := 'b0000000-0000-0000-0000-0000000004a1';
  v_bal numeric;
  v_n integer;
begin
  perform pg_temp.rule(c_rule, 'Luz', 5, 'c0000000-0000-0000-0000-000000000001', 'daily', '2026-05-10');
  -- The old rows below carry the legacy account_id; the old code always wrote the mirror with them.
  insert into public.accounts (id, name, type) values (c_acc, 'Conta R', 'personal') on conflict do nothing;
  -- 10 May: a row written before SQL 21 (tag only, no columns) on the same account/day.
  insert into public.transactions (family_id, bank_account_id, account_id, created_by, user_id, amount, type, category, description, date)
  values ('f1000000-0000-0000-0000-000000000001', c_acc, c_acc, '11111111-1111-1111-1111-111111111111',
          '11111111-1111-1111-1111-111111111111', 5, 'expense', 'Food',
          'Luz [recurring:c4040000-0000-0000-0000-000000000006:2026-05-10]', '2026-05-10');
  -- 11 May: an occurrence with the columns on ANOTHER account (the rule's account was changed).
  insert into public.transactions (family_id, bank_account_id, account_id, created_by, user_id, amount, type, category, description, date,
                                   recurring_id, recurring_occurrence_date)
  values ('f1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-00000000000a',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 5, 'expense', 'Food',
          'Luz [recurring:c4040000-0000-0000-0000-000000000006:2026-05-11]', '2026-05-11', c_rule, '2026-05-11');
  -- 12 May: written by the TypeScript path (same deterministic id + columns).
  insert into public.transactions (id, family_id, bank_account_id, account_id, created_by, user_id, amount, type, category, description, date,
                                   recurring_id, recurring_occurrence_date)
  values (public.recurring_occurrence_id_v1(c_rule, '2026-05-12', c_acc), 'f1000000-0000-0000-0000-000000000001', c_acc, c_acc,
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 5, 'expense', 'Food',
          'Luz [recurring:c4040000-0000-0000-0000-000000000006:2026-05-12]', '2026-05-12', c_rule, '2026-05-12');

  v_bal := hf_test.balance(c_acc);
  v_n := public.materialize_recurring_v1('2026-05-13', 'f1000000-0000-0000-0000-000000000001');
  assert v_n = 1, format('created %s', v_n);
  assert (select count(*) from public.transactions where description like 'Luz [recurring:%') = 4;
  assert (select count(*) from public.transactions where recurring_id = c_rule and recurring_occurrence_date = '2026-05-13') = 1;
  assert hf_test.balance(c_acc) = v_bal - 5, 'only the new occurrence moves the balance';
  assert (select next_execution_date from public.recurring_transactions where id = c_rule) = '2026-05-14';
  raise notice 'ok   materialize: occurrences already present (tag only / other account / TS row) are not duplicated';
end $$;

-- ============================================================================ anchor_day, yearly, scoping, owner
do $$
declare
  c_fam1 constant uuid := 'f1000000-0000-0000-0000-000000000001';
  c_fam2 constant uuid := 'f2000000-0000-0000-0000-000000000002';
  v_n integer;
begin
  -- Yearly 29 Feb → 28 Feb in common years, anchor kept.
  perform pg_temp.rule('c4040000-0000-0000-0000-000000000007', 'Seguro', 1, null, 'yearly', '2024-02-29', 29::smallint);
  -- Old rule without anchor_day (NULL): the day of next_execution_date is used and stored.
  perform pg_temp.rule('c4040000-0000-0000-0000-000000000008', 'Antiga', 1, null, 'monthly', '2026-01-30');
  -- created_by NULL: the family's owner (alice) is used.
  perform pg_temp.rule('c4040000-0000-0000-0000-000000000009', 'Sem autor', 1, null, 'monthly', '2026-03-01', null,
    'b0000000-0000-0000-0000-0000000004a1', c_fam1, null);
  -- Not due yet.
  perform pg_temp.rule('c4040000-0000-0000-0000-00000000000a', 'Futura', 1, null, 'monthly', '2026-04-01');
  -- F2 rule: untouched while materializing F1 only.
  perform pg_temp.rule('c4040000-0000-0000-0000-0000000000f2', 'Família 2', 4, 'c0000000-0000-0000-0000-0000000000ff', 'monthly',
    '2026-03-01', null, 'b0000000-0000-0000-0000-0000000004a2', c_fam2, '33333333-3333-3333-3333-333333333333',
    'a3000000-0000-0000-0000-000000000003');

  v_n := public.materialize_recurring_v1('2026-03-31', c_fam1);
  assert v_n = 3 + 3 + 1, format('created %s', v_n);
  assert pg_temp.occurrences('c4040000-0000-0000-0000-000000000007') = array['2024-02-29','2025-02-28','2026-02-28'];
  assert (select row(next_execution_date, anchor_day)::text from public.recurring_transactions
           where id = 'c4040000-0000-0000-0000-000000000007') = '(2027-02-28,29)';
  assert pg_temp.occurrences('c4040000-0000-0000-0000-000000000008') = array['2026-01-30','2026-02-28','2026-03-30'];
  assert (select row(next_execution_date, anchor_day)::text from public.recurring_transactions
           where id = 'c4040000-0000-0000-0000-000000000008') = '(2026-04-30,30)';
  assert (select created_by from public.transactions where recurring_id = 'c4040000-0000-0000-0000-000000000009')
         = '11111111-1111-1111-1111-111111111111';
  assert pg_temp.occurrences('c4040000-0000-0000-0000-00000000000a') = '{}';
  assert pg_temp.occurrences('c4040000-0000-0000-0000-0000000000f2') = '{}';
  assert hf_test.balance('b0000000-0000-0000-0000-0000000004a2') = 0;

  -- Without p_family_id every family is processed.
  v_n := public.materialize_recurring_v1('2026-03-31');
  assert v_n = 1 and pg_temp.occurrences('c4040000-0000-0000-0000-0000000000f2') = array['2026-03-01'];
  assert hf_test.balance('b0000000-0000-0000-0000-0000000004a2') = -4;
  assert (select category_id from public.transactions where recurring_id = 'c4040000-0000-0000-0000-0000000000f2')
         = 'c0000000-0000-0000-0000-0000000000ff';
  raise notice 'ok   materialize: yearly 29 Feb, NULL anchor_day stored, created_by NULL → owner, not due, p_family_id scope';
end $$;

-- ============================================================================ default "today" (Europe/Lisbon)
do $$
declare
  v_today date := (now() at time zone 'Europe/Lisbon')::date;
  v_n integer;
begin
  -- Bring every F1 rule up to date first, then one rule due exactly today (Lisbon).
  perform public.materialize_recurring_v1(v_today, 'f1000000-0000-0000-0000-000000000001');
  perform pg_temp.rule('c4040000-0000-0000-0000-00000000000b', 'Hoje', 1, null, 'monthly', v_today);
  perform pg_temp.rule('c4040000-0000-0000-0000-00000000000c', 'Amanhã', 1, null, 'monthly', v_today + 1);
  v_n := public.materialize_recurring_v1(p_family_id => 'f1000000-0000-0000-0000-000000000001');
  assert v_n = 1, format('created %s', v_n);
  assert pg_temp.occurrences('c4040000-0000-0000-0000-00000000000b') = array[v_today::text];
  assert pg_temp.occurrences('c4040000-0000-0000-0000-00000000000c') = '{}';
  raise notice 'ok   materialize: p_today NULL = today in Europe/Lisbon (%)', v_today;
end $$;

-- ============================================================================ unique index
select hf_test.expect_error('unique index: second row for the same occurrence',
  $q$insert into public.transactions (family_id, bank_account_id, account_id, created_by, user_id, amount, type, category, description, date,
                                      recurring_id, recurring_occurrence_date)
     values ('f1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-00000000000b',
             '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 1, 'expense', 'Food', 'dup', '2026-02-28',
             'c4040000-0000-0000-0000-000000000001', '2026-02-28')$q$,
  '23505', 'duplicate key value violates unique constraint "transactions_recurring_occurrence_uidx"');

\echo 43_materialize_recurring_test: all assertions passed
