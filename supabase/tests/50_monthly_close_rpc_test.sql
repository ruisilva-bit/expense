-- SQL 28 (T703): confirm_monthly_close_v1 / void_monthly_close_v1.
-- DISPOSABLE local database only. Needs hf_test (10_finance_rpc_test.sql) and 27/28 applied.
-- Own fixture: family F5 with 2 human members (Rui, Jéssica), Conjunta (shared, owner null) plus a
-- personal account each, 2 income categories and 4 goals on the Conjunta (Férias with a deadline,
-- Manutenção Carros, Fundo de Emergência, Seguro with a deadline and no allocation line).
-- Leaves the database with its own rows removed.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ============================================================================ fixture
insert into auth.users (id, email, raw_app_meta_data) values
  ('57575757-5757-5757-5757-575757575757', 'rui@example.test', '{}'),
  ('58585858-5858-5858-5858-585858585858', 'jessica@example.test', '{}');

insert into public.families (id, name) values ('f5000000-0000-0000-0000-000000000005', 'F5 T703');

insert into public.family_members (id, family_id, user_id, name, role, kind) values
  ('a5700000-0000-0000-0000-000000000001', 'f5000000-0000-0000-0000-000000000005', '57575757-5757-5757-5757-575757575757', 'Rui', 'owner', 'human'),
  ('a5700000-0000-0000-0000-000000000002', 'f5000000-0000-0000-0000-000000000005', '58585858-5858-5858-5858-585858585858', 'Jéssica', 'member', 'human');

insert into public.bank_accounts (id, family_id, name, balance, owner_member_id) values
  ('b5000000-0000-0000-0000-0000000000c0', 'f5000000-0000-0000-0000-000000000005', 'Conjunta', 100, null),
  ('b5000000-0000-0000-0000-000000000001', 'f5000000-0000-0000-0000-000000000005', 'Rui', 10, 'a5700000-0000-0000-0000-000000000001'),
  ('b5000000-0000-0000-0000-000000000002', 'f5000000-0000-0000-0000-000000000005', 'Jéssica', 20, 'a5700000-0000-0000-0000-000000000002');

insert into public.categories (id, family_id, name, type, affects_loan) values
  ('c5000000-0000-0000-0000-000000000001', 'f5000000-0000-0000-0000-000000000005', 'Salário', 'income', false),
  ('c5000000-0000-0000-0000-000000000002', 'f5000000-0000-0000-0000-000000000005', 'Subsídio', 'income', false);

insert into public.goals (id, user_id, account_id, bank_account_id, name, target_amount, current_amount, deadline) values
  ('e5000000-0000-0000-0000-000000000001', '57575757-5757-5757-5757-575757575757', 'b5000000-0000-0000-0000-0000000000c0',
   'b5000000-0000-0000-0000-0000000000c0', 'Férias', 2000, 10, '2026-12-01'),
  ('e5000000-0000-0000-0000-000000000002', '57575757-5757-5757-5757-575757575757', 'b5000000-0000-0000-0000-0000000000c0',
   'b5000000-0000-0000-0000-0000000000c0', 'Manutenção Carros', 1000, 0, null),
  ('e5000000-0000-0000-0000-000000000003', '57575757-5757-5757-5757-575757575757', 'b5000000-0000-0000-0000-0000000000c0',
   'b5000000-0000-0000-0000-0000000000c0', 'Fundo de Emergência', 10000, 5, null),
  ('e5000000-0000-0000-0000-000000000004', '57575757-5757-5757-5757-575757575757', 'b5000000-0000-0000-0000-0000000000c0',
   'b5000000-0000-0000-0000-0000000000c0', 'Seguro', 300, 0, '2026-12-31');

drop schema if exists hf_mc cascade;
create schema hf_mc;

