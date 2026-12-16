-- SQL 23b (T407): the RPCs stop writing the legacy columns and the `accounts` mirror.
-- Legacy retirement, step 2 (SQL side). Idempotent. Nothing is deleted.
--
-- Redefines with CREATE OR REPLACE (same signatures, same REVOKE/GRANT) the functions that still
-- wrote legacy data, starting from the body currently in force for each one:
--   * apply_goal_movement_v1  (body of 21b)
--   * create_transaction_v1   (body of 21b)
--   * update_transaction_v1   (body of 21c)
--   * record_loan_payment_v1  (body of 20; 21b did not redefine it)
--   * materialize_recurring_v1 (body of 22)
-- Only these T407 changes (marked "T407"):
--   * no INSERT into public.accounts (the legacy mirror) any more; apply_goal_movement_v1 no longer
--     raises "Legacy account mirror is missing" (HOMEFUND_CONFLICT) when the mirror row is absent;
--   * INSERTs into public.transactions no longer list account_id, user_id or category (they stay
--     NULL; SQL 23 made them nullable);
--   * the UPDATEs of update_transaction_v1 that used to set account_id / user_id / category now set
--     them to NULL, so an edited row never keeps a stale legacy account (since SQL 23 that FK points
--     to bank_accounts with ON DELETE CASCADE: deleting the OLD account would delete the moved row)
--     nor a stale category text. T409 must drop these "= null" lines together with the columns.
-- Everything else is unchanged: tags in `description`, the T402/T403 metadata columns, balance /
-- loan / goal deltas, lock order, error keys and the returned JSON.
-- Reads of legacy columns are kept as FALLBACK only (coalesce(goals.bank_account_id,
-- goals.account_id) in apply_goal_movement_v1, delete/update by to_jsonb): old rows may lack the
-- new column.
--
-- Part A (structure, additive): loans.bank_account_id. loans.account_id was the ONLY link between
-- a loan and its bank account in the repository schema, so the code (T407) cannot stop writing it
-- without a replacement. The code already read/wrote loans.bank_account_id when it exists (CP0: it
-- may already exist in the real database). This part adds it if missing, adds the FK to
-- bank_accounts (ON DELETE CASCADE, as loans.account_id has since SQL 23) and back-fills it from
-- loans.account_id. Re-run this file AFTER deploying the T407 code (idempotent) to back-fill
-- loans created by the old code in between; the code also falls back to account_id on read.
--
-- Guard: aborts if account_members.account_id still references public.accounts (SQL 23 kept that
-- FK because of orphan rows). The T407 code inserts account_members for new bank accounts without
-- a mirror row, which would then fail. Resolve the orphans, re-run 23, then this file.
--
-- DEPLOY ORDER: SQL 23 -> SQL 23b (this file) -> the T407 application code -> re-run 23b.
-- Rollback: supabase/sql/rollback/23b_rpc_no_legacy.sql (re-creates the bodies listed above;
-- Part A is not undone). Re-running 14/17/19/20/21b/21c/22 after this file puts the older bodies
-- back: always re-apply 23b after them.

-- ============================================================================ guard
do $$
begin
  if to_regclass('public.accounts') is not null and to_regclass('public.account_members') is not null
     and exists (
       select 1 from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.conrelid = 'public.account_members'::regclass and c.contype = 'f'
          and c.confrelid = 'public.accounts'::regclass and a.attname = 'account_id') then
    raise exception 'SQL 23b: account_members.account_id still references public.accounts (SQL 23 kept it because of orphan rows). Resolve them and re-run SQL 23 first.';
  end if;
end $$;

-- ============================================================================ Part A: loans.bank_account_id
do $$
declare
  v_att smallint;
  v_con text;
  v_valid boolean;
  v_orphans bigint;
  v_filled bigint;
begin
  if to_regclass('public.loans') is null or to_regclass('public.bank_accounts') is null then
    raise notice 'SQL 23b: loans or bank_accounts missing; loans.bank_account_id not created';
    return;
  end if;

  alter table public.loans add column if not exists bank_account_id uuid;
  select a.attnum into v_att from pg_attribute a
   where a.attrelid = 'public.loans'::regclass and a.attname = 'bank_account_id' and not a.attisdropped;

  -- Back-fill first (only ids that exist in bank_accounts; never overwrites a value).
  if exists (select 1 from pg_attribute a where a.attrelid = 'public.loans'::regclass
              and a.attname = 'account_id' and not a.attisdropped) then
    execute 'update public.loans l set bank_account_id = l.account_id
              where l.bank_account_id is null and l.account_id is not null
                and exists (select 1 from public.bank_accounts b where b.id = l.account_id)';
    get diagnostics v_filled = row_count;
    raise notice 'SQL 23b: loans.bank_account_id back-filled from account_id: % row(s)', v_filled;
  end if;

  select c.conname, c.convalidated into v_con, v_valid
    from pg_constraint c
   where c.conrelid = 'public.loans'::regclass and c.contype = 'f'
     and c.confrelid = 'public.bank_accounts'::regclass and c.conkey = array[v_att]
   limit 1;
  if v_con is null then
    lock table public.loans in share row exclusive mode;
    v_con := 'loans_bank_account_id_fkey';
    alter table public.loans add constraint loans_bank_account_id_fkey
      foreign key (bank_account_id) references public.bank_accounts(id) on delete cascade not valid;
    v_valid := false;
  end if;
  if not v_valid then
    select count(*) into v_orphans from public.loans l
     where l.bank_account_id is not null
       and not exists (select 1 from public.bank_accounts b where b.id = l.bank_account_id);
    if v_orphans > 0 then
      raise notice 'SQL 23b: % loan(s) with a bank_account_id not in bank_accounts: FK % left NOT VALID, nothing deleted',
        v_orphans, v_con;
    else
      execute format('alter table public.loans validate constraint %I', v_con);
    end if;
  end if;

  create index if not exists idx_loans_bank_account on public.loans(bank_account_id);
end $$;

