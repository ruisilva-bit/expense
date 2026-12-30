-- SQL 34: standalone fixture; all rows rolled back. Requires 10's expect_error helper.
\set ON_ERROR_STOP 1
begin;
insert into auth.users(id,email) values ('56565656-5656-4656-8656-565656565656','card-test@example.test');
insert into public.families(id,name) values ('f6000000-0000-4000-8000-000000000001','Meal cards test');
insert into public.family_members(id,family_id,user_id,name,role,kind) values
 ('a6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8000-000000000001','56565656-5656-4656-8656-565656565656','Rui','owner','human'),
 ('a6000000-0000-4000-8000-000000000002','f6000000-0000-4000-8000-000000000001',null,'Jéssica','member','human');
insert into public.bank_accounts(id,family_id,name,balance,owner_member_id) values
 ('b6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8000-000000000001','Conjunta',0,null),
 ('b6000000-0000-4000-8000-000000000002','f6000000-0000-4000-8000-000000000001','Rui',0,'a6000000-0000-4000-8000-000000000001'),
 ('b6000000-0000-4000-8000-000000000003','f6000000-0000-4000-8000-000000000001','Jéssica',0,'a6000000-0000-4000-8000-000000000002');
insert into public.categories(id,family_id,name,type) values
 ('c6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8000-000000000001','Salário','income'),
 ('c6000000-0000-4000-8000-000000000002','f6000000-0000-4000-8000-000000000001','Subsídio de alimentação','income');
insert into public.goals(id,bank_account_id,name,target_amount,current_amount) values
 ('e6000000-0000-4000-8000-000000000001','b6000000-0000-4000-8000-000000000001','Cartão',10000,0),
 ('e6000000-0000-4000-8000-000000000002','b6000000-0000-4000-8000-000000000001','Fundo',10000,0);

create schema hf_card;
create function hf_card.snapshot() returns jsonb language sql as $$
 select jsonb_build_object('finance',hf_test.snapshot(),
 'cardGoals',(select jsonb_agg(jsonb_build_array(id,card_pending_amount,tracks_card) order by id) from public.goals),
 'ledger',(select jsonb_agg(to_jsonb(m) order by id) from public.goal_card_movements m),
 'settings',(select jsonb_agg(to_jsonb(s) order by family_id) from public.monthly_close_settings s),
 'rules',(select jsonb_agg(to_jsonb(r) order by goal_id) from public.monthly_close_goal_rules r));
$$;
create function hf_card.expect_error(p_label text,p_sql text,p_state text,p_message text) returns void language plpgsql as $$
declare v_before jsonb := hf_card.snapshot(); v_state text; v_message text;
begin
  begin execute p_sql; exception when others then get stacked diagnostics v_state=returned_sqlstate,v_message=message_text; end;
  assert v_state=p_state and v_message=p_message and v_state is not null, format('%s: unexpected error %s %s',p_label,v_state,v_message);
  assert hf_card.snapshot()=v_before, format('%s changed financial/card/settings state',p_label);
end $$;
create function hf_card.rules() returns jsonb language sql as $$
 select '{"goals":[],"remainderGoalId":"e6000000-0000-4000-8000-000000000002","eventsGoalId":null,
 "mealAllowanceRules":[{"memberId":"a6000000-0000-4000-8000-000000000001","destination":"shared"},
 {"memberId":"a6000000-0000-4000-8000-000000000002","destination":"goal","goalId":"e6000000-0000-4000-8000-000000000001"}]}'::jsonb;
$$;
select public.save_monthly_close_rules_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',hf_card.rules());
-- Omitting the new property must preserve it for older agent clients.
select public.save_monthly_close_rules_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',hf_card.rules()-'mealAllowanceRules');
do $$ begin
 assert (select jsonb_array_length(meal_allowance_rules)=2 from public.monthly_close_settings where family_id='f6000000-0000-4000-8000-000000000001');
 assert (select tracks_card from public.goals where id='e6000000-0000-4000-8000-000000000001');
 assert not has_table_privilege('authenticated','public.goal_card_movements','SELECT');
 assert not has_function_privilege('authenticated','public.apply_goal_card_repayment_v1(uuid,uuid,uuid,uuid,bigint,date,text,uuid)','EXECUTE');
 assert has_function_privilege('service_role','public.apply_goal_card_repayment_v1(uuid,uuid,uuid,uuid,bigint,date,text,uuid)','EXECUTE');