-- The December plan (Task 2 CloseLine[] in snake_case, euros). Rui 1500+100, Jéssica 1200+50;
-- fixed: Rui 150, Jéssica 150, Conjunta 650; allocations 120 + 55 + 0 (events) + 1725 (remainder).
create function hf_mc.lines(p_remainder numeric default 1725) returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('key', 'income:a5700000-0000-0000-0000-000000000001:c5000000-0000-0000-0000-000000000001', 'kind', 'income',
      'label', 'Salário Rui', 'member_id', 'a5700000-0000-0000-0000-000000000001', 'category_id', 'c5000000-0000-0000-0000-000000000001',
      'from_account_id', null, 'to_account_id', null, 'goal_id', null, 'rule_amount', 1500, 'final_amount', 1500),
    jsonb_build_object('key', 'income:a5700000-0000-0000-0000-000000000001:c5000000-0000-0000-0000-000000000002', 'kind', 'income',
      'label', 'Subsídio Rui', 'member_id', 'a5700000-0000-0000-0000-000000000001', 'category_id', 'c5000000-0000-0000-0000-000000000002',
      'rule_amount', 100, 'final_amount', 100),
    jsonb_build_object('key', 'income:a5700000-0000-0000-0000-000000000002:c5000000-0000-0000-0000-000000000001', 'kind', 'income',
      'label', 'Salário Jéssica', 'member_id', 'a5700000-0000-0000-0000-000000000002', 'category_id', 'c5000000-0000-0000-0000-000000000001',
      'rule_amount', 1200, 'final_amount', 1200),
    jsonb_build_object('key', 'income:a5700000-0000-0000-0000-000000000002:c5000000-0000-0000-0000-000000000002', 'kind', 'income',
      'label', 'Subsídio Jéssica', 'member_id', 'a5700000-0000-0000-0000-000000000002', 'category_id', 'c5000000-0000-0000-0000-000000000002',
      'rule_amount', 50, 'final_amount', 50),
    jsonb_build_object('key', 'transfer:b5000000-0000-0000-0000-000000000001', 'kind', 'transfer', 'label', 'Transferência Rui',
      'member_id', 'a5700000-0000-0000-0000-000000000001', 'from_account_id', 'b5000000-0000-0000-0000-000000000001',
      'to_account_id', 'b5000000-0000-0000-0000-0000000000c0', 'rule_amount', 1450, 'final_amount', 1450),
    jsonb_build_object('key', 'transfer:b5000000-0000-0000-0000-000000000002', 'kind', 'transfer', 'label', 'Transferência Jéssica',
      'member_id', 'a5700000-0000-0000-0000-000000000002', 'from_account_id', 'b5000000-0000-0000-0000-000000000002',
      'to_account_id', 'b5000000-0000-0000-0000-0000000000c0', 'rule_amount', 1100, 'final_amount', 1100),
    jsonb_build_object('key', 'goal:e5000000-0000-0000-0000-000000000001', 'kind', 'allocation', 'label', 'Férias',
      'goal_id', 'e5000000-0000-0000-0000-000000000001', 'from_account_id', 'b5000000-0000-0000-0000-0000000000c0',
      'rule_amount', 120, 'final_amount', 120),
    jsonb_build_object('key', 'goal:e5000000-0000-0000-0000-000000000002', 'kind', 'allocation', 'label', 'Manutenção Carros',
      'goal_id', 'e5000000-0000-0000-0000-000000000002', 'from_account_id', 'b5000000-0000-0000-0000-0000000000c0',
      'rule_amount', 55, 'final_amount', 55),
    jsonb_build_object('key', 'events', 'kind', 'allocation', 'label', 'Presentes/Eventos do mês',
      'goal_id', 'e5000000-0000-0000-0000-000000000002', 'from_account_id', 'b5000000-0000-0000-0000-0000000000c0',
      'rule_amount', 0, 'final_amount', 0),
    jsonb_build_object('key', 'remainder', 'kind', 'allocation', 'label', 'Fundo de Emergência',
      'goal_id', 'e5000000-0000-0000-0000-000000000003', 'from_account_id', 'b5000000-0000-0000-0000-0000000000c0',
      'rule_amount', p_remainder, 'final_amount', p_remainder)
  )
$$;

create function hf_mc.deadlines() returns jsonb language sql as $$
  select '[{"goal_id": "e5000000-0000-0000-0000-000000000001", "deadline": "2027-12-01"},
           {"goal_id": "e5000000-0000-0000-0000-000000000004", "deadline": "2027-12-31"}]'::jsonb
$$;

create function hf_mc.confirm(p_month date, p_lines jsonb default hf_mc.lines(), p_deadlines jsonb default hf_mc.deadlines())
returns jsonb language sql as $$
  select public.confirm_monthly_close_v1('57575757-5757-5757-5757-575757575757', 'f5000000-0000-0000-0000-000000000005',
                                         p_month, p_lines, p_deadlines)
