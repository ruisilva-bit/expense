-- Goal expenses: editing, deletion, actual loan effects, access and atomic rollback.
\set ON_ERROR_STOP 1
begin;
insert into auth.users(id,email) values('57575757-5757-4757-8757-575757575757','goal-spend-test@example.test');
insert into public.families(id,name) values('f7000000-0000-4000-8000-000000000001','Goal spend mutations'),('f7000000-0000-4000-8000-000000000002','Other family');
insert into public.family_members(id,family_id,user_id,name,role,kind) values
 ('a7000000-0000-4000-8000-000000000001','f7000000-0000-4000-8000-000000000001','57575757-5757-4757-8757-575757575757','Tester','owner','human');
insert into public.bank_accounts(id,family_id,name,balance) values
 ('b7000000-0000-4000-8000-000000000001','f7000000-0000-4000-8000-000000000001','Conjunta',10000),
 ('b7000000-0000-4000-8000-000000000002','f7000000-0000-4000-8000-000000000002','Other',1000);
insert into public.goals(id,bank_account_id,name,target_amount,current_amount) values
 ('e7000000-0000-4000-8000-000000000001','b7000000-0000-4000-8000-000000000001','Fundo',10000,5000);
insert into public.categories(id,family_id,name,type,affects_loan) values
 ('c7000000-0000-4000-8000-000000000001','f7000000-0000-4000-8000-000000000001','Expense','expense',false),
 ('c7000000-0000-4000-8000-000000000002','f7000000-0000-4000-8000-000000000001','Loan','expense',true),
 ('c7000000-0000-4000-8000-000000000003','f7000000-0000-4000-8000-000000000002','Other','expense',false);
insert into public.loans(id,family_id,bank_account_id,name,total_amount,remaining_amount,monthly_payment) values
 ('d7000000-0000-4000-8000-000000000001','f7000000-0000-4000-8000-000000000001','b7000000-0000-4000-8000-000000000001','Loan A',1000,50,10),
 ('d7000000-0000-4000-8000-000000000002','f7000000-0000-4000-8000-000000000001','b7000000-0000-4000-8000-000000000001','Loan B',1000,1000,10),
 ('d7000000-0000-4000-8000-000000000003','f7000000-0000-4000-8000-000000000002','b7000000-0000-4000-8000-000000000002','Other loan',1000,1000,10);
create schema hf_gsp;
create function hf_gsp.create_spend(p_cents bigint,p_loan uuid default null) returns uuid language sql as $$
 select (public.apply_goal_movement_v1(gen_random_uuid(),'f7000000-0000-4000-8000-000000000001',
 'e7000000-0000-4000-8000-000000000001','b7000000-0000-4000-8000-000000000001','57575757-5757-4757-8757-575757575757',
 'spend',p_cents,'2027-01-05','Car loan',case when p_loan is null then 'c7000000-0000-4000-8000-000000000001'::uuid else 'c7000000-0000-4000-8000-000000000002'::uuid end,
 p_loan,null)->>'transaction_id')::uuid;
$$;
create function hf_gsp.patch(p_tx uuid,p_amount numeric) returns jsonb language sql as $$
 select jsonb_build_object('kind','goal_move','move_type','spend','goal_id','e7000000-0000-4000-8000-000000000001',
 'bank_account_id',t.bank_account_id,'amount',p_amount,'date','2027-01-06','description','Edited expense',
 'category_id',t.category_id,'loan_id',t.loan_id,'assigned_to',t.assigned_to,'member_ids','[]'::jsonb,
 'goal_tags','[goal:e7000000-0000-4000-8000-000000000001] [goal-move:spend]','expected',to_jsonb(t))
 from public.transactions t where t.id=p_tx;
$$;
create function hf_gsp.mutate(p_tx uuid,p_patch jsonb default null) returns jsonb language sql as $$
 select public.mutate_goal_spend_v1('57575757-5757-4757-8757-575757575757','f7000000-0000-4000-8000-000000000001',p_tx,p_patch);
