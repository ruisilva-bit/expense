-- SQL 21b (T402): dual write — the transaction RPCs fill the metadata columns of SQL 21 AND keep
-- writing the same tags in `description` (compatibility; reads by column are T403, tag removal T409).
--
-- Redefines with CREATE OR REPLACE (same signatures, same grants) the functions that insert or
-- rewrite tagged transactions, or reverse them:
--   * apply_goal_movement_v1 (SQL 14): goal_id = p_goal_id, goal_move_type = p_move_type and
--     loan_id = p_loan_id only when the [loan:] tag is written (affects_loan category + loan).
--   * create_transaction_v1 (SQL 17): normal → loan_id = loan only when the [loan:] tag is written
--     (expense + affects_loan); transfer → transfer_id = transfers.id and transfer_side
--     source/dest on each row. NEW check: the tags sent by TypeScript must name those same ids
--     (case-insensitive), otherwise HF400 invalid_payload — so column and tag cannot diverge.
--   * update_transaction_v1 (SQL 19): goal movement → goal_id/goal_move_type (ids of the kept
--     tags); transfer → transfer_id/transfer_side on the updated or inserted source/dest rows;
--     normal → loan_id follows the [loan:] tag it writes (NULL when the tag is dropped). Every
--     other column is kept as it is (never recalculated from the input).
--   * delete_transaction_v1 (SQL 18): the reversal branches look for the goal / move type /
--     transfer / loan in the COLUMNS first and only then in the tags (rows not yet backfilled);
--     linked transfer rows are found by transfer_id OR by the tag.
--   * delete_loan_payment_v1 (SQL 20): same column-first lookup for the [loan:] effect and the
--     goal-movement guard.
-- The columns are derived from the ids the functions already receive or read (p_goal_id,
-- p_move_type, p_loan_id, transfer id, ...), never by parsing text.
--
-- Not redefined: record_loan_payment_v1 (SQL 20) — its expense row has NO [loan:] tag (the
-- payment, not the transaction, moves remaining_amount), so loan_id stays NULL there: a loan_id
-- would make delete_transaction_v1 revert the loan a second time. apply_*_delta_v1 (SQL 16) write
-- no transactions.
--
-- The bodies are the ones of SQL 14/17/18/19/20 with only the T402 lines added (marked "T402").
-- Behaviour, error keys, lock order and descriptions are unchanged.
--
-- DEPLOY ORDER: SQL 21 (columns) → SQL 21b (this file) → the T402 application code.
-- Idempotent (CREATE OR REPLACE): safe to re-run. Re-running 14/17/18/19/20 after this file puts
-- the old bodies back, so always re-apply 21b after them.
--
-- Rollback: supabase/sql/rollback/21b_rpc_dual_write.sql (re-creates the SQL 14/17/18/19/20
-- bodies). Run it BEFORE rollback/21 (these bodies reference the columns 21 drops).

-- ============================================================================ apply_goal_movement_v1 (SQL 14)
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
  v_transaction_category text;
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
  if not exists (select 1 from public.accounts a where a.id = p_bank_account_id) then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_CONFLICT: Legacy account mirror is missing.';
  end if;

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
  v_transaction_category := coalesce(v_category_name, case when p_move_type = 'spend' then 'Goal expense' else 'Goal movement' end);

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
    account_id,
    created_by,
    user_id,
    assigned_to,
    amount,
    type,
    category_id,
    category,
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
    p_bank_account_id,
    p_user_id,
    p_user_id,
    v_assigned_to,
    p_amount_cents::numeric / 100,
    v_transaction_type::public.transaction_kind,
    p_category_id,
    v_transaction_category,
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