end $$;

create function hf_card.close(p_month date) returns uuid language sql as $$
 select (public.confirm_monthly_close_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',p_month,
 '[{"key":"salary:rui","kind":"income","label":"Salário Rui","member_id":"a6000000-0000-4000-8000-000000000001","category_id":"c6000000-0000-4000-8000-000000000001","final_amount":1000},
 {"key":"salary:jes","kind":"income","label":"Salário Jéssica","member_id":"a6000000-0000-4000-8000-000000000002","category_id":"c6000000-0000-4000-8000-000000000001","final_amount":800},
 {"key":"allow:rui","kind":"income","label":"Subsídio Rui","member_id":"a6000000-0000-4000-8000-000000000001","category_id":"c6000000-0000-4000-8000-000000000002","to_account_id":"b6000000-0000-4000-8000-000000000001","final_amount":142},
 {"key":"card:jes","kind":"card_credit","label":"Subsídio Jéssica","member_id":"a6000000-0000-4000-8000-000000000002","category_id":"c6000000-0000-4000-8000-000000000002","goal_id":"e6000000-0000-4000-8000-000000000001","final_amount":200},
 {"key":"transfer:rui","kind":"transfer","label":"Rui","member_id":"a6000000-0000-4000-8000-000000000001","from_account_id":"b6000000-0000-4000-8000-000000000002","to_account_id":"b6000000-0000-4000-8000-000000000001","final_amount":1000},
 {"key":"transfer:jes","kind":"transfer","label":"Jéssica","member_id":"a6000000-0000-4000-8000-000000000002","from_account_id":"b6000000-0000-4000-8000-000000000003","to_account_id":"b6000000-0000-4000-8000-000000000001","final_amount":800},
 {"key":"remainder","kind":"allocation","label":"Fundo","goal_id":"e6000000-0000-4000-8000-000000000002","from_account_id":"b6000000-0000-4000-8000-000000000001","final_amount":1800}]'::jsonb,'[]'::jsonb)->>'close_id')::uuid;
$$;
select hf_card.expect_error('invalid member preserves all rules', $$select public.save_monthly_close_rules_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',
 jsonb_set(hf_card.rules(),'{mealAllowanceRules,0,memberId}','"a6000000-0000-4000-8000-000000000009"'))$$,'HF400','invalid_rules');
select hf_card.expect_error('owner required', $$select public.save_monthly_close_rules_v1('56565656-5656-4656-8656-565656565659','f6000000-0000-4000-8000-000000000001',hf_card.rules())$$,'HF403','not_family_owner');
select hf_card.close('2027-01-01');

do $$ begin
 assert hf_test.balance('b6000000-0000-4000-8000-000000000001')=142, 'only own allowance is free in the joint account';
 assert hf_test.balance('b6000000-0000-4000-8000-000000000002')=0;
 assert hf_test.balance('b6000000-0000-4000-8000-000000000003')=0;
 assert hf_test.goal('e6000000-0000-4000-8000-000000000001')=0;
 assert (select card_pending_amount=200 from public.goals where id='e6000000-0000-4000-8000-000000000001');
 assert (select sum(amount)=1942 from public.transactions where family_id='f6000000-0000-4000-8000-000000000001' and type='income');
end $$;

create function hf_card.repay(p_op uuid,p_amount bigint,p_reverse uuid default null) returns jsonb language sql as $$
 select public.apply_goal_card_repayment_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',
 'e6000000-0000-4000-8000-000000000001',p_op,p_amount,'2027-01-05','Devolução',p_reverse);