$$;
create function hf_gsp.snapshot() returns jsonb language sql as $$
 select jsonb_build_object('finance',hf_test.snapshot(),'audit',(select jsonb_agg(to_jsonb(a) order by id) from public.goal_spend_mutation_audit a));
$$;
create function hf_gsp.expect_error(p_sql text,p_code text,p_message text) returns void language plpgsql as $$
declare v_before jsonb:=hf_gsp.snapshot();v_code text;v_message text;
begin
 begin execute p_sql;exception when others then get stacked diagnostics v_code=returned_sqlstate,v_message=message_text;end;
 assert v_code is not null and v_code=p_code and v_message=p_message,format('expected %s %s, got %s %s',p_code,p_message,v_code,v_message);
 assert hf_gsp.snapshot()=v_before,'error changed financial state or audit';
end $$;

do $$
declare tx uuid;result jsonb;stale jsonb;loan_before numeric;
begin
 assert not has_table_privilege('authenticated','public.goal_spend_mutation_audit','SELECT');
 assert not has_function_privilege('anon','public.mutate_goal_spend_v1(uuid,uuid,uuid,jsonb)','EXECUTE');
 assert not has_function_privilege('authenticated','public.mutate_goal_spend_v1(uuid,uuid,uuid,jsonb)','EXECUTE');
 assert has_function_privilege('service_role','public.mutate_goal_spend_v1(uuid,uuid,uuid,jsonb)','EXECUTE');
 assert (select relrowsecurity from pg_class where oid='public.goal_spend_mutation_audit'::regclass);
 -- The actual Santander pattern: a goal expense with no loan link.
 tx:=hf_gsp.create_spend(50427);
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=4495.73;
 result:=hf_gsp.mutate(tx,hf_gsp.patch(tx,500));
 assert (result->'transaction'->>'amount')::numeric=500;
 assert (result->'transaction'->>'goal_move_type')='spend';
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=4500;
 assert hf_test.balance('b7000000-0000-4000-8000-000000000001')=9500;
 assert hf_test.remaining('d7000000-0000-4000-8000-000000000001')=50,'description must not infer loan';
 perform hf_gsp.mutate(tx);
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=5000;
 assert hf_test.balance('b7000000-0000-4000-8000-000000000001')=10000;
 assert (select count(*)=2 from public.goal_spend_mutation_audit where transaction_id=tx);
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L)',tx),'HF404','transaction_not_found');
 raise notice 'ok   unlinked goal expense edit/delete restores goal and account once, leaves loans unchanged';

 -- Loan clamp: a nominal payment of 100 only reduced the outstanding balance by 50.
 tx:=hf_gsp.create_spend(10000,'d7000000-0000-4000-8000-000000000001');
 assert hf_test.remaining('d7000000-0000-4000-8000-000000000001')=0;
 perform hf_gsp.mutate(tx,hf_gsp.patch(tx,70));
 assert hf_test.remaining('d7000000-0000-4000-8000-000000000001')=0;
 assert (select (split_details->>'loan_before_cents')::bigint=5000 and (split_details->>'loan_after_cents')::bigint=0 from public.transactions where id=tx);
 -- Move the payment from A to B: A gets 50 back; B gets a payment of 70.
 perform hf_gsp.mutate(tx,jsonb_set(hf_gsp.patch(tx,70),'{loan_id}','"d7000000-0000-4000-8000-000000000002"'));
 assert hf_test.remaining('d7000000-0000-4000-8000-000000000001')=50;
 assert hf_test.remaining('d7000000-0000-4000-8000-000000000002')=930;
 perform hf_gsp.mutate(tx);
 assert hf_test.remaining('d7000000-0000-4000-8000-000000000002')=1000;
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=5000;
 assert hf_test.balance('b7000000-0000-4000-8000-000000000001')=10000;
 raise notice 'ok   editing linked expense uses actual loan reduction; moving between loans and delete restore exact effects';

 tx:=hf_gsp.create_spend(10000);
 stale:=hf_gsp.patch(tx,50);
 perform hf_gsp.mutate(tx,hf_gsp.patch(tx,90));
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L,%L::jsonb)',tx,stale),'HF409','transaction_changed');
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L,%L::jsonb)',tx,hf_gsp.patch(tx,99999)),'HF400','goal_insufficient_funds');
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L,%L::jsonb)',tx,hf_gsp.patch(tx,0)),'HF400','invalid_payload');
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L,%L::jsonb)',tx,jsonb_set(hf_gsp.patch(tx,90),'{category_id}','"c7000000-0000-4000-8000-000000000003"')),'HF400','category_wrong_family');
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L,%L::jsonb)',tx,jsonb_set(hf_gsp.patch(tx,90),'{bank_account_id}','"b7000000-0000-4000-8000-000000000002"')),'HF400','goal_account_mismatch');
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L,%L::jsonb)',tx,jsonb_set(jsonb_set(hf_gsp.patch(tx,90),'{category_id}','"c7000000-0000-4000-8000-000000000002"'),'{loan_id}','"d7000000-0000-4000-8000-000000000003"')),'HF400','loan_wrong_family');
 perform hf_gsp.expect_error(format('select public.mutate_goal_spend_v1(%L,%L,%L,null)',gen_random_uuid(),'f7000000-0000-4000-8000-000000000001',tx),'HF403','not_family_member');
 perform hf_gsp.expect_error(format('select public.mutate_goal_spend_v1(%L,%L,%L,null)','57575757-5757-4757-8757-575757575757','f7000000-0000-4000-8000-000000000002',tx),'HF404','transaction_not_found');
 perform hf_gsp.mutate(tx);
 raise notice 'ok   stale edits, insufficient goal funds and cross-family/account attempts leave all state unchanged';