-- ============================================================================ create_transaction_v1 (SQL 17)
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
  v_has_accounts_table boolean;
  v_accounts_has_type boolean;
  v_mirror_id uuid;
  v_mirror_name text;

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

  -- ------------------------------------------- legacy mirror in public.accounts
  -- transactions.account_id references public.accounts(id) in the legacy schema (SQL 01).
  -- Equivalent of ensureLegacyAccountForBankAccount: no-op when the table is missing.
  v_has_accounts_table := to_regclass('public.accounts') is not null;
  if v_has_accounts_table then
    v_accounts_has_type := exists (
      select 1
        from pg_catalog.pg_attribute a
       where a.attrelid = 'public.accounts'::regclass
         and a.attname = 'type'
         and a.attnum > 0
         and not a.attisdropped
    );
    for v_mirror_id, v_mirror_name in
      select v_source.id, v_source.name
      union all
      select v_dest.id, v_dest.name where v_kind = 'transfer'
    loop
      if v_accounts_has_type then
        insert into public.accounts (id, name, type)
        values (v_mirror_id, v_mirror_name, 'personal')
        on conflict do nothing;
      else
        insert into public.accounts (id, name)
        values (v_mirror_id, v_mirror_name)
        on conflict do nothing;
      end if;
    end loop;
  end if;

  -- ---------------------------------------------------------------- normal
  if v_kind = 'normal' then
    insert into public.transactions (
      family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
      amount, type, category_id, category, description, date,
      loan_id
    ) values (
      p_family_id, v_source_id, v_source_id, p_user_id, p_user_id, v_assigned_to,
      v_amount, v_type::public.transaction_kind, v_category_id, coalesce(v_category_name, 'Other'),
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
    family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
    amount, type, category_id, category, description, date,
    transfer_id, transfer_side
  ) values (
    p_family_id, v_source_id, v_source_id, p_user_id, p_user_id, v_assigned_to,
    v_amount, 'transfer'::public.transaction_kind, v_category_id, coalesce(v_category_name, 'Transfer'),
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
    family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
    amount, type, category_id, category, description, date,
    transfer_id, transfer_side
  ) values (
    p_family_id, v_dest_id, v_dest_id, p_user_id, p_user_id, v_assigned_to,
    v_amount, 'transfer'::public.transaction_kind, v_category_id, coalesce(v_category_name, 'Transfer'),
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

-- ============================================================================ delete_transaction_v1 (SQL 18)
create or replace function public.delete_transaction_v1(
  p_user_id uuid,
  p_family_id uuid,
  p_transaction_id uuid,
  p_transfer_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  c_uuid_re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

  v_tx public.transactions%rowtype;
  v_transfer public.transfers%rowtype;
  v_transfer_found boolean := false;
  v_kind text;
  v_amount numeric;
  v_lock_id uuid;
  v_deleted_count integer := 0;

  v_goal_tag text;
  v_goal_move text;
  v_goal_id uuid;
  v_goal public.goals%rowtype;
  v_goal_account_id uuid;
  v_goal_account_family uuid;
  v_goal_next numeric;

  v_transfer_tag text;

  v_loan_tag text;
  v_loan_id uuid;
  v_loan_family uuid;
  v_affects_loan boolean;
begin
  if p_user_id is null or p_family_id is null or p_transaction_id is null then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  -- ------------------------------------------------------- locks (see order above)
  if p_transfer_id is not null then
    select * into v_transfer from public.transfers where id = p_transfer_id for update;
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

  -- Same classification as normalizeType in the route: anything else counts as expense.
  v_kind := case
    when v_tx.type::text = 'income' then 'income'
    when v_tx.type::text in ('transfer', 'transfer_in', 'transfer_out') then 'transfer'
    else 'expense'
  end;
  v_amount := coalesce(v_tx.amount, 0);

  -- T402: the columns (SQL 21) first; the tags (same patterns as src/lib/goal-moves.ts, first match
  -- wins, as String.match) only for rows the backfill did not cover.
  v_goal_tag := coalesce(v_tx.goal_id::text, (regexp_match(v_tx.description, '\[goal:([0-9a-fA-F-]{36})\]'))[1]);
  v_goal_move := coalesce(v_tx.goal_move_type, (regexp_match(v_tx.description, '\[goal-move:(allocate|release|spend)\]'))[1]);

  -- ============================================================ goal movement
  if v_goal_tag is not null and v_goal_move is not null then
    if p_transfer_id is not null then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;
    if v_goal_move = 'spend' then
      raise exception using errcode = 'HF400', message = 'goal_spend_not_deletable';
    end if;
    if v_goal_tag !~ c_uuid_re then
      raise exception using errcode = 'HF404', message = 'goal_not_found';
    end if;
    v_goal_id := v_goal_tag::uuid;

    select * into v_goal from public.goals where id = v_goal_id for update;
    if not found then
      raise exception using errcode = 'HF404', message = 'goal_not_found';
    end if;

    perform 1 from public.bank_accounts ba where ba.id = v_tx.bank_account_id for update;
    if not found then
      raise exception using errcode = 'HF404', message = 'account_not_found';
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

    v_goal_next := coalesce(v_goal.current_amount, 0)
                   + case when v_goal_move = 'allocate' then -v_amount else v_amount end;
    if v_goal_next < 0 then
      raise exception using errcode = 'HF400', message = 'goal_insufficient_funds';
    end if;

    delete from public.transactions where id = v_tx.id;
    get diagnostics v_deleted_count = row_count;

    perform public.apply_account_balance_delta_v1(
      v_tx.bank_account_id,
      case when v_goal_move = 'allocate' then v_amount else -v_amount end
    );

    update public.goals set current_amount = v_goal_next where id = v_goal_id;

    return jsonb_build_object(
      'kind', 'goal_move',
      'transaction_id', v_tx.id,
      'deleted_count', v_deleted_count
    );
  end if;

  -- ================================================================= transfer
  if v_kind = 'transfer' then
    if p_transfer_id is null then
      raise exception using errcode = 'HF400', message = 'invalid_payload';
    end if;
    if not v_transfer_found then
      raise exception using errcode = 'HF404', message = 'transfer_not_found';
    end if;
    if v_transfer.family_id is distinct from v_tx.family_id then
      raise exception using errcode = 'HF400', message = 'transfer_wrong_family';
    end if;

    -- p_transfer_id must be the transfer the route would pick for this row:
    -- the tagged id, or (untagged legacy row) a transfer matching findLegacyTransfer's filter.
    -- T402: transfer_id column first, then the tag.
    v_transfer_tag := coalesce(
      v_tx.transfer_id::text,
      (regexp_match(v_tx.description, '\[transfer:([0-9a-fA-F-]{36})(?::(?:source|dest))?\]'))[1]);
    if v_transfer_tag is not null then
      if v_transfer_tag !~ c_uuid_re then
        raise exception using errcode = 'HF400', message = 'transfer_mismatch';
      end if;
      if v_transfer_tag::uuid <> p_transfer_id then
        raise exception using errcode = 'HF400', message = 'transfer_mismatch';
      end if;
    elsif v_transfer.source_account_id is distinct from v_tx.bank_account_id
       or v_transfer.amount is distinct from v_tx.amount
       or v_transfer.date is distinct from v_tx.date then
      raise exception using errcode = 'HF400', message = 'transfer_mismatch';
    end if;

    for v_lock_id in
      select distinct x.id
        from unnest(array[v_transfer.source_account_id, v_transfer.dest_account_id]) as x(id)
       where x.id is not null
       order by x.id
    loop
      perform 1 from public.bank_accounts ba where ba.id = v_lock_id for update;
      if not found then
        raise exception using errcode = 'HF404', message = 'account_not_found';
      end if;
    end loop;

    -- asNumber(transfer.amount, …) in the old route: a null amount counted as 0.
    v_amount := coalesce(v_transfer.amount, 0);
    perform public.apply_account_balance_delta_v1(v_transfer.source_account_id, v_amount);
    perform public.apply_account_balance_delta_v1(v_transfer.dest_account_id, -v_amount);

    -- Linked rows: transfer_id column (T402) or the same filter as getLinkedTransferTransactions
    -- (ilike '%[transfer:<id>%'). The row itself is always included (an untagged legacy row is not
    -- matched by the tag).
    delete from public.transactions t
     where t.id = v_tx.id
        or (t.family_id = v_tx.family_id
            and (t.transfer_id = v_transfer.id
                 or t.description ilike ('%[transfer:' || v_transfer.id::text || '%')));
    get diagnostics v_deleted_count = row_count;

    delete from public.transfers where id = v_transfer.id;

    return jsonb_build_object(
      'kind', 'transfer',
      'transaction_id', v_tx.id,
      'transfer_id', v_transfer.id,
      'deleted_count', v_deleted_count
    );
  end if;

  -- =================================================================== normal
  if p_transfer_id is not null then
    raise exception using errcode = 'HF400', message = 'invalid_payload';
  end if;

  perform 1 from public.bank_accounts ba where ba.id = v_tx.bank_account_id for update;
  if not found then
    raise exception using errcode = 'HF404', message = 'account_not_found';
  end if;

  delete from public.transactions where id = v_tx.id;
  get diagnostics v_deleted_count = row_count;

  perform public.apply_account_balance_delta_v1(
    v_tx.bank_account_id,
    case when v_kind = 'income' then -v_amount else v_amount end
  );

  -- Loan: expense + category with affects_loan + [loan:<id>] tag (same condition as the old route).
  if v_kind = 'expense' and v_tx.category_id is not null then
    -- T402: loan_id column first, then the tag.
    v_loan_tag := coalesce(v_tx.loan_id::text, (regexp_match(v_tx.description, '\[loan:([0-9a-fA-F-]{36})\]'))[1]);
    if v_loan_tag is not null and v_loan_tag ~ c_uuid_re then
      select coalesce(c.affects_loan, false) into v_affects_loan
        from public.categories c
       where c.id = v_tx.category_id;
      if coalesce(v_affects_loan, false) then
        v_loan_id := v_loan_tag::uuid;
        select l.family_id into v_loan_family from public.loans l where l.id = v_loan_id for update;
        if found and v_loan_family = p_family_id then
          perform public.apply_loan_remaining_delta_v1(v_loan_id, v_amount);
        end if;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'kind', 'normal',
    'transaction_id', v_tx.id,
    'deleted_count', v_deleted_count
  );
end;
$function$;

revoke all on function public.delete_transaction_v1(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_transaction_v1(uuid, uuid, uuid, uuid) to service_role;

-- ============================================================================ update_transaction_v1 (SQL 19)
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
  v_mirror_ids uuid[] := array[]::uuid[];

  -- members
  v_assigned_to uuid;
  v_member_id uuid;
  v_member_kind text;

  -- goal movement
  v_goal_tag text;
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

  -- legacy mirror
  v_accounts_has_type boolean;
  v_mirror_id uuid;
  v_mirror_name text;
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
  v_goal_tag := (regexp_match(v_tx.description, '\[goal:([0-9a-fA-F-]{36})\]'))[1];
  v_goal_move := (regexp_match(v_tx.description, '\[goal-move:(allocate|release|spend)\]'))[1];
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
    v_transfer_tag := (regexp_match(v_tx.description, c_transfer_tag_re))[1];
    v_tx_side := (regexp_match(v_tx.description, c_transfer_tag_re))[2];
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
    v_mirror_ids := array[v_source_id, v_dest_id];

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
    v_mirror_ids := array[v_account_id];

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
      v_old_loan_tag := (regexp_match(v_tx.description, '\[loan:([0-9a-fA-F-]{36})\]'))[1];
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

  -- ======================== phase 2: legacy mirror in public.accounts (as SQL 17)
  -- transactions.account_id references public.accounts(id) in the legacy schema (SQL 01).
  -- Equivalent of ensureLegacyAccountForBankAccount: no-op when the table is missing.
  if to_regclass('public.accounts') is not null then
    v_accounts_has_type := exists (
      select 1
        from pg_catalog.pg_attribute a
       where a.attrelid = 'public.accounts'::regclass
         and a.attname = 'type'
         and a.attnum > 0
         and not a.attisdropped
    );
    for v_mirror_id, v_mirror_name in
      select ba.id, ba.name
        from public.bank_accounts ba
       where ba.id = any(v_mirror_ids)
       order by ba.id
    loop
      if v_accounts_has_type then
        insert into public.accounts (id, name, type)
        values (v_mirror_id, v_mirror_name, 'personal')
        on conflict do nothing;
      else
        insert into public.accounts (id, name)
        values (v_mirror_id, v_mirror_name)
        on conflict do nothing;
      end if;
    end loop;
  end if;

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
    v_description := v_description || ' ' || (p_patch ->> 'goal_tags');

    update public.transactions
       set bank_account_id = v_account_id,
           account_id = v_account_id,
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
       and t.description ilike v_link_pattern
       and (regexp_match(t.description, c_transfer_tag_re))[2] = 'source'
     order by t.created_at, t.id
     limit 1;
    select t.id into v_dest_txn_id
      from public.transactions t
     where t.family_id = v_tx.family_id
       and t.description ilike v_link_pattern
       and (regexp_match(t.description, c_transfer_tag_re))[2] = 'dest'
     order by t.created_at, t.id
     limit 1;
    if v_source_txn_id is null then
      select t.id into v_source_txn_id
        from public.transactions t
       where t.family_id = v_tx.family_id
         and t.description ilike v_link_pattern
         and t.bank_account_id = v_transfer.source_account_id
       order by t.created_at, t.id
       limit 1;
    end if;
    if v_dest_txn_id is null then
      select t.id into v_dest_txn_id
        from public.transactions t
       where t.family_id = v_tx.family_id
         and t.description ilike v_link_pattern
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
       and t.description ilike v_link_pattern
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
             user_id = p_user_id,
             assigned_to = v_assigned_to,
             amount = v_amount,
             type = 'transfer'::public.transaction_kind,
             category_id = null,
             category = 'Transfer',
             date = v_date,
             bank_account_id = v_source_id,
             account_id = v_source_id,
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
        family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
        amount, type, category_id, category, description, date,
        transfer_id, transfer_side
      ) values (
        v_tx.family_id, v_source_id, v_source_id, p_user_id, p_user_id, v_assigned_to,
        v_amount, 'transfer'::public.transaction_kind, null, 'Transfer', v_description, v_date,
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
             user_id = p_user_id,
             assigned_to = v_assigned_to,
             amount = v_amount,
             type = 'transfer'::public.transaction_kind,
             category_id = null,
             category = 'Transfer',
             date = v_date,
             bank_account_id = v_dest_id,
             account_id = v_dest_id,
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
        family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
        amount, type, category_id, category, description, date,
        transfer_id, transfer_side
      ) values (
        v_tx.family_id, v_dest_id, v_dest_id, p_user_id, p_user_id, v_assigned_to,
        v_amount, 'transfer'::public.transaction_kind, null, 'Transfer', v_description, v_date,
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
         account_id = v_account_id,
         assigned_to = v_assigned_to,
         amount = v_amount,
         type = v_type::public.transaction_kind,
         category_id = v_category_id,
         category = coalesce(v_category_name, 'Other'),
         description = case
           when v_next_loan_id is not null then concat_ws(' ', v_tagged, v_loan_tag)
           else v_tagged
         end,
         date = coalesce(v_date, t.date),
         -- T402: follows the [loan:] tag written above (column and tag never diverge). The other
         -- metadata columns are kept as they are.
         loan_id = v_next_loan_id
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

-- ============================================================================ delete_loan_payment_v1 (SQL 20)
create or replace function public.delete_loan_payment_v1(
  p_user_id uuid,
  p_family_id uuid,
  p_payment_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  c_uuid_re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

  v_hint_transaction_id uuid;
  v_payment public.loan_payments%rowtype;
  v_tx public.transactions%rowtype;
  v_tx_found boolean := false;
  v_linked boolean := false;
  v_kind text;
  v_tx_amount numeric;
  v_loan_tag text;
  v_affects_loan boolean;
  v_tag_loan_id uuid;
  v_tag_loan_family uuid;
  v_loan_family uuid;
  v_lock_id uuid;
  v_new_remaining numeric;
begin
  if p_user_id is null or p_family_id is null or p_payment_id is null then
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

  -- ------------------------------------------- locks: transaction → payment
  -- Unlocked read only to learn which transaction to lock first (see lock order above).
  select lp.transaction_id into v_hint_transaction_id
    from public.loan_payments lp
   where lp.id = p_payment_id;
  if not found then
    raise exception using errcode = 'HF404', message = 'payment_not_found';
  end if;

  if v_hint_transaction_id is not null then
    select * into v_tx from public.transactions where id = v_hint_transaction_id for update;
    v_tx_found := found;
  end if;

  select * into v_payment from public.loan_payments where id = p_payment_id for update;
  if not found then
    raise exception using errcode = 'HF404', message = 'payment_not_found';
  end if;

  if v_payment.transaction_id is not null then
    -- Linked to another transaction than the one locked (changed in between), or the locked row
    -- vanished while the payment still points to it: let the client retry.
    if v_payment.transaction_id is distinct from v_hint_transaction_id or not v_tx_found then
      raise exception using errcode = 'HF409', message = 'payment_changed';
    end if;
    v_linked := true;
  end if;
  -- transaction_id NULL (also when the linked transaction was deleted in Activity before we
  -- locked the payment): legacy path below.

  -- ------------------------------------------------- linked transaction checks
  if v_linked then
    if v_tx.family_id is distinct from p_family_id then
      raise exception using errcode = 'HF409', message = 'payment_transaction_changed';
    end if;
    -- Same classification as SQL 18. A transfer or a goal movement cannot come from a payment
    -- (PATCH refuses normal ↔ transfer and strips reserved tags), but never revert them here.
    v_kind := case
      when v_tx.type::text = 'income' then 'income'
      when v_tx.type::text in ('transfer', 'transfer_in', 'transfer_out') then 'transfer'
      else 'expense'
    end;
    if v_kind = 'transfer'
       or v_tx.bank_account_id is null
       or v_tx.goal_move_type is not null
       or v_tx.description ~ '\[goal-move:(allocate|release|spend)\]' then
      raise exception using errcode = 'HF409', message = 'payment_transaction_changed';
    end if;
    v_tx_amount := coalesce(v_tx.amount, 0);

    -- [loan:<id>] effect of the transaction itself (only if it was edited into a loan expense):
    -- same condition as SQL 18 (expense + affects_loan category + tag).
    if v_kind = 'expense' and v_tx.category_id is not null then
      -- T402: loan_id column first, then the tag (as SQL 21b delete_transaction_v1).
      v_loan_tag := coalesce(v_tx.loan_id::text, (regexp_match(v_tx.description, '\[loan:([0-9a-fA-F-]{36})\]'))[1]);
      if v_loan_tag is not null and v_loan_tag ~ c_uuid_re then
        select coalesce(c.affects_loan, false) into v_affects_loan
          from public.categories c
         where c.id = v_tx.category_id;
        if coalesce(v_affects_loan, false) then
          v_tag_loan_id := v_loan_tag::uuid;
        end if;
      end if;
    end if;

    -- -------------------------------------------------------- lock account
    perform 1 from public.bank_accounts ba where ba.id = v_tx.bank_account_id for update;
    if not found then
      raise exception using errcode = 'HF404', message = 'account_not_found';
    end if;
  end if;

  -- ---------------------------------------------- lock loans (ascending id)
  for v_lock_id in
    select distinct x.id
      from unnest(array[v_payment.loan_id, v_tag_loan_id]) as x(id)
     where x.id is not null
     order by x.id
  loop
    perform 1 from public.loans l where l.id = v_lock_id for update;
  end loop;

  select l.family_id into v_loan_family from public.loans l where l.id = v_payment.loan_id;
  if not found then
    raise exception using errcode = 'HF404', message = 'loan_not_found';
  end if;
  if v_loan_family is distinct from p_family_id then
    raise exception using errcode = 'HF400', message = 'loan_wrong_family';
  end if;

  -- ------------------------------------------------------------------ writes
  delete from public.loan_payments where id = v_payment.id;

  if v_linked then
    delete from public.transactions where id = v_tx.id;

    perform public.apply_account_balance_delta_v1(
      v_tx.bank_account_id,
      case when v_kind = 'income' then -v_tx_amount else v_tx_amount end
    );

    -- As SQL 18: a missing tag loan or one of another family is skipped; zero delta skipped.
    if v_tag_loan_id is not null and v_tx_amount <> 0 then
      select l.family_id into v_tag_loan_family from public.loans l where l.id = v_tag_loan_id;
      if found and v_tag_loan_family = p_family_id then
        perform public.apply_loan_remaining_delta_v1(v_tag_loan_id, v_tx_amount);
      end if;
    end if;
  end if;

  -- Old DELETE: remaining_amount += payment amount (new and legacy payments alike).
  v_new_remaining := public.apply_loan_remaining_delta_v1(v_payment.loan_id, coalesce(v_payment.amount, 0));

  return jsonb_build_object(
    'payment_id', v_payment.id,
    'loan_id', v_payment.loan_id,
    'transaction_id', case when v_linked then v_tx.id end,
    'legacy', not v_linked,
    'remaining_amount', v_new_remaining
  );
end;
$function$;

revoke all on function public.delete_loan_payment_v1(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_loan_payment_v1(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
