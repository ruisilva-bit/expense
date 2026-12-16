-- EXECUTE on the financial RPCs: only service_role (the Next.js server) may call them.
-- The shim grants every new function in public to anon/authenticated/service_role by default,
-- as Supabase does, so this checks that each SQL file REVOKEs explicitly.

\set ON_ERROR_STOP 1
set client_min_messages = notice;

do $$
declare
  v_fn text;
  v_count int := 0;
begin
  for v_fn in
    select unnest(array[
      'public.apply_account_balance_delta_v1(uuid, numeric)',
      'public.apply_loan_remaining_delta_v1(uuid, numeric)',
      'public.create_transaction_v1(uuid, uuid, jsonb)',
      'public.delete_transaction_v1(uuid, uuid, uuid, uuid)',
      'public.update_transaction_v1(uuid, uuid, uuid, jsonb)',
      'public.record_loan_payment_v1(uuid, uuid, uuid, uuid, uuid, numeric, date, text)',
      'public.delete_loan_payment_v1(uuid, uuid, uuid)',
      'public.apply_goal_movement_v1(uuid, uuid, uuid, uuid, uuid, text, bigint, date, text, uuid, uuid, uuid)',
      'public.materialize_recurring_v1(date, uuid)'
    ])
  loop
    assert not has_function_privilege('anon', v_fn, 'EXECUTE'), format('anon can execute %s', v_fn);
    assert not has_function_privilege('authenticated', v_fn, 'EXECUTE'), format('authenticated can execute %s', v_fn);
    assert has_function_privilege('service_role', v_fn, 'EXECUTE'), format('service_role cannot execute %s', v_fn);
    -- SECURITY DEFINER with a pinned search_path.
    assert exists (
      select 1 from pg_proc p
       where p.oid = v_fn::regprocedure and p.prosecdef
         and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')
    ), format('%s is not security definer with search_path', v_fn);
    v_count := v_count + 1;
  end loop;
  raise notice 'ok   EXECUTE revoked from anon/authenticated on % functions', v_count;
end $$;

-- SQL 22 helpers (plain immutable functions, not SECURITY DEFINER): EXECUTE only for service_role too.
do $$
declare
  v_fn text;
begin
  for v_fn in
    select unnest(array[
      'public.recurrence_parse_frequency_v1(text)',
      'public.recurrence_next_occurrence_v1(date, text, integer)',
      'public.recurring_occurrence_id_v1(uuid, date, uuid)'
    ])
  loop
    assert not has_function_privilege('anon', v_fn, 'EXECUTE'), format('anon can execute %s', v_fn);
    assert not has_function_privilege('authenticated', v_fn, 'EXECUTE'), format('authenticated can execute %s', v_fn);
    assert has_function_privilege('service_role', v_fn, 'EXECUTE'), format('service_role cannot execute %s', v_fn);
  end loop;
  raise notice 'ok   SQL 22 helpers: EXECUTE only for service_role';
end $$;

-- The same, by actually calling as each role.
set role authenticated;
do $$
begin
  perform public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000a', 0);
  raise exception 'authenticated could call apply_account_balance_delta_v1';
exception when insufficient_privilege then
  raise notice 'ok   authenticated gets permission denied';
end $$;
reset role;

set role anon;
do $$
begin
  perform public.create_transaction_v1(null, null, null);
  raise exception 'anon could call create_transaction_v1';
exception when insufficient_privilege then
  raise notice 'ok   anon gets permission denied';
end $$;
reset role;

set role service_role;
do $$
declare v numeric;
begin
  -- No table privileges are needed: the function runs as its owner (security definer).
  v := public.apply_account_balance_delta_v1('b0000000-0000-0000-0000-00000000000a', 0);
  raise notice 'ok   service_role can call (balance %)', v;
end $$;
reset role;

\echo 20_privileges_test: all assertions passed