$$;
select hf_card.repay('d6000000-0000-4000-8000-000000000001',10000);
do $$ begin
 assert hf_test.goal('e6000000-0000-4000-8000-000000000001')=100;
 assert (select card_pending_amount=100 from public.goals where id='e6000000-0000-4000-8000-000000000001');
 assert hf_test.balance('b6000000-0000-4000-8000-000000000001')=142,'received money is reserved, not free';
 assert (hf_card.repay('d6000000-0000-4000-8000-000000000001',10000)->>'replayed')::boolean;
 assert (select count(*)=1 from public.goal_card_movements where kind='repayment' and goal_id='e6000000-0000-4000-8000-000000000001');
end $$;
select hf_card.expect_error('same key different amount', $$select hf_card.repay('d6000000-0000-4000-8000-000000000001',5000)$$,'HF409','idempotency_conflict');
select hf_card.expect_error('overpayment', $$select hf_card.repay('d6000000-0000-4000-8000-000000000002',10001)$$,'HF409','insufficient_card_pending');
select hf_card.expect_error('cannot void close after card repaid', $$select public.void_monthly_close_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',
 (select id from public.monthly_closes where family_id='f6000000-0000-4000-8000-000000000001' and month='2027-01-01'))$$,'HF409','close_movements_changed');
select hf_card.expect_error('cannot move card goal', $$update public.goals set bank_account_id='b6000000-0000-4000-8000-000000000002' where id='e6000000-0000-4000-8000-000000000001'$$,'HF409','card_goal_account_locked');

-- A second month accumulates pending. Voiding that month's credit restores the earlier position.
select hf_card.close('2027-02-01');
do $$ begin assert (select card_pending_amount=300 from public.goals where id='e6000000-0000-4000-8000-000000000001'); end $$;
select public.void_monthly_close_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',
 (select id from public.monthly_closes where family_id='f6000000-0000-4000-8000-000000000001' and month='2027-02-01'));

-- After received cash has been released, a reversal cannot take unavailable goal funds.
select public.apply_goal_movement_v1('d6000000-0000-4000-8000-000000000003','f6000000-0000-4000-8000-000000000001','e6000000-0000-4000-8000-000000000001',
 'b6000000-0000-4000-8000-000000000001','56565656-5656-4656-8656-565656565656','release',10000,'2027-01-06','Libertar',null,null,null);
select hf_card.expect_error('reversal after release', $$select hf_card.repay('d6000000-0000-4000-8000-000000000004',10000,
 (select id from public.goal_card_movements where operation_id='d6000000-0000-4000-8000-000000000001'))$$,'HF409','insufficient_goal_available');
select public.apply_goal_movement_v1('d6000000-0000-4000-8000-000000000005','f6000000-0000-4000-8000-000000000001','e6000000-0000-4000-8000-000000000001',
 'b6000000-0000-4000-8000-000000000001','56565656-5656-4656-8656-565656565656','allocate',10000,'2027-01-06','Reservar',null,null,null);
select hf_card.repay('d6000000-0000-4000-8000-000000000006',10000,
 (select id from public.goal_card_movements where operation_id='d6000000-0000-4000-8000-000000000001'));
select hf_card.expect_error('second reversal', $$select hf_card.repay('d6000000-0000-4000-8000-000000000007',10000,
 (select id from public.goal_card_movements where operation_id='d6000000-0000-4000-8000-000000000001'))$$,'HF409','repayment_already_voided');
select public.void_monthly_close_v1('56565656-5656-4656-8656-565656565656','f6000000-0000-4000-8000-000000000001',
 (select id from public.monthly_closes where family_id='f6000000-0000-4000-8000-000000000001' and month='2027-01-01'));
do $$ begin
 assert hf_test.goal('e6000000-0000-4000-8000-000000000001')=0;
 assert (select card_pending_amount=0 from public.goals where id='e6000000-0000-4000-8000-000000000001');
 assert hf_test.balance('b6000000-0000-4000-8000-000000000001')=0;
 assert hf_test.goal('e6000000-0000-4000-8000-000000000002')=0;
end $$;
rollback;
\echo 56_meal_allowance_cards_test: all assertions passed
