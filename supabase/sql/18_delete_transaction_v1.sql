-- SQL 18 (T303): delete_transaction_v1 — atomic deletion of a transaction.
--
-- Does in ONE database transaction what DELETE /api/transactions used to do in several
-- requests, with the same reversals:
--   * goal reservation movement ([goal:<id>] + [goal-move:allocate|release]):
--       deletes the row, reverts the account balance (allocate: +amount, release: -amount)
--       and goals.current_amount (allocate: -amount, release: +amount). Refused with
--       goal_insufficient_funds when current_amount would go below 0. The goal must belong to
--       the family through its account (goals.bank_account_id, else legacy account_id →
--       bank_accounts.family_id = p_family_id; N-01 enforced in SQL) — otherwise goal_not_found.
--       [goal-move:spend] stays blocked (goal_spend_not_deletable), as before.
--   * transfer (type transfer/transfer_in/transfer_out, not a goal movement):
--       p_transfer_id is REQUIRED (the TypeScript side resolves it from the [transfer:<id>] tag,
--       or for untagged legacy rows with findLegacyTransfer, and checks access to both accounts).
--       Reverts both balances (source: +amount, dest: -amount, amount = transfers.amount),
--       deletes every transaction of the family tagged [transfer:<id> (plus the row itself) and
--       the transfers row.
--   * normal (income/expense): deletes the row and reverts the balance (income: -amount,
--       expense: +amount). For an expense with a category that affects_loan and a [loan:<id>]
--       tag, also reverts loans.remaining_amount (+amount) — only when the loan exists and
--       belongs to p_family_id. A missing loan is skipped: the old route also ended with the row
--       deleted, the balance reverted and no loan touched (it then answered 404 on a half-done
--       delete). A loan of another family is never touched (the old route did not check it).
-- Any failure raises and PostgreSQL rolls back every write (no half-applied state).
--
-- Lock order (keep it in sync with SQL 14/17 and future T304):
--   transfers row (p_transfer_id) → transaction row → goal → bank_accounts in ascending id → loan.
-- Locking the transfers row first serializes concurrent deletes of both sides of one transfer.
--
-- Account visibility (account_members) stays in TypeScript, checked BEFORE calling this function.
--
-- Errors (SQLSTATE → HTTP in src/server/finance/rpc-errors.ts); the MESSAGE is a stable key:
--   HF400 → 400, HF403 → 403, HF404 → 404.
--
-- DEPENDS ON SQL 16 (apply_account_balance_delta_v1, apply_loan_remaining_delta_v1).
-- Deploy order: apply SQL 16, 17 and 18 BEFORE deploying the code that calls this function.
-- Idempotent: safe to re-run. Rollback: supabase/sql/rollback/18_delete_transaction_v1.sql
--
-- To confirm at CP0 (no live-schema.sql yet; written against supabase/sql/01, 06, 11, 14, 16):
--   * transactions.type is the transaction_kind enum (or text) with income/expense/transfer;
--   * goals has bank_account_id and maybe legacy account_id (read through to_jsonb, so it may be missing);
--   * no FK from other tables to transfers/transactions that would block the deletes
--     (goal_movement_operations.transaction_id is ON DELETE SET NULL; SQL 14);
--   * no triggers on transactions/transfers that expect several statements.

drop function if exists public.delete_transaction_v1(uuid, uuid, uuid);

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

  -- Same tag patterns as src/lib/goal-moves.ts (first match wins, as String.match).
  v_goal_tag := (regexp_match(v_tx.description, '\[goal:([0-9a-fA-F-]{36})\]'))[1];
  v_goal_move := (regexp_match(v_tx.description, '\[goal-move:(allocate|release|spend)\]'))[1];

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
    v_transfer_tag := (regexp_match(v_tx.description, '\[transfer:([0-9a-fA-F-]{36})(?::(?:source|dest))?\]'))[1];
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

    -- Linked rows: same filter as getLinkedTransferTransactions (ilike '%[transfer:<id>%').
    -- The row itself is always included (an untagged legacy row is not matched by the tag).
    delete from public.transactions t
     where t.id = v_tx.id
        or (t.family_id = v_tx.family_id
            and t.description ilike ('%[transfer:' || v_transfer.id::text || '%'));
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
    v_loan_tag := (regexp_match(v_tx.description, '\[loan:([0-9a-fA-F-]{36})\]'))[1];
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

notify pgrst, 'reload schema';
