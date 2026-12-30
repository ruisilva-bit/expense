-- Goal expenses can be edited/deleted through the same HTTP transaction endpoints.
-- New RPC only handles spend; the established allocation/release/normal/transfer RPCs stay intact.
-- No existing financial rows are changed by this migration.
create table if not exists public.goal_spend_mutation_audit (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  transaction_id uuid not null,
  goal_id uuid not null,
  user_id uuid not null,
  action text not null check(action in ('update','delete')),
  before_row jsonb not null,
  after_row jsonb,
  effects jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists goal_spend_mutation_audit_tx_idx on public.goal_spend_mutation_audit(transaction_id,created_at);
alter table public.goal_spend_mutation_audit enable row level security;
revoke all on public.goal_spend_mutation_audit from public,anon,authenticated;
grant select,insert on public.goal_spend_mutation_audit to service_role;

create or replace function public.mutate_goal_spend_v1(
  p_user_id uuid, p_family_id uuid, p_transaction_id uuid, p_patch jsonb default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $function$
declare
  v_tx public.transactions%rowtype;
  v_row public.transactions%rowtype;
  v_goal public.goals%rowtype;
  v_account public.bank_accounts%rowtype;
  v_goal_id uuid;
  v_goal_move text;
  v_old_loan_id uuid;
  v_next_loan_id uuid;
  v_requested_loan_id uuid;
  v_loan public.loans%rowtype;
  v_lock_id uuid;
  v_old_amount numeric;
  v_amount numeric;
  v_old_loan_effect numeric := 0;
  v_next_loan_before numeric;
  v_next_loan_after numeric;
  v_old_loan_after numeric;
  v_category_id uuid;
  v_affects_loan boolean := false;
  v_category_family uuid;
  v_category_type text;
  v_assigned_to uuid;
  v_member uuid;
  v_members jsonb;
  v_expected jsonb;
  v_date date;
  v_description text;
  v_member_tag text;
  v_recurring_tag text;
  v_goal_after numeric;
  v_account_after numeric;
  v_journal jsonb;
  v_result_row jsonb;
  v_is_delete boolean := p_patch is null;
begin
  if p_user_id is null or p_family_id is null or p_transaction_id is null then
    raise exception using errcode='HF400',message='invalid_payload';
  end if;
  -- Same ordering as transaction edits: transaction, goal, account, then loans in UUID order.
  select * into v_tx from public.transactions where id=p_transaction_id for update;
  if not found or v_tx.family_id is distinct from p_family_id then
    raise exception using errcode='HF404',message='transaction_not_found';
  end if;
  if not exists(select 1 from public.family_members where family_id=p_family_id and user_id=p_user_id) then
    raise exception using errcode='HF403',message='not_family_member';
  end if;
  v_goal_id := coalesce(v_tx.goal_id,(regexp_match(v_tx.description,'\[goal:([0-9a-fA-F-]{36})\]'))[1]::uuid);
  v_goal_move := coalesce(v_tx.goal_move_type,(regexp_match(v_tx.description,'\[goal-move:(allocate|release|spend)\]'))[1]);
  if v_goal_id is null or v_goal_move is distinct from 'spend' or v_tx.type::text is distinct from 'expense' then
    raise exception using errcode='HF409',message='transaction_changed';
  end if;
  select * into v_goal from public.goals where id=v_goal_id for update;
  if not found then raise exception using errcode='HF404',message='goal_not_found'; end if;
  select * into v_account from public.bank_accounts where id=v_tx.bank_account_id for update;
  if not found then raise exception using errcode='HF404',message='account_not_found'; end if;
  if v_account.family_id is distinct from p_family_id then
    raise exception using errcode='HF400',message='account_wrong_family';
  end if;
  if coalesce(v_goal.bank_account_id,v_goal.account_id) is distinct from v_account.id then
    raise exception using errcode='HF409',message='goal_account_mismatch';
  end if;
  if exists(select 1 from public.account_members where account_id=v_account.id)
    and not exists(select 1 from public.account_members where account_id=v_account.id and user_id=p_user_id)
    and not exists(select 1 from public.family_members where family_id=p_family_id and user_id=p_user_id and kind::text='system') then
    raise exception using errcode='HF403',message='account_access_denied';
  end if;
  v_old_amount := v_tx.amount;
  if v_old_amount is null or v_old_amount::text in ('NaN','Infinity','-Infinity') or v_old_amount <= 0 or v_old_amount <> round(v_old_amount,2) then
    raise exception using errcode='HF400',message='invalid_payload';
  end if;
  v_old_loan_id := coalesce(v_tx.loan_id,(regexp_match(v_tx.description,'\[loan:([0-9a-fA-F-]{36})\]'))[1]::uuid);
  -- Reverse the actual recorded loan reduction, not the nominal payment: creation clamps at zero.
  -- Journal v1/v2/v3 all store before/after in cents. Legacy linked rows without it are refused.
  if v_old_loan_id is not null then
    if coalesce(v_tx.split_details->>'loan_before_cents','') !~ '^\d+$' or
       coalesce(v_tx.split_details->>'loan_after_cents','') !~ '^\d+$' then
      raise exception using errcode='HF409',message='goal_spend_loan_journal_required';
    end if;
    v_old_loan_effect := ((v_tx.split_details->>'loan_before_cents')::numeric-(v_tx.split_details->>'loan_after_cents')::numeric)/100;
    if v_old_loan_effect < 0 or v_old_loan_effect > v_old_amount then
      raise exception using errcode='HF409',message='goal_spend_loan_journal_required';
    end if;
  end if;

  v_amount := 0;
  if not v_is_delete then
    v_expected := p_patch->'expected';
    if jsonb_typeof(p_patch) <> 'object' or p_patch->>'kind' is distinct from 'goal_move'
      or p_patch->>'move_type' is distinct from 'spend' or jsonb_typeof(v_expected) is distinct from 'object'
      or not (v_expected ?& array['goal_id','goal_move_type','loan_id']) then
      raise exception using errcode='HF400',message='invalid_payload';
    end if;
    if v_tx.bank_account_id is distinct from nullif(v_expected->>'bank_account_id','')::uuid
      or v_tx.amount is distinct from nullif(v_expected->>'amount','')::numeric
      or v_tx.type::text is distinct from v_expected->>'type'
      or v_tx.description is distinct from v_expected->>'description'
      or v_tx.assigned_to is distinct from nullif(v_expected->>'assigned_to','')::uuid
      or v_tx.category_id is distinct from nullif(v_expected->>'category_id','')::uuid
      or v_tx.date is distinct from nullif(v_expected->>'date','')::date
      or v_tx.goal_id is distinct from nullif(v_expected->>'goal_id','')::uuid
      or v_tx.goal_move_type is distinct from v_expected->>'goal_move_type'
      or v_tx.loan_id is distinct from nullif(v_expected->>'loan_id','')::uuid then
      raise exception using errcode='HF409',message='transaction_changed';
    end if;
    if nullif(p_patch->>'bank_account_id','')::uuid is distinct from v_account.id
      or nullif(p_patch->>'goal_id','')::uuid is distinct from v_goal_id
      or lower(p_patch->>'goal_tags') is distinct from format('[goal:%s] [goal-move:spend]',v_goal_id) then
      raise exception using errcode='HF400',message='goal_account_mismatch';
    end if;
    v_amount := nullif(p_patch->>'amount','')::numeric;
    v_date := nullif(p_patch->>'date','')::date;
    if v_amount is null or v_amount::text in ('NaN','Infinity','-Infinity') or v_amount <= 0
      or v_amount > 1000000000 or v_amount <> round(v_amount,2) or v_date is null then
      raise exception using errcode='HF400',message='invalid_payload';
    end if;
    v_category_id := nullif(p_patch->>'category_id','')::uuid;
    if v_category_id is not null then
      select family_id,type::text,coalesce(affects_loan,false) into v_category_family,v_category_type,v_affects_loan
        from public.categories where id=v_category_id;
      if not found then raise exception using errcode='HF404',message='category_not_found'; end if;
      if v_category_family is distinct from p_family_id then raise exception using errcode='HF400',message='category_wrong_family'; end if;
      if v_category_type <> 'expense' then raise exception using errcode='HF400',message='invalid_payload'; end if;
    end if;
    v_requested_loan_id := nullif(p_patch->>'loan_id','')::uuid;
    if v_affects_loan and v_requested_loan_id is null then raise exception using errcode='HF400',message='loan_required'; end if;
    v_next_loan_id := case when v_affects_loan then v_requested_loan_id end;
    v_assigned_to := nullif(p_patch->>'assigned_to','')::uuid;
    v_members := coalesce(p_patch->'member_ids','[]'::jsonb);
    if jsonb_typeof(v_members) <> 'array' then raise exception using errcode='HF400',message='invalid_payload'; end if;
    for v_member in select value::uuid from jsonb_array_elements_text(v_members) union select v_assigned_to where v_assigned_to is not null loop
      if not exists(select 1 from public.family_members where id=v_member and family_id=p_family_id) then
        raise exception using errcode='HF400',message='assigned_member_not_in_family';
      end if;
      if exists(select 1 from public.family_members where id=v_member and kind::text='system') then
        raise exception using errcode='HF400',message='assigned_member_is_system';
      end if;
    end loop;
    v_description := nullif(btrim(regexp_replace(coalesce(p_patch->>'description',''),
      '\[(?:goal|goal-move|loan|members|transfer|recurring):[^\]]*\]','','gi')),'');
    v_description := coalesce(v_description,'Pagamento com goal: '||coalesce(v_goal.name,'Poupança'));
    select case when count(*)>0 then '[members:'||string_agg(value,',')||']' end into v_member_tag from jsonb_array_elements_text(v_members);
    if v_member_tag is null and v_assigned_to is not null then v_member_tag := '[members:'||v_assigned_to::text||']'; end if;
    v_recurring_tag := case when v_tx.recurring_id is not null and v_tx.recurring_occurrence_date is not null
      then format('[recurring:%s:%s]',v_tx.recurring_id,v_tx.recurring_occurrence_date)
      else (regexp_match(v_tx.description,'(\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\])'))[1] end;
    v_description := concat_ws(' ',v_description,v_member_tag,
      case when v_next_loan_id is not null then format('[loan:%s]',v_next_loan_id) end,
      format('[goal:%s] [goal-move:spend]',v_goal_id),v_recurring_tag);
  end if;

  v_goal_after := coalesce(v_goal.current_amount,0)+v_old_amount-v_amount;
  if v_goal_after < 0 then raise exception using errcode='HF400',message='goal_insufficient_funds'; end if;
  for v_lock_id in select distinct id from unnest(array[v_old_loan_id,v_next_loan_id,v_requested_loan_id]) x(id) where id is not null order by id loop
    select * into v_loan from public.loans where id=v_lock_id for update;
    if not found then raise exception using errcode='HF404',message='loan_not_found'; end if;
    if v_loan.family_id is distinct from p_family_id then raise exception using errcode='HF400',message='loan_wrong_family'; end if;
  end loop;
  if v_old_loan_id is not null then
    update public.loans set remaining_amount=coalesce(remaining_amount,total_amount,0)+v_old_loan_effect
      where id=v_old_loan_id returning remaining_amount into v_old_loan_after;
  end if;
  if v_next_loan_id is not null then
    select coalesce(remaining_amount,total_amount,0) into v_next_loan_before from public.loans where id=v_next_loan_id;
    v_next_loan_after := greatest(0,v_next_loan_before-v_amount);
    update public.loans set remaining_amount=v_next_loan_after where id=v_next_loan_id;
  end if;
  update public.goals set current_amount=v_goal_after where id=v_goal_id;
  v_account_after := public.apply_account_balance_delta_v1(v_account.id,v_old_amount-v_amount);
  if v_is_delete then
    insert into public.goal_spend_mutation_audit(family_id,transaction_id,goal_id,user_id,action,before_row,effects)
      values(p_family_id,v_tx.id,v_goal_id,p_user_id,'delete',to_jsonb(v_tx),jsonb_build_object(
        'goal_delta',v_old_amount,'account_delta',v_old_amount,'loan_restored',v_old_loan_effect,'loan_id',v_old_loan_id));
    delete from public.transactions where id=v_tx.id;
    return jsonb_build_object('kind','goal_spend','transaction_id',v_tx.id,'deleted_count',1);
  end if;
  v_journal := (case when jsonb_typeof(v_tx.split_details)='object' then v_tx.split_details else '{}'::jsonb end)||jsonb_build_object(
    'schema','homefund.goal-movement.v3','status','completed','move_type','spend',
    'goal_id',v_goal_id,'bank_account_id',v_account.id,'amount_cents',round(v_amount*100)::bigint,
    'movement_date',v_date,'request_description',p_patch->>'description','category_id',v_category_id,
    'assigned_to',v_assigned_to,'loan_id',v_next_loan_id,
    'goal_before_cents',round((v_goal_after+v_amount)*100)::bigint,'goal_after_cents',round(v_goal_after*100)::bigint,
    'account_before_cents',round((v_account_after+v_amount)*100)::bigint,'account_after_cents',round(v_account_after*100)::bigint,
    'loan_before_cents',case when v_next_loan_before is not null then round(v_next_loan_before*100)::bigint end,
    'loan_after_cents',case when v_next_loan_after is not null then round(v_next_loan_after*100)::bigint end,
    'last_edited_by',p_user_id,'last_edited_at',clock_timestamp());
  update public.transactions set amount=v_amount,date=v_date,description=v_description,category_id=v_category_id,
    assigned_to=v_assigned_to,loan_id=v_next_loan_id,goal_id=v_goal_id,goal_move_type='spend',split_details=v_journal
    where id=v_tx.id returning * into v_row;
  insert into public.goal_spend_mutation_audit(family_id,transaction_id,goal_id,user_id,action,before_row,after_row,effects)
    values(p_family_id,v_tx.id,v_goal_id,p_user_id,'update',to_jsonb(v_tx),to_jsonb(v_row),jsonb_build_object(
      'goal_delta',v_old_amount-v_amount,'account_delta',v_old_amount-v_amount,
      'old_loan_id',v_old_loan_id,'loan_restored',v_old_loan_effect,'new_loan_id',v_next_loan_id,
      'loan_applied',coalesce(v_next_loan_before-v_next_loan_after,0)));
  select jsonb_object_agg(key,value) into v_result_row from jsonb_each(to_jsonb(v_row)) where key=any(array[
    'id','family_id','bank_account_id','assigned_to','amount','type','category_id','description','date','created_at',
    'paid_from_savings','goal_id','goal_move_type','loan_id']);
  return jsonb_build_object('transaction',v_result_row);
end;
$function$;
revoke all on function public.mutate_goal_spend_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.mutate_goal_spend_v1(uuid,uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