end $$;

-- A late audit failure must roll back balances, loans and the transaction as well.
create function hf_gsp.reject_audit() returns trigger language plpgsql as $$ begin
 if current_setting('hf_gsp.reject',true)='yes' then raise exception using errcode='HF409',message='audit_rejected';end if;
 return new;
end $$;
create trigger hf_gsp_reject before insert on public.goal_spend_mutation_audit for each row execute function hf_gsp.reject_audit();
do $$ declare tx uuid;begin
 tx:=hf_gsp.create_spend(5000,'d7000000-0000-4000-8000-000000000001');
 perform set_config('hf_gsp.reject','yes',true);
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L)',tx),'HF409','audit_rejected');
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L,%L::jsonb)',tx,hf_gsp.patch(tx,20)),'HF409','audit_rejected');
 perform set_config('hf_gsp.reject','no',true);
 perform hf_gsp.mutate(tx);
 raise notice 'ok   audit insert failure rolls back edits/deletions including every financial effect';
end $$;
drop trigger hf_gsp_reject on public.goal_spend_mutation_audit;

-- Reproduce the user's whole workflow: January -> Santander expense -> blocked void ->
-- delete expense -> void -> reclose with the card -> recreate expense, with exact end balances.
insert into public.bank_accounts(id,family_id,name,balance,owner_member_id) values
 ('b7000000-0000-4000-8000-000000000003','f7000000-0000-4000-8000-000000000001','Personal',0,'a7000000-0000-4000-8000-000000000001');
insert into public.categories(id,family_id,name,type) values
 ('c7000000-0000-4000-8000-000000000004','f7000000-0000-4000-8000-000000000001','Salário','income'),
 ('c7000000-0000-4000-8000-000000000005','f7000000-0000-4000-8000-000000000001','Subsídio de alimentação','income');
insert into public.goals(id,bank_account_id,name,target_amount,current_amount) values
 ('e7000000-0000-4000-8000-000000000002','b7000000-0000-4000-8000-000000000001','Refeição',2000,0);
