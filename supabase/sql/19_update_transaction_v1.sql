-- SQL 19 (T304): update_transaction_v1 — atomic edit of a transaction.
--
-- Does in ONE database transaction what PATCH /api/transactions used to do in several requests,
-- with the same rules (characterization: src/server/transactions/UPDATE_BEHAVIOR.md):
--   * goal reservation movement ([goal:<id>] + [goal-move:allocate|release]; p_patch.kind goal_move):
--       new amount / account / date / description; balance moved from the old effect to the new one
--       (allocate: −amount, release: +amount; one net delta on the same account, else undo on the
--       old account and apply on the new one); goals.current_amount += (allocate: new − old,
--       release: old − new), refused below 0 (goal_insufficient_funds); the goal moves to the new
--       account (goals.bank_account_id). The goal must belong to the family through its account
--       (N-01, as SQL 18) — otherwise goal_not_found. [goal-move:spend] stays blocked.
--   * transfer (p_patch.kind transfer): p_patch.transfer_id is resolved in TypeScript (tag, or
--       findLegacyTransfer for untagged legacy rows) and re-checked here (family, tag/legacy
--       criteria, unchanged accounts). Undo old (source +old, dest −old; old = transfers.amount),
--       apply new (source −new, dest +new), update the transfers row, pick the linked source/dest
--       rows exactly as before, delete the other linked rows, update (or insert) source and dest.
--   * normal (income/expense; p_patch.kind normal): category / account / loan checks, the row
--       update, the balance move (income +, expense −; same net/undo-apply rule) and the loan
--       remaining_amount move (same loan → one combined delta, as before; otherwise +old on the
--       old loan and −new on the new one). Zero deltas are skipped (tryApply*Delta did the same;
--       it matters for loans, whose delta function resets a NULL remaining_amount).
--       Deliberate difference: an old loan that no longer exists or is of another family is not
--       touched (the old route failed half-way with 404; SQL 18 skips it the same way).
-- Any failure raises and PostgreSQL rolls back every write (no half-applied state).
--
-- The TypeScript side (src/server/transactions/update-plan.ts) builds every description and tag
-- from the row it read and sends p_patch.expected (that row's account, amount, type, description,
-- assignee, category, date). Here the row is locked and compared: if it changed in between →
-- HF409 transaction_changed, so values inherited from a stale read are never written.
--
-- Lock order (same as SQL 14/17/18):
--   transfers row → transaction row → goal → bank_accounts in ascending id → loans in ascending id.
--
-- Account visibility (account_members) stays in TypeScript, checked BEFORE calling this function
-- for the old account and the new one(s).
--
-- Errors (SQLSTATE → HTTP in src/server/finance/rpc-errors.ts); the MESSAGE is a stable key:
--   HF400 → 400, HF403 → 403, HF404 → 404, HF409 → 409.
--
-- DEPENDS ON SQL 16 (apply_account_balance_delta_v1, apply_loan_remaining_delta_v1).
-- Deploy order: apply SQL 16, 17, 18 and 19 (in this order) BEFORE deploying the code that calls it.
-- Idempotent: safe to re-run. Rollback: supabase/sql/rollback/19_update_transaction_v1.sql
--
-- To confirm at CP0 (no live-schema.sql yet; written against supabase/sql/01, 06, 11, 14, 16, 17, 18):
--   * transactions.type is the transaction_kind enum with income/expense/transfer (as SQL 17);
--   * transactions has account_id (→ legacy accounts), user_id, created_by, category (text);
--   * goals has bank_account_id (SQL 18 already relies on it) and maybe legacy account_id;
--   * no triggers on transactions/transfers/goals that expect several statements.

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
           date = v_date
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
             description = v_description
       where id = v_source_txn_id
       returning * into v_row;
      if not found then
        raise exception using errcode = 'HF409', message = 'transaction_changed';
      end if;
    else
      insert into public.transactions (
        family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
        amount, type, category_id, category, description, date
      ) values (
        v_tx.family_id, v_source_id, v_source_id, p_user_id, p_user_id, v_assigned_to,
        v_amount, 'transfer'::public.transaction_kind, null, 'Transfer', v_description, v_date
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
             description = v_description
       where id = v_dest_txn_id
       returning * into v_row;
      if not found then
        raise exception using errcode = 'HF409', message = 'transaction_changed';
      end if;
    else
      insert into public.transactions (
        family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
        amount, type, category_id, category, description, date
      ) values (
        v_tx.family_id, v_dest_id, v_dest_id, p_user_id, p_user_id, v_assigned_to,
        v_amount, 'transfer'::public.transaction_kind, null, 'Transfer', v_description, v_date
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
         date = coalesce(v_date, t.date)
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

notify pgrst, 'reload schema';