$$;

create function hf_mc.void(p_close uuid, p_user uuid default '58585858-5858-5858-5858-585858585858') returns jsonb language sql as $$
  select public.void_monthly_close_v1(p_user, 'f5000000-0000-0000-0000-000000000005', p_close)
$$;

-- Balances, goals and deadlines of F5 (what a void must give back exactly).
create function hf_mc.state() returns jsonb language sql as $$
  select jsonb_build_object(
    'balances', (select jsonb_object_agg(id, balance) from public.bank_accounts where family_id = 'f5000000-0000-0000-0000-000000000005'),
    'goals', (select jsonb_object_agg(id, jsonb_build_array(current_amount, deadline)) from public.goals
               where bank_account_id = 'b5000000-0000-0000-0000-0000000000c0'))
$$;

create function hf_mc.bal(p_id uuid) returns numeric language sql as $$
  select balance from public.bank_accounts where id = p_id
$$;

-- ============================================================================ 1–2. a valid confirm
do $$
declare
  r jsonb;
  v_close uuid;
  v_today date := (now() at time zone 'Europe/Lisbon')::date;
begin
  r := hf_mc.confirm('2026-12-01');
  v_close := (r ->> 'close_id')::uuid;
  assert v_close is not null, 'close_id missing';
  assert jsonb_array_length(r -> 'transaction_ids') = 9, format('transaction_ids: %s', r -> 'transaction_ids');

  -- 4 incomes with reference_month, on the member's personal account, assigned to the member.
  assert (select count(*) from public.transactions t
           where t.family_id = 'f5000000-0000-0000-0000-000000000005' and t.type::text = 'income'
             and t.reference_month = '2026-12-01' and t.date = v_today and t.created_by = '57575757-5757-5757-5757-575757575757'
             and t.bank_account_id = case t.assigned_to when 'a5700000-0000-0000-0000-000000000001' then 'b5000000-0000-0000-0000-000000000001'::uuid
                                                         when 'a5700000-0000-0000-0000-000000000002' then 'b5000000-0000-0000-0000-000000000002'::uuid end) = 4,
    'expected 4 incomes with reference_month on the personal accounts';
  -- 2 transfers (4 rows + 2 transfers rows), 3 allocations (the 0 events line creates nothing).
  assert (select count(*) from public.transfers where family_id = 'f5000000-0000-0000-0000-000000000005') = 2, 'transfers';
  assert (select count(*) from public.transactions where family_id = 'f5000000-0000-0000-0000-000000000005'
           and transfer_id is not null) = 4, 'transfer rows';
  assert (select count(*) from public.transactions where family_id = 'f5000000-0000-0000-0000-000000000005'
           and goal_move_type = 'allocate' and date = v_today) = 3, 'allocations';

  -- Balances: Conjunta +650, Rui +150, Jéssica +150.
  assert hf_mc.bal('b5000000-0000-0000-0000-0000000000c0') = 750, format('Conjunta %s', hf_mc.bal('b5000000-0000-0000-0000-0000000000c0'));
  assert hf_mc.bal('b5000000-0000-0000-0000-000000000001') = 160, format('Rui %s', hf_mc.bal('b5000000-0000-0000-0000-000000000001'));
  assert hf_mc.bal('b5000000-0000-0000-0000-000000000002') = 170, format('Jéssica %s', hf_mc.bal('b5000000-0000-0000-0000-000000000002'));
  -- Goals receive what the lines say; deadlines applied.
  assert hf_test.goal('e5000000-0000-0000-0000-000000000001') = 130, 'Férias';
  assert hf_test.goal('e5000000-0000-0000-0000-000000000002') = 55, 'Carros';
  assert hf_test.goal('e5000000-0000-0000-0000-000000000003') = 1730, 'Fundo de Emergência';
  assert (select deadline from public.goals where id = 'e5000000-0000-0000-0000-000000000001') = '2027-12-01', 'Férias deadline';
  assert (select deadline from public.goals where id = 'e5000000-0000-0000-0000-000000000004') = '2027-12-31', 'Seguro deadline';

  -- Recorded close + lines: 10 plan lines + 1 dedicated deadline line (Seguro has no allocation line).
  assert (select status from public.monthly_closes where id = v_close) = 'confirmed', 'status';
  assert (select count(*) from public.monthly_close_lines where close_id = v_close) = 11, 'line count';
  assert (select count(*) from public.monthly_close_lines where close_id = v_close and transaction_id is not null
           and transaction_fingerprint is not null) = 9, 'lines with a transaction';
  assert (select transaction_id is null and transaction_fingerprint is null from public.monthly_close_lines
           where close_id = v_close and key = 'events'), 'zero line creates nothing';
  assert (select previous_deadline from public.monthly_close_lines
           where close_id = v_close and key = 'goal:e5000000-0000-0000-0000-000000000001') = '2026-12-01', 'Férias previous_deadline';
  assert (select previous_deadline from public.monthly_close_lines
           where close_id = v_close and goal_id = 'e5000000-0000-0000-0000-000000000004') = '2026-12-31', 'Seguro previous_deadline';
  assert not exists (select 1 from public.monthly_close_lines l join public.transactions t on t.id = l.transaction_id
                      where l.close_id = v_close
                        and l.transaction_fingerprint <> md5(t.amount::text || t.bank_account_id::text || t.date::text || t.type::text)),
    'fingerprints';
  raise notice 'ok   28: confirm creates 4 incomes (reference_month), 2 transfers, 3 allocations; Conjunta +650, Rui +150, Jéssica +150';
