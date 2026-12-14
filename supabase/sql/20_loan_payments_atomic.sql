-- SQL 20 (T305): atomic, symmetric loan payments.
--
-- Part A: loan_payments.transaction_id links a payment to the expense transaction it created.
-- Part B: record_loan_payment_v1 does in ONE database transaction what POST /api/loan-payments
--   used to do in several requests (payment insert → remaining_amount delta → legacy mirror →
--   transaction insert → balance delta; the old route ignored the remaining_amount error and
--   could leave a saved payment without its transaction/balance):
--     * checks membership, the account (when given), the loan and the category (when given);
--     * NEW RULE: amount > remaining_amount (NULL remaining → total_amount, as SQL 16) →
--       HF400 amount_exceeds_remaining;
--     * when an account is given: legacy mirror in public.accounts (as SQL 17), inserts the
--       expense transaction exactly as before (assigned_to NULL, category = category name or
--       'Loan payment', description = note or 'Loan payment', no [loan:] tag) and applies
--       balance −amount;
--     * inserts the payment with transaction_id and applies remaining_amount −amount.
-- Part C: delete_loan_payment_v1 is the exact inverse for payments that have a transaction_id:
--     deletes the payment and its transaction, reverts the balance of the transaction's account
--     (from the transaction as it is NOW: income −amount, expense +amount — it may have been
--     edited in Activity) and remaining_amount (+payment amount). If the transaction was edited
--     into an expense with an affects_loan category and a [loan:<id>] tag, that loan is reverted
--     too (+transaction amount), exactly as delete_transaction_v1 (SQL 18) does for such a row.
--   LEGACY payments (transaction_id NULL: recorded before SQL 20, recorded without an account,
--     or whose transaction was already deleted in Activity — ON DELETE SET NULL) keep the old
--     behaviour: delete the payment and revert remaining_amount (+amount) only. No transaction
--     is deleted and no balance is touched (the old DELETE never did either; when the linked
--     transaction was deleted in Activity, its balance was already reverted there).
-- Any failure raises and PostgreSQL rolls back every write (no half-applied state).
--
-- Lock order (compatible with SQL 14/17/18/19: transaction → … → bank_accounts → loans):
--   record: bank_account → loan.
--   delete: transaction row → loan_payments row → bank_account → loans in ascending id.
--   The transaction is locked BEFORE the payment because deleting a transaction (SQL 18) locks
--   the transaction and then, through ON DELETE SET NULL, the payment row.
--
-- Account visibility (account_members) stays in TypeScript, checked BEFORE calling these
-- functions (src/server/loans/payments.ts).
--
-- Errors (SQLSTATE → HTTP in src/server/finance/rpc-errors.ts); the MESSAGE is a stable key:
--   HF400 → 400, HF403 → 403, HF404 → 404, HF409 → 409.
--
-- DEPENDS ON SQL 16 (apply_account_balance_delta_v1, apply_loan_remaining_delta_v1).
-- Deploy order: apply SQL 16 and then SQL 20 BEFORE deploying the code that calls these functions.
-- Idempotent: safe to re-run. Rollback: supabase/sql/rollback/20_loan_payments_atomic.sql
-- (drops the functions; the column and its index stay — additive).
--
-- To confirm at CP0 (no live-schema.sql yet; written against supabase/sql/01, 06, 09, 16, 17, 18):
--   * loan_payments has id, loan_id, amount numeric(14,2) (> 0), paid_at date, created_at;
--   * loans has family_id, remaining_amount, total_amount;
--   * transactions has account_id (→ legacy accounts), user_id, created_by, category (text) and a
--     type accepting 'expense' (transaction_kind enum, as SQL 17);
--   * no triggers on loan_payments/transactions that expect several statements.

-- ============================================================================ Part A
alter table public.loan_payments
  add column if not exists transaction_id uuid null references public.transactions(id) on delete set null;

-- Supports ON DELETE SET NULL when a transaction is deleted.
create index if not exists idx_loan_payments_transaction
  on public.loan_payments(transaction_id)
  where transaction_id is not null;

-- ============================================================================ Part B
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
  v_accounts_has_type boolean;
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
    -- Legacy mirror in public.accounts (same as SQL 17 / ensureLegacyAccountForBankAccount).
    if to_regclass('public.accounts') is not null then
      v_accounts_has_type := exists (
        select 1
          from pg_catalog.pg_attribute a
         where a.attrelid = 'public.accounts'::regclass
           and a.attname = 'type'
           and a.attnum > 0
           and not a.attisdropped
      );
      if v_accounts_has_type then
        insert into public.accounts (id, name, type)
        values (v_account.id, v_account.name, 'personal')
        on conflict do nothing;
      else
        insert into public.accounts (id, name)
        values (v_account.id, v_account.name)
        on conflict do nothing;
      end if;
    end if;

    -- Same row the old route inserted (no [loan:] tag: the payment, not the transaction,
    -- carries the remaining_amount effect).
    insert into public.transactions (
      family_id, bank_account_id, account_id, created_by, user_id, assigned_to,
      amount, type, category_id, category, description, date
    ) values (
      p_family_id, p_account_id, p_account_id, p_user_id, p_user_id, null,
      v_amount, 'expense', p_category_id, coalesce(v_category_name, 'Loan payment'),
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

-- ============================================================================ Part C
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
       or v_tx.description ~ '\[goal-move:(allocate|release|spend)\]' then
      raise exception using errcode = 'HF409', message = 'payment_transaction_changed';
    end if;
    v_tx_amount := coalesce(v_tx.amount, 0);

    -- [loan:<id>] effect of the transaction itself (only if it was edited into a loan expense):
    -- same condition as SQL 18 (expense + affects_loan category + tag).
    if v_kind = 'expense' and v_tx.category_id is not null then
      v_loan_tag := (regexp_match(v_tx.description, '\[loan:([0-9a-fA-F-]{36})\]'))[1];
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