-- ============================================================================ apply_goal_movement_v1 (21b)
create or replace function public.apply_goal_movement_v1(
  p_operation_id uuid,
  p_family_id uuid,
  p_goal_id uuid,
  p_bank_account_id uuid,
  p_user_id uuid,
  p_move_type text,
  p_amount_cents bigint,
  p_movement_date date,
  p_description text,
  p_category_id uuid,
  p_loan_id uuid,
  p_requested_assigned_to uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_fingerprint jsonb;
  v_operation public.goal_movement_operations%rowtype;
  v_goal public.goals%rowtype;
  v_account public.bank_accounts%rowtype;
  v_loan public.loans%rowtype;
  v_category_name text;
  v_category_affects_loan boolean := false;
  v_assigned_to uuid;
  v_goal_before_cents bigint;
  v_goal_after_cents bigint;
  v_account_before_cents bigint;
  v_account_after_cents bigint;
  v_loan_before_cents bigint;
  v_loan_after_cents bigint;
  v_transaction_id uuid := gen_random_uuid();
  v_transaction_type text;
  v_base_description text;
  v_tagged_description text;
  v_journal jsonb;
  v_result jsonb;
begin
  if p_operation_id is null or p_family_id is null or p_goal_id is null or
     p_bank_account_id is null or p_user_id is null or p_movement_date is null then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_INVALID: Missing movement identity.';
  end if;
  if p_move_type not in ('allocate', 'release', 'spend') then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_INVALID: Invalid movement type.';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_INVALID: Movement amount must be greater than zero.';
  end if;

  v_base_description := nullif(btrim(coalesce(p_description, '')), '');
  v_fingerprint := jsonb_build_object(
    'family_id', p_family_id,
    'goal_id', p_goal_id,
    'bank_account_id', p_bank_account_id,
    'user_id', p_user_id,
    'move_type', p_move_type,
    'amount_cents', p_amount_cents,
    'movement_date', p_movement_date,
    'description', v_base_description,
    'category_id', p_category_id,
    'loan_id', p_loan_id,
    'requested_assigned_to', p_requested_assigned_to
  );

  -- The primary key claim serializes simultaneous replays. ON CONFLICT waits for
  -- an in-flight claimant to commit before the row is read below.
  insert into public.goal_movement_operations (
    user_id,
    operation_id,
    request_fingerprint,
    status
  ) values (
    p_user_id,
    p_operation_id,
    v_fingerprint,
    'pending'
  )
  on conflict (user_id, operation_id) do nothing;

  select *
    into v_operation
    from public.goal_movement_operations
   where user_id = p_user_id
     and operation_id = p_operation_id
   for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_RETRY: Could not claim movement operation.';
  end if;
  if v_operation.request_fingerprint is distinct from v_fingerprint then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_IDEMPOTENCY_CONFLICT: Operation key was already used with different data.';
  end if;
  if v_operation.status = 'completed' and v_operation.result is not null then
    return v_operation.result || jsonb_build_object('replayed', true);
  end if;

  if not exists (
    select 1
      from public.family_members fm
     where fm.family_id = p_family_id
       and fm.user_id = p_user_id
  ) then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_FORBIDDEN: User is not a family member.';
  end if;

  -- Deterministic lock order: goal, account, optional loan.
  select * into v_goal
    from public.goals
   where id = p_goal_id
   for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_NOT_FOUND: Goal not found.';
  end if;

  select * into v_account
    from public.bank_accounts
   where id = p_bank_account_id
   for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_NOT_FOUND: Bank account not found.';
  end if;

  if coalesce(v_goal.bank_account_id, v_goal.account_id) is distinct from p_bank_account_id or
     v_account.family_id is distinct from p_family_id then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_CONFLICT: Goal account or family changed.';
  end if;
  -- T407: no check of the legacy mirror in public.accounts any more (no mirror is written).

  if p_category_id is not null then
    select c.name, coalesce(c.affects_loan, false)
      into v_category_name, v_category_affects_loan
      from public.categories c
     where c.id = p_category_id
       and c.family_id = p_family_id;
    if not found then
      raise exception using errcode = 'P0001', message = 'HOMEFUND_NOT_FOUND: Category not found in family.';
    end if;
  end if;

  if v_category_affects_loan and p_loan_id is null then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_INVALID: Selected category requires a loan.';
  end if;

  if p_loan_id is not null then
    select * into v_loan
      from public.loans
     where id = p_loan_id
     for update;
    if not found or v_loan.family_id is distinct from p_family_id then
      raise exception using errcode = 'P0001', message = 'HOMEFUND_NOT_FOUND: Loan not found in family.';
    end if;
  end if;

  if p_requested_assigned_to is not null then
    select fm.id into v_assigned_to
      from public.family_members fm
     where fm.id = p_requested_assigned_to
       and fm.family_id = p_family_id
       and coalesce(fm.kind::text, 'human') <> 'system';
    if not found then
      raise exception using errcode = 'P0001', message = 'HOMEFUND_INVALID: Assignee is not an assignable family member.';
    end if;
  else
    select fm.id into v_assigned_to
      from public.family_members fm
     where fm.family_id = p_family_id
       and fm.user_id = p_user_id
       and coalesce(fm.kind::text, 'human') <> 'system'
     order by fm.created_at, fm.id
     limit 1;
  end if;

  v_goal_before_cents := round(coalesce(v_goal.current_amount, 0)::numeric * 100)::bigint;
  v_account_before_cents := round(coalesce(v_account.balance, 0)::numeric * 100)::bigint;
  v_loan_before_cents := case
    when p_loan_id is null then null
    else round(coalesce(v_loan.remaining_amount, v_loan.total_amount, 0)::numeric * 100)::bigint
  end;

  if p_move_type in ('release', 'spend') and p_amount_cents > v_goal_before_cents then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_INSUFFICIENT: Goal has insufficient funds.';
  end if;

  v_goal_after_cents := v_goal_before_cents + case when p_move_type = 'allocate' then p_amount_cents else -p_amount_cents end;
  v_account_after_cents := v_account_before_cents + case when p_move_type = 'release' then p_amount_cents else -p_amount_cents end;
  v_loan_after_cents := case
    when v_loan_before_cents is null then null
    when p_move_type = 'spend' and v_category_affects_loan then greatest(0, v_loan_before_cents - p_amount_cents)
    else v_loan_before_cents
  end;

  update public.goals
     set current_amount = v_goal_after_cents::numeric / 100
   where id = p_goal_id;

  update public.bank_accounts
     set balance = v_account_after_cents::numeric / 100
   where id = p_bank_account_id;

  if p_loan_id is not null and p_move_type = 'spend' and v_category_affects_loan then
    update public.loans
       set remaining_amount = v_loan_after_cents::numeric / 100
     where id = p_loan_id;
  end if;

  if v_base_description is null then
    v_base_description := case p_move_type
      when 'allocate' then 'Transferência para goal: ' || coalesce(nullif(btrim(v_goal.name), ''), 'Goal')
      when 'release' then 'Transferência do goal: ' || coalesce(nullif(btrim(v_goal.name), ''), 'Goal')
      else 'Pagamento com goal: ' || coalesce(nullif(btrim(v_goal.name), ''), 'Goal')
    end;
  end if;
  v_base_description := btrim(regexp_replace(v_base_description, '\s*\[goal:[0-9a-fA-F-]{36}\]\s*', ' ', 'g'));
  v_base_description := btrim(regexp_replace(v_base_description, '\s*\[goal-move:(allocate|release|spend)\]\s*', ' ', 'g'));
  v_base_description := btrim(regexp_replace(v_base_description, '\s*\[loan:[0-9a-fA-F-]{36}\]\s*', ' ', 'g'));
  v_tagged_description := concat_ws(
    ' ',
    nullif(v_base_description, ''),
    case when v_category_affects_loan and p_loan_id is not null then '[loan:' || p_loan_id::text || ']' end,
    '[goal:' || p_goal_id::text || ']',
    '[goal-move:' || p_move_type || ']'
  );
  v_transaction_type := case when p_move_type = 'spend' then 'expense' else 'transfer' end;

  v_journal := jsonb_build_object(
    'schema', 'homefund.goal-movement.v2',
    'status', 'completed',
    'operation_id', p_operation_id,
    'family_id', p_family_id,
    'goal_id', p_goal_id,
    'bank_account_id', p_bank_account_id,
    'user_id', p_user_id,
    'move_type', p_move_type,
    'amount_cents', p_amount_cents,
    'movement_date', p_movement_date,
    'request_description', nullif(btrim(coalesce(p_description, '')), ''),
    'category_id', p_category_id,
    'loan_id', p_loan_id,
    'requested_assigned_to', p_requested_assigned_to,
    'assigned_to', v_assigned_to,
    'goal_before_cents', v_goal_before_cents,
    'goal_after_cents', v_goal_after_cents,
    'account_before_cents', v_account_before_cents,
    'account_after_cents', v_account_after_cents,
    'loan_before_cents', v_loan_before_cents,
    'loan_after_cents', v_loan_after_cents,
    'completed_at', clock_timestamp()
  );

  -- This insert deliberately follows the balance updates. Any insert/trigger
  -- failure proves PostgreSQL rolls every prior write back with the transaction.
  insert into public.transactions (
    id,
    family_id,
    bank_account_id,
    created_by,
    assigned_to,
    amount,
    type,
    category_id,
    description,
    date,
    split_details,
    goal_id,
    goal_move_type,
    loan_id
  ) values (
    v_transaction_id,
    p_family_id,
    p_bank_account_id,
    p_user_id,
    v_assigned_to,
    p_amount_cents::numeric / 100,
    v_transaction_type::public.transaction_kind,
    p_category_id,
    v_tagged_description,
    p_movement_date,
    v_journal,
    p_goal_id,
    p_move_type,
    -- T402: same condition as the [loan:] tag above (column and tag never diverge).
    case when v_category_affects_loan and p_loan_id is not null then p_loan_id end
  );

  v_result := jsonb_build_object(
    'goal', jsonb_build_object(
      'id', v_goal.id,
      'name', coalesce(v_goal.name, 'Goal'),
      'target_amount', coalesce(v_goal.target_amount, 0),
      'current_amount', v_goal_after_cents::numeric / 100,
      'deadline', v_goal.deadline,
      'bank_account_id', p_bank_account_id
    ),
    'account_balance', v_account_after_cents::numeric / 100,
    'loan_remaining_amount', case when v_loan_after_cents is null then null else v_loan_after_cents::numeric / 100 end,
    'transaction_id', v_transaction_id,
    'replayed', false
  );

  update public.goal_movement_operations
     set status = 'completed',
         transaction_id = v_transaction_id,
         result = v_result,
         updated_at = clock_timestamp()
   where user_id = p_user_id
     and operation_id = p_operation_id;

  return v_result;
end;
$function$;

revoke all on function public.apply_goal_movement_v1(uuid, uuid, uuid, uuid, uuid, text, bigint, date, text, uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.apply_goal_movement_v1(uuid, uuid, uuid, uuid, uuid, text, bigint, date, text, uuid, uuid, uuid)
  to service_role;

-- ============================================================================ create_transaction_v1 (21b)
create or replace function public.create_transaction_v1(
  p_user_id uuid,
  p_family_id uuid,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_kind text;
  v_type text;
  v_source_id uuid;
  v_dest_id uuid;
  v_amount numeric;
  v_date date;
  v_plain_description text;
  v_tagged_description text;
  v_assigned_to uuid;
  v_category_id uuid;
  v_loan_id uuid;
  v_loan_tag text;
  v_transfer_id uuid;
  v_source_tag text;
  v_dest_tag text;

  v_member_id uuid;
  v_member_kind text;
  v_lock_id uuid;
  v_source public.bank_accounts%rowtype;
  v_dest public.bank_accounts%rowtype;
  v_category_family uuid;
  v_category_name text;
  v_affects_loan boolean := false;
  v_loan_family uuid;
  v_applies_loan boolean := false;

  v_row public.transactions%rowtype;
  v_source_row jsonb;
  v_dest_row jsonb;
begin
  -- ---------------------------------------------------------------- payload
  if p_user_id is null or p_family_id is null or p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  v_kind := p_payload ->> 'kind';
  v_type := p_payload ->> 'type';
  if v_kind is null or v_kind not in ('normal', 'transfer')
     or v_type is null or v_type not in ('income', 'expense', 'transfer')
     or (v_kind = 'transfer') <> (v_type = 'transfer') then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  v_source_id := nullif(p_payload ->> 'bank_account_id', '')::uuid;
  v_dest_id := nullif(p_payload ->> 'to_bank_account_id', '')::uuid;
  v_amount := nullif(p_payload ->> 'amount', '')::numeric;
  v_date := nullif(p_payload ->> 'date', '')::date;
  v_plain_description := nullif(p_payload ->> 'description', '');
  v_tagged_description := nullif(p_payload ->> 'tagged_description', '');
  v_assigned_to := nullif(p_payload ->> 'assigned_to', '')::uuid;
  v_category_id := nullif(p_payload ->> 'category_id', '')::uuid;
  v_loan_id := nullif(p_payload ->> 'loan_id', '')::uuid;
  v_loan_tag := nullif(p_payload ->> 'loan_tag', '');
  v_transfer_id := nullif(p_payload ->> 'transfer_id', '')::uuid;
  v_source_tag := nullif(p_payload ->> 'transfer_source_tag', '');
  v_dest_tag := nullif(p_payload ->> 'transfer_dest_tag', '');

  if v_source_id is null or v_amount is null or v_amount <= 0 or v_date is null then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;
  if p_payload ? 'member_ids' and jsonb_typeof(p_payload -> 'member_ids') not in ('array', 'null') then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;
  if v_kind = 'transfer' then
    if v_dest_id is null then
      raise exception using errcode = 'HF400', message = 'transfer_destination_required';
    end if;
    if v_dest_id = v_source_id then
      raise exception using errcode = 'HF400', message = 'transfer_same_account';
    end if;
    if v_transfer_id is null or v_source_tag is null or v_dest_tag is null then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;
    -- T402: the tags must name the transfer_id written to the columns (they never diverge).
    if lower(v_source_tag) <> lower(format('[transfer:%s:source]', v_transfer_id))
       or lower(v_dest_tag) <> lower(format('[transfer:%s:dest]', v_transfer_id)) then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;
  end if;

  -- ------------------------------------------------------------- membership
  if not exists (
    select 1
      from public.family_members fm
     where fm.family_id = p_family_id
       and fm.user_id = p_user_id
  ) then
    raise exception using errcode = 'HF403', message = 'not_family_member';
  end if;

  -- ---------------------------------------- lock accounts (ascending id order)
  for v_lock_id in
    select x.id
      from unnest(array[v_source_id, v_dest_id]) as x(id)
     where x.id is not null
     order by x.id
  loop
    perform 1 from public.bank_accounts ba where ba.id = v_lock_id for update;
  end loop;

  select * into v_source from public.bank_accounts where id = v_source_id;
  if not found then
    raise exception using errcode = 'HF404', message = 'source_account_not_found';
  end if;
  if v_source.family_id is distinct from p_family_id then
    raise exception using errcode = 'HF400', message = 'source_account_wrong_family';
  end if;

  -- ------------------------------------------------------------ assignment
  -- Same order as the old route: assigned_to first, then each member id.
  if v_assigned_to is not null then
    select fm.kind::text into v_member_kind
      from public.family_members fm
     where fm.id = v_assigned_to
       and fm.family_id = p_family_id;
    if not found then
      raise exception using errcode = 'HF400', message = 'assigned_member_not_in_family';
    end if;
    if coalesce(v_member_kind, 'human') = 'system' then
      raise exception using errcode = 'HF400', message = 'assigned_member_is_system';
    end if;
  end if;

  for v_member_id in
    select m.value::uuid
      from jsonb_array_elements_text(
             case when jsonb_typeof(p_payload -> 'member_ids') = 'array' then p_payload -> 'member_ids' else '[]'::jsonb end
           ) with ordinality as m(value, ord)
     order by m.ord
  loop
    select fm.kind::text into v_member_kind
      from public.family_members fm
     where fm.id = v_member_id
       and fm.family_id = p_family_id;
    if not found then
      raise exception using errcode = 'HF400', message = 'assigned_member_not_in_family';
    end if;
    if coalesce(v_member_kind, 'human') = 'system' then
      raise exception using errcode = 'HF400', message = 'assigned_member_is_system';
    end if;
  end loop;

  if v_type = 'expense' and v_assigned_to is null then
    raise exception using errcode = 'HF400', message = 'expense_requires_member';
  end if;

  -- -------------------------------------------------------------- category
  if v_category_id is not null then
    select c.family_id, c.name, coalesce(c.affects_loan, false)
      into v_category_family, v_category_name, v_affects_loan
      from public.categories c
     where c.id = v_category_id;
    if not found then
      raise exception using errcode = 'HF404', message = 'category_not_found';
    end if;
    if v_category_family is distinct from p_family_id then
      raise exception using errcode = 'HF400', message = 'category_wrong_family';
    end if;
  end if;

  if v_type = 'expense' and v_affects_loan and v_loan_id is null then
    raise exception using errcode = 'HF400', message = 'loan_required';
  end if;

  -- ------------------------------------------------------------------ loan
  v_applies_loan := v_type = 'expense' and v_affects_loan and v_loan_id is not null;
  if v_loan_id is not null then
    if v_applies_loan then
      -- Lock order: accounts, then loan (same as apply_goal_movement_v1).
      select l.family_id into v_loan_family from public.loans l where l.id = v_loan_id for update;
    else
      select l.family_id into v_loan_family from public.loans l where l.id = v_loan_id;
    end if;
    if not found then
      raise exception using errcode = 'HF404', message = 'loan_not_found';
    end if;
    if v_loan_family is distinct from p_family_id then
      raise exception using errcode = 'HF400', message = 'loan_wrong_family';
    end if;
  end if;
  if v_applies_loan and v_loan_tag is null then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;
  -- T402: the [loan:] tag must name the loan_id written to the column (they never diverge).
  if v_applies_loan and lower(v_loan_tag) <> lower(format('[loan:%s]', v_loan_id)) then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  -- ----------------------------------------------------- destination account
  if v_kind = 'transfer' then
    select * into v_dest from public.bank_accounts where id = v_dest_id;
    if not found then
      raise exception using errcode = 'HF404', message = 'destination_account_not_found';
    end if;
    if v_dest.family_id is distinct from p_family_id then
      raise exception using errcode = 'HF400', message = 'destination_account_wrong_family';
    end if;
  end if;

  -- T407: no legacy mirror in public.accounts and no legacy columns (account_id, user_id, category).

  -- ---------------------------------------------------------------- normal
  if v_kind = 'normal' then
    insert into public.transactions (
      family_id, bank_account_id, created_by, assigned_to,
      amount, type, category_id, description, date,
      loan_id
    ) values (
      p_family_id, v_source_id, p_user_id, v_assigned_to,
      v_amount, v_type::public.transaction_kind, v_category_id,
      case when v_applies_loan then concat_ws(' ', v_tagged_description, v_loan_tag) else v_tagged_description end,
      v_date,
      case when v_applies_loan then v_loan_id end
    )
    returning * into v_row;

    perform public.apply_account_balance_delta_v1(
      v_source_id,
      case when v_type = 'income' then v_amount else -v_amount end
    );

    if v_applies_loan then
      perform public.apply_loan_remaining_delta_v1(v_loan_id, -v_amount);
    end if;

    return jsonb_build_object(
      'transaction', jsonb_build_object(
        'id', v_row.id,
        'family_id', v_row.family_id,
        'bank_account_id', v_row.bank_account_id,
        'assigned_to', v_row.assigned_to,
        'amount', v_row.amount,
        'type', v_row.type,
        'category_id', v_row.category_id,
        'description', v_row.description,
        'date', v_row.date,
        'created_at', v_row.created_at
      )
    );
  end if;

  -- -------------------------------------------------------------- transfer
  -- The transfers row keeps the plain description (no member tags), as before.
  insert into public.transfers (
    id, family_id, source_account_id, dest_account_id, amount, created_by, description, date
  ) values (
    v_transfer_id, p_family_id, v_source_id, v_dest_id, v_amount, p_user_id, v_plain_description, v_date
  );

  insert into public.transactions (
    family_id, bank_account_id, created_by, assigned_to,
    amount, type, category_id, description, date,
    transfer_id, transfer_side
  ) values (
    p_family_id, v_source_id, p_user_id, v_assigned_to,
    v_amount, 'transfer'::public.transaction_kind, v_category_id,
    concat_ws(' ',
      coalesce(v_tagged_description,
               nullif(regexp_replace('Transfer to ' || coalesce(v_dest.name, ''), '^\s+|\s+$', '', 'g'), '')),
      v_source_tag),
    v_date,
    v_transfer_id, 'source'
  )
  returning * into v_row;

  v_source_row := jsonb_build_object(
    'id', v_row.id,
    'family_id', v_row.family_id,
    'bank_account_id', v_row.bank_account_id,
    'assigned_to', v_row.assigned_to,
    'amount', v_row.amount,
    'type', v_row.type,
    'category_id', v_row.category_id,
    'description', v_row.description,
    'date', v_row.date,
    'created_at', v_row.created_at
  );

  insert into public.transactions (
    family_id, bank_account_id, created_by, assigned_to,
    amount, type, category_id, description, date,
    transfer_id, transfer_side
  ) values (
    p_family_id, v_dest_id, p_user_id, v_assigned_to,
    v_amount, 'transfer'::public.transaction_kind, v_category_id,
    concat_ws(' ',
      coalesce(v_tagged_description,
               nullif(regexp_replace('Transfer from ' || coalesce(v_source.name, ''), '^\s+|\s+$', '', 'g'), '')),
      v_dest_tag),
    v_date,
    v_transfer_id, 'dest'
  )
  returning * into v_row;

  v_dest_row := jsonb_build_object(
    'id', v_row.id,
    'family_id', v_row.family_id,
    'bank_account_id', v_row.bank_account_id,
    'assigned_to', v_row.assigned_to,
    'amount', v_row.amount,
    'type', v_row.type,
    'category_id', v_row.category_id,
    'description', v_row.description,
    'date', v_row.date,
    'created_at', v_row.created_at
  );

  perform public.apply_account_balance_delta_v1(v_source_id, -v_amount);
  perform public.apply_account_balance_delta_v1(v_dest_id, v_amount);

  -- Source row first (the old route sorted the source account first).
  return jsonb_build_object(
    'transaction', v_source_row,
    'transactions', jsonb_build_array(v_source_row, v_dest_row),
    'transfer_id', v_transfer_id
  );
end;
$function$;

revoke all on function public.create_transaction_v1(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.create_transaction_v1(uuid, uuid, jsonb) to service_role;

-- ============================================================================ update_transaction_v1 (21c)
create or replace function public.update_transaction_v1(
  p_user_id uuid,
  p_family_id uuid,
  p_transaction_id uuid,
  p_patch jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  c_uuid_re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  c_transfer_tag_re constant text := '\[transfer:([0-9a-fA-F-]{36})(?::(source|dest))?\]';
  c_row_columns constant text[] := array[
    'id', 'family_id', 'bank_account_id', 'assigned_to', 'amount', 'type',
    'category_id', 'description', 'date', 'created_at'
  ];

  v_kind text;
  v_expected jsonb;
  v_type text;
  v_tx public.transactions%rowtype;
  v_tx_kind text;
  v_old_amount numeric;
  v_amount numeric;
  v_date date;
  v_account_id uuid;
  v_account public.bank_accounts%rowtype;
  v_lock_id uuid;
  v_old_impact numeric;
  v_new_impact numeric;
  v_row public.transactions%rowtype;
  v_row_json jsonb;

  -- members
  v_assigned_to uuid;
  v_member_id uuid;
  v_member_kind text;

  -- goal movement
  v_goal_tag text;
  v_rec_id text;
  v_rec_date text;
  v_rec_tag text;
  v_goal_move text;
  v_goal_id uuid;
  v_goal public.goals%rowtype;
  v_goal_account_id uuid;
  v_goal_account_family uuid;
  v_goal_next numeric;
  v_goal_name text;
  v_description text;

  -- transfer
  v_transfer public.transfers%rowtype;
  v_transfer_found boolean := false;
  v_transfer_id uuid;
  v_transfer_tag text;
  v_tx_side text;
  v_edited_side text;
  v_source_id uuid;
  v_dest_id uuid;
  v_source public.bank_accounts%rowtype;
  v_dest public.bank_accounts%rowtype;
  v_link_pattern text;
  v_source_txn_id uuid;
  v_dest_txn_id uuid;
  v_tagged text;
  v_source_tag text;
  v_dest_tag text;
  v_source_row jsonb;
  v_dest_row jsonb;

  -- normal
  v_category_id uuid;
  v_category_family uuid;
  v_category_name text;
  v_affects_loan boolean := false;
  v_old_category_affects boolean := false;
  v_loan_text text;
  v_loan_id uuid;
  v_loan_tag text;
  v_loan_family uuid;
  v_next_loan_id uuid;
  v_old_loan_tag text;
  v_old_loan_id uuid;
  v_old_loan_affects boolean := false;
  v_loan_delta numeric;

begin
  -- ---------------------------------------------------------------- payload
  if p_user_id is null or p_family_id is null or p_transaction_id is null
     or p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  v_kind := p_patch ->> 'kind';
  v_expected := p_patch -> 'expected';
  if v_kind is null or v_kind not in ('goal_move', 'transfer', 'normal')
     or v_expected is null or jsonb_typeof(v_expected) <> 'object' then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;
  if p_patch ? 'member_ids' and jsonb_typeof(p_patch -> 'member_ids') not in ('array', 'null') then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  -- ------------------------------------------------------- locks (see order above)
  if v_kind = 'transfer' then
    v_transfer_id := nullif(p_patch ->> 'transfer_id', '')::uuid;
    if v_transfer_id is null then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;
    select * into v_transfer from public.transfers where id = v_transfer_id for update;
    v_transfer_found := found;
  end if;

  select * into v_tx from public.transactions where id = p_transaction_id for update;
  if not found or v_tx.family_id is distinct from p_family_id then
    raise exception using errcode = 'HF404', message = 'transaction_not_found';
  end if;

  -- ------------------------------------------------------------- membership
  if not exists (
    select 1
      from public.family_members fm
     where fm.family_id = p_family_id
       and fm.user_id = p_user_id
  ) then
    raise exception using errcode = 'HF403', message = 'not_family_member';
  end if;

  -- ------------------------------------------- the row the TypeScript side read
  if v_tx.bank_account_id is distinct from nullif(v_expected ->> 'bank_account_id', '')::uuid
     or v_tx.amount is distinct from nullif(v_expected ->> 'amount', '')::numeric
     or v_tx.type::text is distinct from (v_expected ->> 'type')
     or v_tx.description is distinct from (v_expected ->> 'description')
     or v_tx.assigned_to is distinct from nullif(v_expected ->> 'assigned_to', '')::uuid
     or v_tx.category_id is distinct from nullif(v_expected ->> 'category_id', '')::uuid
     or v_tx.date is distinct from nullif(v_expected ->> 'date', '')::date then
    raise exception using errcode = 'HF409', message = 'transaction_changed';
  end if;

  -- Same classification as normalizeType in the route: anything else counts as expense.
  v_tx_kind := case
    when v_tx.type::text = 'income' then 'income'
    when v_tx.type::text in ('transfer', 'transfer_in', 'transfer_out') then 'transfer'
    else 'expense'
  end;
  v_old_amount := coalesce(v_tx.amount, 0);

  -- Same tag patterns as src/lib/goal-moves.ts (first match wins, as String.match).
  -- T403: the COLUMN first, the tag when the column is NULL (rows not yet backfilled).
  v_goal_tag := coalesce(v_tx.goal_id::text, (regexp_match(v_tx.description, '\[goal:([0-9a-fA-F-]{36})\]'))[1]);
  v_goal_move := coalesce(v_tx.goal_move_type, (regexp_match(v_tx.description, '\[goal-move:(allocate|release|spend)\]'))[1]);
  -- T403: recurring link, column first. It is kept (column AND tag) by every branch that rewrites
  -- the description: a recurring occurrence stays linked to its rule after an edit.
  v_rec_id := coalesce(v_tx.recurring_id::text,
    (regexp_match(v_tx.description, '\[recurring:([0-9a-fA-F-]{36}):\d{4}-\d{2}-\d{2}\]'))[1]);
  v_rec_date := coalesce(v_tx.recurring_occurrence_date::text,
    (regexp_match(v_tx.description, '\[recurring:[0-9a-fA-F-]{36}:(\d{4}-\d{2}-\d{2})\]'))[1]);
  v_rec_tag := case when v_rec_id is not null and v_rec_date is not null
                    then '[recurring:' || v_rec_id || ':' || v_rec_date || ']' end;
  if (v_goal_tag is not null and v_goal_move is not null) <> (v_kind = 'goal_move') then
    raise exception using errcode = 'HF409', message = 'transaction_changed';
  end if;

  -- =========================================== phase 1: checks and locks per branch

  if v_kind = 'goal_move' then
    -- ------------------------------------------------------------ goal movement
    if v_goal_move = 'spend' then
      raise exception using errcode = 'HF400', message = 'goal_spend_not_editable';
    end if;
    if v_goal_tag !~ c_uuid_re then
      raise exception using errcode = 'HF404', message = 'goal_not_found';
    end if;
    v_goal_id := v_goal_tag::uuid;
    -- Tags are built in TypeScript; they must be the ones of the locked row.
    if (p_patch ->> 'goal_tags') is distinct from format('[goal:%s] [goal-move:%s]', v_goal_tag, v_goal_move) then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;

    v_amount := nullif(p_patch ->> 'amount', '')::numeric;
    v_account_id := nullif(p_patch ->> 'bank_account_id', '')::uuid;
    v_date := nullif(p_patch ->> 'date', '')::date;
    if v_account_id is null or v_date is null then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;

    select * into v_goal from public.goals where id = v_goal_id for update;
    if not found then
      raise exception using errcode = 'HF404', message = 'goal_not_found';
    end if;
    -- goals has no family_id: resolve it through the goal's account (goalAccountId in TS).
    v_goal_account_id := coalesce(v_goal.bank_account_id, nullif(to_jsonb(v_goal) ->> 'account_id', '')::uuid);
    if v_goal_account_id is not null then
      select ba.family_id into v_goal_account_family
        from public.bank_accounts ba
       where ba.id = v_goal_account_id;
    end if;
    if v_goal_account_family is null or v_goal_account_family is distinct from p_family_id then
      raise exception using errcode = 'HF404', message = 'goal_not_found';
    end if;

    -- The old route: `if (!nextAmount)` (only reachable with a stored amount of 0 / null).
    if v_amount is null or v_amount <= 0 then
      raise exception using errcode = 'HF400', message = 'goal_amount_required';
    end if;

  elsif v_kind = 'transfer' then
    -- ----------------------------------------------------------------- transfer
    if not v_transfer_found then
      raise exception using errcode = 'HF404', message = 'transfer_not_found';
    end if;
    if v_transfer.family_id is distinct from v_tx.family_id then
      raise exception using errcode = 'HF400', message = 'transfer_wrong_family';
    end if;

  end if;

  if v_kind in ('transfer', 'normal') then
    -- ------------------------------------------- members (same order as before)
    v_type := p_patch ->> 'type';
    v_assigned_to := nullif(p_patch ->> 'assigned_to', '')::uuid;
    v_amount := nullif(p_patch ->> 'amount', '')::numeric;
    if v_type is null or v_type not in ('income', 'expense', 'transfer')
       or (v_kind = 'transfer') <> (v_type = 'transfer')
       or v_amount is null or v_amount < 0 then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;

    if v_type = 'expense' and v_assigned_to is null then
      raise exception using errcode = 'HF400', message = 'expense_requires_member';
    end if;

    if v_assigned_to is not null then
      select fm.kind::text into v_member_kind
        from public.family_members fm
       where fm.id = v_assigned_to
         and fm.family_id = p_family_id;
      if not found then
        raise exception using errcode = 'HF400', message = 'assigned_member_not_in_family';
      end if;
      if coalesce(v_member_kind, 'human') = 'system' then
        raise exception using errcode = 'HF400', message = 'assigned_member_is_system';
      end if;
    end if;

    for v_member_id in
      select m.value::uuid
        from jsonb_array_elements_text(
               case when jsonb_typeof(p_patch -> 'member_ids') = 'array' then p_patch -> 'member_ids' else '[]'::jsonb end
             ) with ordinality as m(value, ord)
       order by m.ord
    loop
      select fm.kind::text into v_member_kind
        from public.family_members fm
       where fm.id = v_member_id
         and fm.family_id = p_family_id;
      if not found then
        raise exception using errcode = 'HF400', message = 'assigned_member_not_in_family';
      end if;
      if coalesce(v_member_kind, 'human') = 'system' then
        raise exception using errcode = 'HF400', message = 'assigned_member_is_system';
      end if;
    end loop;

    if (v_kind = 'transfer') <> (v_tx_kind = 'transfer') then
      raise exception using errcode = 'HF400', message = 'transfer_type_change';
    end if;
  end if;

  if v_kind = 'transfer' then
    -- p_patch.transfer_id must be the transfer the route would pick for this row (as SQL 18):
    -- the tagged id, or (untagged legacy row) a transfer matching findLegacyTransfer's filter.
    -- T403: column first, tag as fallback.
    v_transfer_tag := coalesce(v_tx.transfer_id::text, (regexp_match(v_tx.description, c_transfer_tag_re))[1]);
    v_tx_side := coalesce(v_tx.transfer_side, (regexp_match(v_tx.description, c_transfer_tag_re))[2]);
    if v_transfer_tag is not null then
      -- Nested IFs: OR does not guarantee evaluation order, so never cast before the regex check.
      if v_transfer_tag !~ c_uuid_re then
        raise exception using errcode = 'HF400', message = 'transfer_mismatch';
      end if;
      if v_transfer_tag::uuid <> v_transfer.id then
        raise exception using errcode = 'HF400', message = 'transfer_mismatch';
      end if;
    elsif v_transfer.source_account_id is distinct from v_tx.bank_account_id
       or v_transfer.amount is distinct from v_tx.amount
       or v_transfer.date is distinct from v_tx.date then
      raise exception using errcode = 'HF400', message = 'transfer_mismatch';
    end if;
    -- The new accounts were computed in TypeScript from these ones.
    if v_transfer.source_account_id is distinct from nullif(p_patch ->> 'expected_source_account_id', '')::uuid
       or v_transfer.dest_account_id is distinct from nullif(p_patch ->> 'expected_dest_account_id', '')::uuid then
      raise exception using errcode = 'HF400', message = 'transfer_mismatch';
    end if;

    v_source_id := nullif(p_patch ->> 'source_account_id', '')::uuid;
    v_dest_id := nullif(p_patch ->> 'dest_account_id', '')::uuid;
    v_date := nullif(p_patch ->> 'date', '')::date;
    v_tagged := nullif(p_patch ->> 'tagged_description', '');
    v_source_tag := p_patch ->> 'transfer_source_tag';
    v_dest_tag := p_patch ->> 'transfer_dest_tag';
    if v_source_id is null or v_date is null
       or v_source_tag is distinct from format('[transfer:%s:source]', v_transfer.id)
       or v_dest_tag is distinct from format('[transfer:%s:dest]', v_transfer.id) then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;
    if v_dest_id is null then
      raise exception using errcode = 'HF400', message = 'transfer_destination_required';
    end if;
    if v_source_id = v_dest_id then
      raise exception using errcode = 'HF400', message = 'transfer_same_account';
    end if;

    for v_lock_id in
      select distinct x.id
        from unnest(array[v_transfer.source_account_id, v_transfer.dest_account_id, v_source_id, v_dest_id]) as x(id)
       where x.id is not null
       order by x.id
    loop
      perform 1 from public.bank_accounts ba where ba.id = v_lock_id for update;
    end loop;

    select * into v_source from public.bank_accounts where id = v_source_id;
    if not found then
      raise exception using errcode = 'HF404', message = 'source_account_not_found';
    end if;
    select * into v_dest from public.bank_accounts where id = v_dest_id;
    if not found then
      raise exception using errcode = 'HF404', message = 'destination_account_not_found';
    end if;
    if v_source.family_id is distinct from p_family_id or v_dest.family_id is distinct from p_family_id then
      raise exception using errcode = 'HF400', message = 'transfer_accounts_wrong_family';
    end if;
    if not exists (select 1 from public.bank_accounts ba where ba.id = v_transfer.source_account_id)
       or not exists (select 1 from public.bank_accounts ba where ba.id = v_transfer.dest_account_id) then
      raise exception using errcode = 'HF404', message = 'old_account_not_found';
    end if;

  else
    -- ------------------------------------------------- goal movement / normal
    if v_kind = 'normal' then
      v_account_id := nullif(p_patch ->> 'bank_account_id', '')::uuid;
      v_category_id := nullif(p_patch ->> 'category_id', '')::uuid;
      v_loan_text := nullif(p_patch ->> 'loan_id', '');
      v_loan_id := v_loan_text::uuid;
      v_loan_tag := nullif(p_patch ->> 'loan_tag', '');
      v_date := nullif(p_patch ->> 'date', '')::date; -- null keeps the stored date
      v_tagged := nullif(p_patch ->> 'tagged_description', '');
      if v_account_id is null then
        raise exception using errcode = 'HF400', message = 'invalid_payload';
      end if;

      -- Old category: only for affects_loan; a missing one counts as false (errors were ignored).
      if v_tx.category_id is not null then
        select coalesce(c.affects_loan, false) into v_old_category_affects
          from public.categories c
         where c.id = v_tx.category_id;
        v_old_category_affects := coalesce(v_old_category_affects, false);
      end if;

      -- New category (validated even when unchanged, as before).
      if v_category_id is not null then
        select c.family_id, c.name, coalesce(c.affects_loan, false)
          into v_category_family, v_category_name, v_affects_loan
          from public.categories c
         where c.id = v_category_id;
        if not found then
          raise exception using errcode = 'HF404', message = 'category_not_found';
        end if;
        if v_category_family is distinct from p_family_id then
          raise exception using errcode = 'HF400', message = 'category_wrong_family';
        end if;
      end if;
    end if;

    for v_lock_id in
      select distinct x.id
        from unnest(array[v_tx.bank_account_id, v_account_id]) as x(id)
       where x.id is not null
       order by x.id
    loop
      perform 1 from public.bank_accounts ba where ba.id = v_lock_id for update;
    end loop;

    select * into v_account from public.bank_accounts where id = v_account_id;
    if not found then
      raise exception using errcode = 'HF404', message = 'account_not_found';
    end if;
    if v_account.family_id is distinct from p_family_id then
      raise exception using errcode = 'HF400', message = 'account_wrong_family';
    end if;
    if not exists (select 1 from public.bank_accounts ba where ba.id = v_tx.bank_account_id) then
      raise exception using errcode = 'HF404', message = 'old_account_not_found';
    end if;

    if v_kind = 'goal_move' then
      v_goal_next := coalesce(v_goal.current_amount, 0)
                     + case when v_goal_move = 'allocate' then v_amount - v_old_amount else v_old_amount - v_amount end;
      if v_goal_next < 0 then
        raise exception using errcode = 'HF400', message = 'goal_insufficient_funds';
      end if;
    else
      if v_type = 'expense' and v_affects_loan and v_loan_id is null then
        raise exception using errcode = 'HF400', message = 'loan_required';
      end if;

      -- [loan:<id>] of the old row (same regex as extractLoanId).
      v_old_loan_tag := coalesce(v_tx.loan_id::text, (regexp_match(v_tx.description, '\[loan:([0-9a-fA-F-]{36})\]'))[1]);
      if v_old_loan_tag ~ c_uuid_re then
        v_old_loan_id := v_old_loan_tag::uuid;
      end if;
      v_old_loan_affects := v_tx_kind = 'expense' and v_old_category_affects and v_old_loan_id is not null;
      v_next_loan_id := case when v_type = 'expense' and v_affects_loan then v_loan_id end;

      for v_lock_id in
        select distinct x.id
          from unnest(array[case when v_old_loan_affects then v_old_loan_id end, v_next_loan_id]) as x(id)
         where x.id is not null
         order by x.id
      loop
        perform 1 from public.loans l where l.id = v_lock_id for update;
      end loop;

      -- Requested loan: validated even when it will not be applied (as before).
      if v_loan_id is not null then
        select l.family_id into v_loan_family from public.loans l where l.id = v_loan_id;
        if not found then
          raise exception using errcode = 'HF404', message = 'loan_not_found';
        end if;
        if v_loan_family is distinct from p_family_id then
          raise exception using errcode = 'HF400', message = 'loan_wrong_family';
        end if;
      end if;
      if v_next_loan_id is not null and v_loan_tag is distinct from format('[loan:%s]', v_loan_text) then
        raise exception using errcode = 'HF400', message = 'invalid_payload';
      end if;

      -- Old loan: only reverted when it still exists in this family (see header).
      if v_old_loan_affects then
        select l.family_id into v_loan_family from public.loans l where l.id = v_old_loan_id;
        if not found or v_loan_family is distinct from p_family_id then
          v_old_loan_affects := false;
        end if;
      end if;
    end if;
  end if;

  -- ======================== phase 2 (T407): removed — no legacy mirror in public.accounts.
  -- T407: the legacy columns (account_id, user_id, category) are no longer written. An UPDATE that
  -- used to set them now sets them to NULL, so a row never keeps a stale legacy account (its FK
  -- cascades on delete of that bank account) or a stale category text.

  -- ================================================================ phase 3: writes

  if v_kind = 'goal_move' then
    -- withGoalMoveTags(visible || fallback): TypeScript sends the visible part already without goal
    -- tags and with collapsed spaces; the fallback needs the goal name.
    v_description := nullif(p_patch ->> 'description', '');
    if v_description is null then
      v_goal_name := coalesce(nullif(regexp_replace(coalesce(v_goal.name, ''), '^\s+|\s+$', '', 'g'), ''), 'Goal');
      v_description := regexp_replace(
        case when v_goal_move = 'allocate' then 'Transferência para goal: ' else 'Transferência do goal: ' end
          || v_goal_name,
        '\s+', ' ', 'g');
    end if;
    v_description := concat_ws(' ', v_description, p_patch ->> 'goal_tags', v_rec_tag);

    update public.transactions
       set bank_account_id = v_account_id,
           account_id = null,  -- T407
           amount = v_amount,
           description = v_description,
           date = v_date,
           -- T402: same ids as the goal tags kept in the description.
           goal_id = v_goal_id,
           goal_move_type = v_goal_move
     where id = v_tx.id
     returning * into v_row;

    v_old_impact := case when v_goal_move = 'release' then v_old_amount else -v_old_amount end;
    v_new_impact := case when v_goal_move = 'release' then v_amount else -v_amount end;
    if v_tx.bank_account_id = v_account_id then
      if v_new_impact - v_old_impact <> 0 then
        perform public.apply_account_balance_delta_v1(v_account_id, v_new_impact - v_old_impact);
      end if;
    else
      if v_old_impact <> 0 then
        perform public.apply_account_balance_delta_v1(v_tx.bank_account_id, -v_old_impact);
      end if;
      if v_new_impact <> 0 then
        perform public.apply_account_balance_delta_v1(v_account_id, v_new_impact);
      end if;
    end if;

    -- The goal follows the movement's account, as before.
    update public.goals
       set current_amount = v_goal_next,
           bank_account_id = v_account_id
     where id = v_goal_id;

    select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_row_json
      from jsonb_each(to_jsonb(v_row)) as e
     where e.key = any(c_row_columns);
    return jsonb_build_object('transaction', v_row_json);
  end if;

  if v_kind = 'transfer' then
    -- Linked rows (getLinkedTransferTransactions: ilike '%[transfer:<id>%'), chosen as before:
    -- by the side of their (first) transfer tag, else by the OLD transfer accounts; with none,
    -- the edited row is the source. Ties: oldest first.
    v_link_pattern := '%[transfer:' || v_transfer.id::text || '%';
    select t.id into v_source_txn_id
      from public.transactions t
     where t.family_id = v_tx.family_id
       and (t.transfer_id = v_transfer.id or (t.transfer_id is null and t.description ilike v_link_pattern))
       and coalesce(t.transfer_side, (regexp_match(t.description, c_transfer_tag_re))[2]) = 'source'
     order by t.created_at, t.id
     limit 1;
    select t.id into v_dest_txn_id
      from public.transactions t
     where t.family_id = v_tx.family_id
       and (t.transfer_id = v_transfer.id or (t.transfer_id is null and t.description ilike v_link_pattern))
       and coalesce(t.transfer_side, (regexp_match(t.description, c_transfer_tag_re))[2]) = 'dest'
     order by t.created_at, t.id
     limit 1;
    if v_source_txn_id is null then
      select t.id into v_source_txn_id
        from public.transactions t
       where t.family_id = v_tx.family_id
         and (t.transfer_id = v_transfer.id or (t.transfer_id is null and t.description ilike v_link_pattern))
         and t.bank_account_id = v_transfer.source_account_id
       order by t.created_at, t.id
       limit 1;
    end if;
    if v_dest_txn_id is null then
      select t.id into v_dest_txn_id
        from public.transactions t
       where t.family_id = v_tx.family_id
         and (t.transfer_id = v_transfer.id or (t.transfer_id is null and t.description ilike v_link_pattern))
         and t.id is distinct from v_source_txn_id
         and t.bank_account_id = v_transfer.dest_account_id
       order by t.created_at, t.id
       limit 1;
    end if;
    if v_source_txn_id is null and v_dest_txn_id is null then
      v_source_txn_id := v_tx.id;
    end if;
    v_edited_side := coalesce(
      v_tx_side,
      case when v_tx.bank_account_id = v_transfer.dest_account_id then 'dest' else 'source' end
    );

    -- Balances: undo the old transfer, apply the new one (old amount = transfers.amount; null = 0).
    v_old_amount := coalesce(v_transfer.amount, 0);
    if v_old_amount <> 0 then
      perform public.apply_account_balance_delta_v1(v_transfer.source_account_id, v_old_amount);
      perform public.apply_account_balance_delta_v1(v_transfer.dest_account_id, -v_old_amount);
    end if;
    if v_amount <> 0 then
      perform public.apply_account_balance_delta_v1(v_source_id, -v_amount);
      perform public.apply_account_balance_delta_v1(v_dest_id, v_amount);
    end if;

    -- The PATCH stored the description WITH the [members:] tag here (unlike POST); kept.
    update public.transfers
       set source_account_id = v_source_id,
           dest_account_id = v_dest_id,
           amount = v_amount,
           date = v_date,
           description = v_tagged
     where id = v_transfer.id;

    delete from public.transactions t
     where t.family_id = v_tx.family_id
       and (t.transfer_id = v_transfer.id or (t.transfer_id is null and t.description ilike v_link_pattern))
       and t.id is distinct from v_source_txn_id
       and t.id is distinct from v_dest_txn_id;

    -- Source side.
    v_description := concat_ws(' ',
      coalesce(v_tagged, nullif(regexp_replace('Transfer to ' || coalesce(v_dest.name, ''), '^\s+|\s+$', '', 'g'), '')),
      v_source_tag);
    if v_source_txn_id is not null then
      update public.transactions
         set family_id = v_tx.family_id,
             created_by = p_user_id,
             user_id = null,  -- T407
             assigned_to = v_assigned_to,
             amount = v_amount,
             type = 'transfer'::public.transaction_kind,
             category_id = null,
             category = null,  -- T407
             date = v_date,
             bank_account_id = v_source_id,
             account_id = null,  -- T407
             description = v_description,
             transfer_id = v_transfer.id,
             transfer_side = 'source'
       where id = v_source_txn_id
       returning * into v_row;
      if not found then
        raise exception using errcode = 'HF409', message = 'transaction_changed';
      end if;
    else
      insert into public.transactions (
        family_id, bank_account_id, created_by, assigned_to,
        amount, type, category_id, description, date,
        transfer_id, transfer_side
      ) values (
        v_tx.family_id, v_source_id, p_user_id, v_assigned_to,
        v_amount, 'transfer'::public.transaction_kind, null, v_description, v_date,
        v_transfer.id, 'source'
      )
      returning * into v_row;
    end if;
    select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_source_row
      from jsonb_each(to_jsonb(v_row)) as e
     where e.key = any(c_row_columns);

    -- Destination side.
    v_description := concat_ws(' ',
      coalesce(v_tagged, nullif(regexp_replace('Transfer from ' || coalesce(v_source.name, ''), '^\s+|\s+$', '', 'g'), '')),
      v_dest_tag);
    if v_dest_txn_id is not null then
      update public.transactions
         set family_id = v_tx.family_id,
             created_by = p_user_id,
             user_id = null,  -- T407
             assigned_to = v_assigned_to,
             amount = v_amount,
             type = 'transfer'::public.transaction_kind,
             category_id = null,
             category = null,  -- T407
             date = v_date,
             bank_account_id = v_dest_id,
             account_id = null,  -- T407
             description = v_description,
             transfer_id = v_transfer.id,
             transfer_side = 'dest'
       where id = v_dest_txn_id
       returning * into v_row;
      if not found then
        raise exception using errcode = 'HF409', message = 'transaction_changed';
      end if;
    else
      insert into public.transactions (
        family_id, bank_account_id, created_by, assigned_to,
        amount, type, category_id, description, date,
        transfer_id, transfer_side
      ) values (
        v_tx.family_id, v_dest_id, p_user_id, v_assigned_to,
        v_amount, 'transfer'::public.transaction_kind, null, v_description, v_date,
        v_transfer.id, 'dest'
      )
      returning * into v_row;
    end if;
    select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_dest_row
      from jsonb_each(to_jsonb(v_row)) as e
     where e.key = any(c_row_columns);

    return jsonb_build_object(
      'transaction', case
        when (v_source_row ->> 'id')::uuid = v_tx.id then v_source_row
        when (v_dest_row ->> 'id')::uuid = v_tx.id then v_dest_row
        when v_edited_side = 'dest' then v_dest_row
        else v_source_row
      end,
      'transactions', jsonb_build_array(v_source_row, v_dest_row),
      'transfer_id', v_transfer.id
    );
  end if;

  -- ------------------------------------------------------------------- normal
  update public.transactions t
     set bank_account_id = v_account_id,
         account_id = null,  -- T407
         assigned_to = v_assigned_to,
         amount = v_amount,
         type = v_type::public.transaction_kind,
         category_id = v_category_id,
         category = null,  -- T407
         description = case
           when v_next_loan_id is not null then concat_ws(' ', v_tagged, v_loan_tag, v_rec_tag)
           else concat_ws(' ', v_tagged, v_rec_tag)
         end,
         date = coalesce(v_date, t.date),
         -- T402: follows the [loan:] tag written above (column and tag never diverge). The other
         -- metadata columns are kept as they are.
         loan_id = v_next_loan_id,
         -- T403: the normal branch drops the [goal:]/[goal-move:] tags it does not rewrite (as it
         -- always did), so the goal columns are cleared too: column and tag stay coherent and the
         -- visible behaviour is unchanged (an edited row no longer shows its goal). recurring_id /
         -- recurring_occurrence_date are kept AND their tag is written back (v_rec_tag above).
         goal_id = null,
         goal_move_type = null
   where t.id = v_tx.id
   returning * into v_row;

  v_old_impact := case v_tx_kind when 'income' then v_old_amount when 'expense' then -v_old_amount else 0 end;
  v_new_impact := case when v_type = 'income' then v_amount else -v_amount end;
  if v_tx.bank_account_id = v_account_id then
    if v_new_impact - v_old_impact <> 0 then
      perform public.apply_account_balance_delta_v1(v_account_id, v_new_impact - v_old_impact);
    end if;
  else
    if v_old_impact <> 0 then
      perform public.apply_account_balance_delta_v1(v_tx.bank_account_id, -v_old_impact);
    end if;
    if v_new_impact <> 0 then
      perform public.apply_account_balance_delta_v1(v_account_id, v_new_impact);
    end if;
  end if;

  -- Loans: same loan id before and after (compared as text, like the old route) → one combined
  -- delta (remaining_amount is clamped at 0, so the order of two deltas could change the result).
  if v_old_loan_tag is not null and v_next_loan_id is not null and v_old_loan_tag = v_loan_text then
    v_loan_delta := case when v_old_loan_affects then v_old_amount else 0 end - v_amount;
    if v_loan_delta <> 0 then
      perform public.apply_loan_remaining_delta_v1(v_next_loan_id, v_loan_delta);
    end if;
  else
    if v_old_loan_affects and v_old_amount <> 0 then
      perform public.apply_loan_remaining_delta_v1(v_old_loan_id, v_old_amount);
    end if;
    if v_next_loan_id is not null and v_amount <> 0 then
      perform public.apply_loan_remaining_delta_v1(v_next_loan_id, -v_amount);
    end if;
  end if;

  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_row_json
    from jsonb_each(to_jsonb(v_row)) as e
   where e.key = any(c_row_columns);
  return jsonb_build_object('transaction', v_row_json);
end;
$function$;

revoke all on function public.update_transaction_v1(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.update_transaction_v1(uuid, uuid, uuid, jsonb) to service_role;

-- ============================================================================ record_loan_payment_v1 (20)
create or replace function public.record_loan_payment_v1(
  p_user_id uuid,
  p_family_id uuid,
  p_loan_id uuid,
  p_account_id uuid,
  p_category_id uuid,
  p_amount numeric,
  p_date date,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_amount numeric;
  v_account public.bank_accounts%rowtype;
  v_loan_family uuid;
  v_remaining numeric;
  v_category_family uuid;
  v_category_name text;
  v_transaction_id uuid;
  v_payment public.loan_payments%rowtype;
  v_new_remaining numeric;
begin
  -- ---------------------------------------------------------------- payload
  if p_user_id is null or p_family_id is null or p_loan_id is null
     or p_amount is null or p_date is null then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;
  -- loan_payments.amount is numeric(14,2): compare and store the same rounded value.
  v_amount := round(p_amount, 2);
  if v_amount <= 0 then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  -- ------------------------------------------------------------- membership
  if not exists (
    select 1
      from public.family_members fm
     where fm.family_id = p_family_id
       and fm.user_id = p_user_id
  ) then
    raise exception using errcode = 'HF403', message = 'not_family_member';
  end if;

  -- ---------------------------------------------- locks: account, then loan
  if p_account_id is not null then
    select * into v_account from public.bank_accounts where id = p_account_id for update;
    if not found then
      raise exception using errcode = 'HF404', message = 'account_not_found';
    end if;
    if v_account.family_id is distinct from p_family_id then
      raise exception using errcode = 'HF400', message = 'account_wrong_family';
    end if;
  end if;

  select l.family_id, coalesce(l.remaining_amount, l.total_amount, 0)
    into v_loan_family, v_remaining
    from public.loans l
   where l.id = p_loan_id
   for update;
  if not found then
    raise exception using errcode = 'HF404', message = 'loan_not_found';
  end if;
  if v_loan_family is distinct from p_family_id then
    raise exception using errcode = 'HF400', message = 'loan_wrong_family';
  end if;

  -- -------------------------------------------------------------- category
  if p_category_id is not null then
    select c.family_id, c.name
      into v_category_family, v_category_name
      from public.categories c
     where c.id = p_category_id;
    if not found then
      raise exception using errcode = 'HF404', message = 'category_not_found';
    end if;
    if v_category_family is distinct from p_family_id then
      raise exception using errcode = 'HF400', message = 'category_wrong_family';
    end if;
  end if;

  -- --------------------------------------------------- remaining (under lock)
  if v_amount > v_remaining then
    raise exception using errcode = 'HF400', message = 'amount_exceeds_remaining';
  end if;

  -- ----------------------------------------------- transaction (with account)
  if p_account_id is not null then
    -- T407: no legacy mirror in public.accounts and no legacy columns (account_id, user_id, category).
    -- Same row the old route inserted (no [loan:] tag: the payment, not the transaction,
    -- carries the remaining_amount effect).
    insert into public.transactions (
      family_id, bank_account_id, created_by, assigned_to,
      amount, type, category_id, description, date
    ) values (
      p_family_id, p_account_id, p_user_id, null,
      v_amount, 'expense', p_category_id,
      coalesce(nullif(p_note, ''), 'Loan payment'), p_date
    )
    returning id into v_transaction_id;

    perform public.apply_account_balance_delta_v1(p_account_id, -v_amount);
  end if;

  -- ---------------------------------------------------------------- payment
  insert into public.loan_payments (loan_id, amount, paid_at, transaction_id)
  values (p_loan_id, v_amount, p_date, v_transaction_id)
  returning * into v_payment;

  v_new_remaining := public.apply_loan_remaining_delta_v1(p_loan_id, -v_amount);

  return jsonb_build_object(
    'payment', jsonb_build_object(
      'id', v_payment.id,
      'loan_id', v_payment.loan_id,
      'amount', v_payment.amount,
      'paid_at', v_payment.paid_at
    ),
    'transaction_id', v_transaction_id,
    'remaining_amount', v_new_remaining
  );
end;
$function$;

revoke all on function public.record_loan_payment_v1(uuid, uuid, uuid, uuid, uuid, numeric, date, text)
  from public, anon, authenticated;
grant execute on function public.record_loan_payment_v1(uuid, uuid, uuid, uuid, uuid, numeric, date, text)
  to service_role;

-- ============================================================================ materialize_recurring_v1 (22)
create or replace function public.materialize_recurring_v1(
  p_today date default null,
  p_family_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  c_uuid text := '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
  c_max_per_rule constant integer := 5000;
  v_today date := coalesce(p_today, (now() at time zone 'Europe/Lisbon')::date);
  v_created integer := 0;

  r public.recurring_transactions%rowtype;
  v_account public.bank_accounts%rowtype;
  v_category_name text;
  v_category_type text;
  v_affects_loan boolean;
  v_type text;
  v_amount numeric;
  v_user uuid;
  v_base text;
  v_match text[];
  v_goal_id uuid;
  v_goal_move text;
  v_transfer_id uuid;
  v_transfer_side text;
  v_loan_id uuid;
  v_apply_goal boolean;
  v_apply_loan boolean;
  v_anchor integer;
  v_date date;
  v_iterations integer;
  v_marker text;
  v_new_id uuid;
begin
  for r in
    select rt.*
      from public.recurring_transactions rt
     where rt.next_execution_date <= v_today
       and (p_family_id is null or rt.family_id = p_family_id)
     order by rt.next_execution_date, rt.id
       for update skip locked
  loop
    -- ------------------------------------------------------------- rule context
    select * into v_account from public.bank_accounts where id = r.bank_account_id;
    if not found then
      raise notice 'materialize_recurring_v1: rule % skipped (bank account not found)', r.id;
      continue;
    end if;

    v_category_name := null;
    v_category_type := null;
    v_affects_loan := false;
    if r.category_id is not null then
      select c.name, c.type::text, coalesce(c.affects_loan, false)
        into v_category_name, v_category_type, v_affects_loan
        from public.categories c
       where c.id = r.category_id;
      if not found then
        raise notice 'materialize_recurring_v1: rule % skipped (category not found)', r.id;
        continue;
      end if;
    end if;
    v_type := case when v_category_type = 'income' then 'income' else 'expense' end;
    v_amount := coalesce(r.amount, 0);

    v_user := r.created_by;
    if v_user is null then
      select fm.user_id into v_user
        from public.family_members fm
       where fm.family_id = r.family_id and fm.user_id is not null and fm.role::text = 'owner'
       order by fm.created_at, fm.id
       limit 1;
      if v_user is null then
        raise notice 'materialize_recurring_v1: rule % skipped (no created_by and no family owner)', r.id;
        continue;
      end if;
    end if;

    -- buildTransactionMeta(description, { recurring }): drop a trailing [recurring:] tag, trim.
    v_base := regexp_replace(coalesce(r.description, ''), '\s*\[recurring:[0-9a-fA-F-]{36}:\d{4}-\d{2}-\d{2}\]\s*$', '');
    v_base := regexp_replace(v_base, '^\s+|\s+$', '', 'g');

    -- Columns from the tags (first match; strict UUID as SQL 21 / src/lib/tx-meta.ts).
    v_goal_id := ((regexp_match(v_base, '\[goal:(' || c_uuid || ')\]'))[1])::uuid;
    v_goal_move := (regexp_match(v_base, '\[goal-move:(allocate|release|spend)\]'))[1];
    v_match := regexp_match(v_base, '\[transfer:(' || c_uuid || ')(?::(source|dest))?\]');
    v_transfer_id := v_match[1]::uuid;
    v_transfer_side := v_match[2];
    v_loan_id := ((regexp_match(v_base, '\[loan:(' || c_uuid || ')\]'))[1])::uuid;

    -- Goal / loan deltas only for a goal / loan of the rule's family.
    v_apply_goal := v_goal_id is not null and v_amount > 0 and exists (
      select 1 from public.goals g join public.bank_accounts b on b.id = g.bank_account_id
       where g.id = v_goal_id and b.family_id = r.family_id);
    v_apply_loan := v_type = 'expense' and v_affects_loan and v_amount > 0 and v_loan_id is not null and exists (
      select 1 from public.loans l where l.id = v_loan_id and l.family_id = r.family_id);

    -- T407: no legacy mirror in public.accounts and no legacy columns (account_id, user_id, category).

    -- ------------------------------------------------------------- occurrences
    v_anchor := coalesce(r.anchor_day, extract(day from r.next_execution_date)::integer);
    v_date := r.next_execution_date;
    v_iterations := 0;

    while v_date <= v_today and v_iterations < c_max_per_rule loop
      v_iterations := v_iterations + 1;
      v_marker := format('[recurring:%s:%s]', r.id, to_char(v_date, 'YYYY-MM-DD'));

      -- Already materialized: by the columns, or (rows without backfill) by the tag on the same
      -- account/day, as the TypeScript lookup did.
      if not exists (
           select 1 from public.transactions t
            where t.recurring_id = r.id and t.recurring_occurrence_date = v_date)
         and not exists (
           select 1 from public.transactions t
            where t.family_id = r.family_id and t.bank_account_id = r.bank_account_id and t.date = v_date
              and t.recurring_id is null and strpos(lower(t.description), lower(v_marker)) > 0)
      then
        v_new_id := null;
        insert into public.transactions (
          id, family_id, bank_account_id, assigned_to,
          amount, type, category_id, description, date, created_by,
          goal_id, goal_move_type, transfer_id, transfer_side, loan_id,
          recurring_id, recurring_occurrence_date
        ) values (
          public.recurring_occurrence_id_v1(r.id, v_date, r.bank_account_id),
          r.family_id, r.bank_account_id, r.assigned_to,
          v_amount, v_type::public.transaction_kind, r.category_id,
          case when v_base = '' then v_marker else v_base || ' ' || v_marker end,
          v_date, v_user,
          v_goal_id, v_goal_move, v_transfer_id, v_transfer_side, v_loan_id,
          r.id, v_date
        )
        on conflict do nothing
        returning id into v_new_id;

        if v_new_id is not null then
          v_created := v_created + 1;
          perform public.apply_account_balance_delta_v1(
            r.bank_account_id,
            case when v_type = 'income' then v_amount else -v_amount end
          );
          if v_apply_goal then
            update public.goals
               set current_amount = coalesce(current_amount, 0) + v_amount
             where id = v_goal_id;
          end if;
          if v_apply_loan then
            perform public.apply_loan_remaining_delta_v1(v_loan_id, -v_amount);
          end if;
        end if;
      end if;

      v_date := public.recurrence_next_occurrence_v1(v_date, r.frequency, v_anchor);
    end loop;

    if v_date <= v_today then
      raise notice 'materialize_recurring_v1: rule % stopped after % occurrences at %; call again to continue',
        r.id, c_max_per_rule, v_date;
    end if;

    update public.recurring_transactions
       set next_execution_date = v_date,
           anchor_day = coalesce(anchor_day, v_anchor::smallint)
     where id = r.id;
  end loop;

  return v_created;
end;
$function$;

revoke all on function public.materialize_recurring_v1(date, uuid) from public, anon, authenticated;
grant execute on function public.materialize_recurring_v1(date, uuid) to service_role;

notify pgrst, 'reload schema';