end $$;

-- ============================================================================ 3–5. refusals
do $$
declare v_state text; v_msg text; v_before jsonb := hf_mc.state();
begin
  begin
    perform hf_mc.confirm('2026-12-01');
  exception when others then get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = 'HF409' and v_msg = 'close_already_exists', format('second confirm: %s %s', v_state, v_msg);
  assert hf_mc.state() = v_before, 'state changed';
  raise notice 'ok   28: second confirm for the same month -> HF409 close_already_exists';
end $$;

select hf_test.expect_error('28: allocations above the transfers -> lines_do_not_balance',
  $q$select hf_mc.confirm('2026-11-01', hf_mc.lines(2375.01))$q$, 'HF400', 'lines_do_not_balance');

select hf_test.expect_error('28: transfer above the member incomes -> lines_do_not_balance',
  $q$select hf_mc.confirm('2026-11-01', jsonb_set(hf_mc.lines(), '{4,final_amount}', '1600.01'))$q$, 'HF400', 'lines_do_not_balance');

select hf_test.expect_error('28: negative line -> lines_do_not_balance',
  $q$select hf_mc.confirm('2026-11-01', jsonb_set(hf_mc.lines(), '{8,final_amount}', '-1'))$q$, 'HF400', 'lines_do_not_balance');

select hf_test.expect_error('28: month not on day 1 -> invalid_month',
  $q$select hf_mc.confirm('2026-11-02')$q$, 'HF400', 'invalid_month');

select hf_test.expect_error('28: unknown kind -> invalid_lines',
  $q$select hf_mc.confirm('2026-11-01', jsonb_set(hf_mc.lines(), '{0,kind}', '"bogus"'))$q$, 'HF400', 'invalid_lines');

select hf_test.expect_error('28: duplicate key -> invalid_lines',
  $q$select hf_mc.confirm('2026-11-01', jsonb_set(hf_mc.lines(), '{1,key}', (hf_mc.lines() -> 0 -> 'key')))$q$, 'HF400', 'invalid_lines');

select hf_test.expect_error('28: goal of another family -> goal_not_found',
  $q$select hf_mc.confirm('2026-11-01', jsonb_set(hf_mc.lines(), '{7,goal_id}', '"e0000000-0000-0000-0000-0000000000ff"'))$q$,
  'HF404', 'goal_not_found');

select hf_test.expect_error('28: deadline for a goal of another family -> goal_not_found',
  $q$select hf_mc.confirm('2026-11-01', hf_mc.lines(), '[{"goal_id": "e0000000-0000-0000-0000-0000000000ff", "deadline": "2027-01-01"}]')$q$,
  'HF404', 'goal_not_found');

select hf_test.expect_error('28: not a family member -> not_family_member',
  $q$select public.confirm_monthly_close_v1('33333333-3333-3333-3333-333333333333', 'f5000000-0000-0000-0000-000000000005',
       '2026-11-01', hf_mc.lines(), '[]')$q$, 'HF403', 'not_family_member');

