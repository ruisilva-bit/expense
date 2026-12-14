-- SQL 17 (T302): create_transaction_v1 — atomic creation of a transaction or a transfer.
--
-- Does in ONE database transaction what POST /api/transactions used to do in several
-- requests (validate → legacy mirror → insert → balance delta → loan delta):
--   * normal (income/expense): 1 row in transactions + balance delta
--     (+ remaining_amount delta when the category affects_loan, type is expense and a loan is given);
--   * transfer: 1 row in transfers + 2 rows in transactions (source/dest) + 2 balance deltas.
-- Any failure raises and PostgreSQL rolls back every write (no orphan rows, no half-applied balances).
--
-- Descriptions: the TypeScript side (src/server/transactions/payload.ts) strips reserved tags,
-- builds the [members:…] description and the [loan:…] / [transfer:<id>:<side>] tags and sends them
-- ready; this function only chooses/joins them (single space, as withLoanTag / withTransferTag do).
-- The only text built here is the transfer fallback "Transfer to <dest>" / "Transfer from <source>",
-- which needs the account names.
--
-- Errors (SQLSTATE → HTTP in src/server/finance/rpc-errors.ts); the MESSAGE is a stable key:
--   HF400 → 400, HF403 → 403, HF404 → 404.
--
-- DEPENDS ON SQL 16 (apply_account_balance_delta_v1, apply_loan_remaining_delta_v1).
-- Apply SQL 16 and SQL 17 BEFORE deploying the code that calls this function.
-- Idempotent: safe to re-run. Rollback: supabase/sql/rollback/17_create_transaction_v1.sql
--
-- To confirm at CP0 (no live-schema.sql yet; written against supabase/sql/01, 06, 09, 11, 14, 15):
--   * transactions has account_id, user_id, category (text) — written by the current API and SQL 14;
--   * accounts (legacy mirror) exists with columns id, name and optionally type (account_type);
--   * no triggers on transactions/transfers that expect several statements.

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
      amount, type, category_id, category, description, date
    ) values (
      p_family_id, v_source_id, v_source_id, p_user_id, p_user_id, v_assigned_to,
      v_amount, v_type::public.transaction_kind, v_category_id, coalesce(v_category_name, 'Other'),
      case when v_applies_loan then concat_ws(' ', v_tagged_description, v_loan_tag) else v_tagged_description end,
      v_date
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
    amount, type, category_id, category, description, date
  ) values (
    p_family_id, v_source_id, v_source_id, p_user_id, p_user_id, v_assigned_to,
    v_amount, 'transfer'::public.transaction_kind, v_category_id, coalesce(v_category_name, 'Transfer'),
    concat_ws(' ',
      coalesce(v_tagged_description,
               nullif(regexp_replace('Transfer to ' || coalesce(v_dest.name, ''), '^\s+|\s+$', '', 'g'), '')),
      v_source_tag),
    v_date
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
    amount, type, category_id, category, description, date
  ) values (
    p_family_id, v_dest_id, v_dest_id, p_user_id, p_user_id, v_assigned_to,
    v_amount, 'transfer'::public.transaction_kind, v_category_id, coalesce(v_category_name, 'Transfer'),
    concat_ws(' ',
      coalesce(v_tagged_description,
               nullif(regexp_replace('Transfer from ' || coalesce(v_source.name, ''), '^\s+|\s+$', '', 'g'), '')),
      v_dest_tag),
    v_date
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

notify pgrst, 'reload schema';
