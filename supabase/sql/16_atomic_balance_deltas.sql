-- SQL 16 (T301): atomic balance / remaining_amount deltas.
-- Replaces TypeScript read-modify-write (lost updates) with a single UPDATE
-- (balance = balance + delta). Called only by the service-role client.
-- Idempotent: safe to re-run. Apply BEFORE deploying the code that calls it.

create or replace function public.apply_account_balance_delta_v1(
  p_account_id uuid,
  p_delta numeric
)
returns numeric
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_balance numeric;
begin
  if p_account_id is null or p_delta is null then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_INVALID: account id and delta are required.';
  end if;

  update public.bank_accounts
     set balance = coalesce(balance, 0) + p_delta
   where id = p_account_id
   returning balance into v_balance;

  if not found then
    raise exception using errcode = 'P0002', message = 'bank_account_not_found';
  end if;

  return v_balance;
end;
$function$;

-- Loans: the column is remaining_amount (supabase/sql/14 and the API use it).
-- A NULL remaining_amount falls back to total_amount, as the TS code did.
create or replace function public.apply_loan_remaining_delta_v1(
  p_loan_id uuid,
  p_delta numeric
)
returns numeric
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_remaining numeric;
begin
  if p_loan_id is null or p_delta is null then
    raise exception using errcode = 'P0001', message = 'HOMEFUND_INVALID: loan id and delta are required.';
  end if;

  update public.loans
     set remaining_amount = greatest(0, coalesce(remaining_amount, total_amount, 0) + p_delta)
   where id = p_loan_id
   returning remaining_amount into v_remaining;

  if not found then
    raise exception using errcode = 'P0002', message = 'loan_not_found';
  end if;

  return v_remaining;
end;
$function$;

revoke all on function public.apply_account_balance_delta_v1(uuid, numeric) from public, anon, authenticated;
grant execute on function public.apply_account_balance_delta_v1(uuid, numeric) to service_role;

revoke all on function public.apply_loan_remaining_delta_v1(uuid, numeric) from public, anon, authenticated;
grant execute on function public.apply_loan_remaining_delta_v1(uuid, numeric) to service_role;

notify pgrst, 'reload schema';