update public.bank_accounts set archived_at = now() where id = 'b5000000-0000-0000-0000-000000000002';
select hf_test.expect_error('28: archived personal account -> account_not_found',
  $q$select hf_mc.confirm('2026-11-01')$q$, 'HF404', 'account_not_found');
update public.bank_accounts set archived_at = null where id = 'b5000000-0000-0000-0000-000000000002';

select hf_test.expect_error('28: account of another family -> account_not_found',
  $q$select hf_mc.confirm('2026-11-01', jsonb_set(hf_mc.lines(), '{5,to_account_id}', '"b0000000-0000-0000-0000-0000000000ff"'))$q$,
  'HF404', 'account_not_found');

-- ============================================================================ 6–7. void, then confirm again
do $$
declare
  v_close uuid := (select id from public.monthly_closes where family_id = 'f5000000-0000-0000-0000-000000000005' and status = 'confirmed');
  v_before jsonb;
  r jsonb;
  v_state text; v_msg text;
begin
  -- The state before the December close: balances 100/10/20, goals 10/0/5/0, deadlines 2026-12-01 / 2026-12-31.
  v_before := jsonb_build_object(
    'balances', jsonb_build_object('b5000000-0000-0000-0000-0000000000c0', 100, 'b5000000-0000-0000-0000-000000000001', 10,
                                   'b5000000-0000-0000-0000-000000000002', 20),
    'goals', jsonb_build_object('e5000000-0000-0000-0000-000000000001', jsonb_build_array(10, '2026-12-01'),
                                'e5000000-0000-0000-0000-000000000002', jsonb_build_array(0, null),
                                'e5000000-0000-0000-0000-000000000003', jsonb_build_array(5, null),
                                'e5000000-0000-0000-0000-000000000004', jsonb_build_array(0, '2026-12-31')));
  r := hf_mc.void(v_close);
  assert r = jsonb_build_object('close_id', v_close, 'status', 'voided'), format('void result %s', r);
  assert hf_mc.state() = v_before, format('void did not restore: %s', hf_mc.state());
  assert (select status = 'voided' and voided_by = '58585858-5858-5858-5858-585858585858' and voided_at is not null
            from public.monthly_closes where id = v_close), 'status voided';
  assert not exists (select 1 from public.transactions where family_id = 'f5000000-0000-0000-0000-000000000005'
                      and (type::text = 'income' or transfer_id is not null)), 'incomes / transfers left behind';
  assert not exists (select 1 from public.transfers where family_id = 'f5000000-0000-0000-0000-000000000005'), 'transfers row left';

  begin
    perform hf_mc.void(v_close);
  exception when others then get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = 'HF409' and v_msg = 'close_already_voided', format('void twice: %s %s', v_state, v_msg);
  raise notice 'ok   28: void restores balances, goals and deadlines exactly; status voided; a second void -> close_already_voided';

  r := hf_mc.confirm('2026-12-01');
  assert (select count(*) from public.monthly_closes where family_id = 'f5000000-0000-0000-0000-000000000005' and month = '2026-12-01') = 2;
  assert hf_mc.bal('b5000000-0000-0000-0000-0000000000c0') = 750 and hf_mc.bal('b5000000-0000-0000-0000-000000000001') = 160
     and hf_mc.bal('b5000000-0000-0000-0000-000000000002') = 170, 'balances after re-confirm';
  raise notice 'ok   28: after a void the month can be confirmed again';
end $$;

select hf_test.expect_error('28: void of an unknown close -> close_not_found',
  $q$select hf_mc.void('00000000-0000-0000-0000-000000000000')$q$, 'HF404', 'close_not_found');

select hf_test.expect_error('28: void by a non-member -> not_family_member',
  $q$select hf_mc.void((select id from public.monthly_closes where family_id = 'f5000000-0000-0000-0000-000000000005' and status = 'confirmed'),
                       '33333333-3333-3333-3333-333333333333')$q$, 'HF403', 'not_family_member');

-- ============================================================================ 8. void after a change
do $$
declare v_tx uuid;
begin
  select l.transaction_id into v_tx from public.monthly_close_lines l join public.monthly_closes c on c.id = l.close_id
   where c.family_id = 'f5000000-0000-0000-0000-000000000005' and c.status = 'confirmed' and l.kind = 'income' order by l.position limit 1;
  -- An edited amount (the balance is left alone: the void must refuse before touching anything).
  update public.transactions set amount = 1499 where id = v_tx;