create function hf_gsp.january(p_card boolean) returns jsonb language sql as $$
 select jsonb_build_array(
 jsonb_build_object('key','income:salary','kind','income','label','Salário','member_id','a7000000-0000-4000-8000-000000000001',
 'category_id','c7000000-0000-4000-8000-000000000004','final_amount',1844),
 jsonb_build_object('key','income:card','kind',case when p_card then 'card_credit' else 'income' end,'label','Subsídio de alimentação',
 'member_id','a7000000-0000-4000-8000-000000000001','category_id','c7000000-0000-4000-8000-000000000005',
 'goal_id',case when p_card then 'e7000000-0000-4000-8000-000000000002' end,'final_amount',172.80),
 jsonb_build_object('key','transfer:personal','kind','transfer','label','Transferência','member_id','a7000000-0000-4000-8000-000000000001',
 'from_account_id','b7000000-0000-4000-8000-000000000003','to_account_id','b7000000-0000-4000-8000-000000000001',
 'final_amount',case when p_card then 1694 else 1866.80 end),
 jsonb_build_object('key','remainder','kind','allocation','label','Fundo','goal_id','e7000000-0000-4000-8000-000000000001',
 'from_account_id','b7000000-0000-4000-8000-000000000001','final_amount',case when p_card then 1694 else 1866.80 end));
$$;
do $$ declare tx uuid;cl uuid;begin
 update public.goals set current_amount=310.73 where id='e7000000-0000-4000-8000-000000000001';
 cl:=(public.confirm_monthly_close_v1('57575757-5757-4757-8757-575757575757','f7000000-0000-4000-8000-000000000001','2027-01-01',hf_gsp.january(false),'[]')->>'close_id')::uuid;
 tx:=hf_gsp.create_spend(50427);
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=1673.26;
 perform hf_gsp.expect_error(format('select public.void_monthly_close_v1(%L,%L,%L)','57575757-5757-4757-8757-575757575757','f7000000-0000-4000-8000-000000000001',cl),'HF409','close_movements_changed');
 perform hf_gsp.mutate(tx);
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=2177.53;
 perform public.void_monthly_close_v1('57575757-5757-4757-8757-575757575757','f7000000-0000-4000-8000-000000000001',cl);
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=310.73;
 cl:=(public.confirm_monthly_close_v1('57575757-5757-4757-8757-575757575757','f7000000-0000-4000-8000-000000000001','2027-01-01',hf_gsp.january(true),'[]')->>'close_id')::uuid;
 tx:=hf_gsp.create_spend(50427);
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=1500.46;
 assert (select card_pending_amount=172.80 and current_amount=0 from public.goals where id='e7000000-0000-4000-8000-000000000002');
 assert hf_test.balance('b7000000-0000-4000-8000-000000000001')=9495.73;
 perform hf_gsp.mutate(tx);
 perform public.void_monthly_close_v1('57575757-5757-4757-8757-575757575757','f7000000-0000-4000-8000-000000000001',cl);
 update public.goals set current_amount=5000 where id='e7000000-0000-4000-8000-000000000001';
 raise notice 'ok   January/Santander reproduction: delete, void, reclose with card, recreate: 1500.46 available + 172.80 receivable';
end $$;

-- Legacy tags without column metadata: unlinked movements are reversible; unknown loan effects aren't guessed.
do $$ declare tx uuid;begin
 tx:=hf_gsp.create_spend(1000);
 update public.transactions set goal_id=null,goal_move_type=null,split_details=null where id=tx;
 perform hf_gsp.mutate(tx,hf_gsp.patch(tx,8));
 perform hf_gsp.mutate(tx);
 assert hf_test.goal('e7000000-0000-4000-8000-000000000001')=5000;
 assert hf_test.balance('b7000000-0000-4000-8000-000000000001')=10000;
 tx:=hf_gsp.create_spend(1000,'d7000000-0000-4000-8000-000000000001');
 update public.transactions set split_details=null where id=tx;
 perform hf_gsp.expect_error(format('select hf_gsp.mutate(%L)',tx),'HF409','goal_spend_loan_journal_required');
 raise notice 'ok   legacy tag fallback; linked legacy expense without journal is refused rather than over-refunding';
end $$;
rollback;
\echo 57_goal_spend_mutations_test: all assertions passed