end $$;

select hf_test.expect_error('28: void after an edited amount -> close_movements_changed',
  $q$select hf_mc.void((select id from public.monthly_closes where family_id = 'f5000000-0000-0000-0000-000000000005' and status = 'confirmed'))$q$,
  'HF409', 'close_movements_changed');

do $$
declare v_tx uuid; v_transfer uuid;
begin
  -- Put the amount back (the fingerprint matches again), then delete a transfer instead.
  update public.transactions t set amount = 1500 from public.monthly_close_lines l join public.monthly_closes c on c.id = l.close_id
   where c.family_id = 'f5000000-0000-0000-0000-000000000005' and c.status = 'confirmed' and l.transaction_id = t.id and l.kind = 'income'
     and t.amount = 1499;
  select l.transaction_id, t.transfer_id into v_tx, v_transfer
    from public.monthly_close_lines l join public.monthly_closes c on c.id = l.close_id join public.transactions t on t.id = l.transaction_id
   where c.family_id = 'f5000000-0000-0000-0000-000000000005' and c.status = 'confirmed' and l.kind = 'transfer' order by l.position limit 1;
  perform public.delete_transaction_v1('57575757-5757-5757-5757-575757575757', 'f5000000-0000-0000-0000-000000000005', v_tx, v_transfer);
end $$;

select hf_test.expect_error('28: void after a deleted transfer -> close_movements_changed',
  $q$select hf_mc.void((select id from public.monthly_closes where family_id = 'f5000000-0000-0000-0000-000000000005' and status = 'confirmed'))$q$,
  'HF409', 'close_movements_changed');

do $$
begin
  assert (select status from public.monthly_closes where family_id = 'f5000000-0000-0000-0000-000000000005'
           and month = '2026-12-01' order by created_at desc limit 1) = 'confirmed', 'close must stay confirmed';
  raise notice 'ok   28: a refused void leaves the close confirmed';
end $$;

-- ============================================================================ 9. privileges
do $$
declare v_fn text;
begin
  foreach v_fn in array array['public.confirm_monthly_close_v1(uuid, uuid, date, jsonb, jsonb)',
                              'public.void_monthly_close_v1(uuid, uuid, uuid)'] loop
    assert not has_function_privilege('anon', v_fn, 'EXECUTE'), format('anon can execute %s', v_fn);
    assert not has_function_privilege('authenticated', v_fn, 'EXECUTE'), format('authenticated can execute %s', v_fn);
    assert has_function_privilege('service_role', v_fn, 'EXECUTE'), format('service_role cannot execute %s', v_fn);
    assert exists (select 1 from pg_proc p where p.oid = v_fn::regprocedure and p.prosecdef
                    and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=pg_catalog, public')),
      format('%s is not security definer with search_path', v_fn);
  end loop;
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'monthly_close_lines'
                  and column_name = 'previous_deadline' and data_type = 'date'), 'previous_deadline column';
  raise notice 'ok   28: EXECUTE only for service_role; SECURITY DEFINER with search_path; previous_deadline column';
end $$;

-- ============================================================================ clean up
delete from public.monthly_closes where family_id = 'f5000000-0000-0000-0000-000000000005';
delete from public.goal_movement_operations where user_id in ('57575757-5757-5757-5757-575757575757', '58585858-5858-5858-5858-585858585858');
delete from public.transactions where family_id = 'f5000000-0000-0000-0000-000000000005';
delete from public.transfers where family_id = 'f5000000-0000-0000-0000-000000000005';
delete from public.goals where bank_account_id = 'b5000000-0000-0000-0000-0000000000c0';
delete from public.categories where family_id = 'f5000000-0000-0000-0000-000000000005';
delete from public.bank_accounts where family_id = 'f5000000-0000-0000-0000-000000000005';
delete from public.family_members where family_id = 'f5000000-0000-0000-0000-000000000005';
delete from public.families where id = 'f5000000-0000-0000-0000-000000000005';
delete from auth.users where id in ('57575757-5757-5757-5757-575757575757', '58585858-5858-5858-5858-585858585858');
drop schema hf_mc cascade;

\echo 50_monthly_close_rpc_test: all assertions passed
