-- SQL 28 (T703): confirm and void the monthly close atomically.
--
--   * confirm_monthly_close_v1(p_user_id, p_family_id, p_month, p_lines, p_goal_deadlines) → {close_id, transaction_ids}
--   * void_monthly_close_v1(p_user_id, p_family_id, p_close_id) → {close_id, status: 'voided'}
--
-- p_lines is the CloseLine[] of src/lib/monthly-close.ts in snake_case and in euros:
--   {key, kind, label, member_id, category_id, from_account_id, to_account_id, goal_id, rule_amount, final_amount}
-- p_goal_deadlines is [{goal_id, deadline}].
--
-- Each function runs in ONE transaction (one RPC call). confirm takes
-- pg_advisory_xact_lock(hashtext('monthly_close:' || family || ':' || month)) before checking that
-- the month is not closed yet, so two confirms of the same month (screen + agent) create exactly one
-- close; the other gets HF409 close_already_exists (the partial unique index of SQL 27 backs it up).
--
-- What confirm creates (movement date = today in Europe/Lisbon; the month goes to reference_month):
--   * income: an income row on the member's personal account (owner_member_id = member_id, not
--     archived), assigned to the member, + apply_account_balance_delta_v1. Inserted here and not via
--     create_transaction_v1 because that one has no reference_month (one INSERT, no later UPDATE);
--     the account is stored in the line's to_account_id;
--   * transfer: create_transaction_v1 with a transfer payload (personal account → shared account);
--   * allocation: apply_goal_movement_v1(md5(close_id || key)::uuid, …, 'allocate', …) from the shared
--     account (the line's from_account_id; when absent, the one account all transfers go to);
--   * lines with final_amount = 0 are recorded without a transaction;
--   * p_goal_deadlines: the goal's previous deadline is kept in monthly_close_lines.previous_deadline,
--     on the goal's first allocation line, or on a dedicated line (kind 'allocation', key
--     'deadline:<goal_id>', final_amount 0) when the close has no allocation line for that goal.
-- Every line with a transaction stores transaction_fingerprint =
--   md5(amount::text || bank_account_id::text || date::text || type::text) of the row it created.
--
-- void checks every line first (transaction still there, same fingerprint, the goal still on the
-- same account with enough funds to release) → otherwise HF409 close_movements_changed and nothing is
-- reverted. Then, in reverse order: allocation → apply_goal_movement_v1('release') with operation id
-- md5('void:' || close_id || key)::uuid; transfer / income → delete_transaction_v1. Then it restores
-- the previous deadlines and sets status = 'voided'.
--
-- Errors (SQLSTATE + key, mapped in src/server/finance/rpc-errors.ts):
--   HF403 not_family_member; HF400 invalid_month, invalid_lines, lines_do_not_balance;
--   HF404 account_not_found, goal_not_found, close_not_found;
--   HF409 close_already_exists, close_movements_changed, close_already_voided.
--
-- DEPENDS ON SQL 16, 18/21b (delete_transaction_v1), 23b (create_transaction_v1,
-- apply_goal_movement_v1) and 27. Idempotent. Rollback: supabase/sql/rollback/28_monthly_close_rpc.sql.

alter table if exists public.monthly_close_lines add column if not exists key text;
alter table if exists public.monthly_close_lines add column if not exists previous_deadline date;

-- ============================================================================ confirm
create or replace function public.confirm_monthly_close_v1(
  p_user_id uuid,
  p_family_id uuid,
  p_month date,
  p_lines jsonb,
  p_goal_deadlines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  c_uuid_re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_deadlines jsonb := coalesce(p_goal_deadlines, '[]'::jsonb);
  v_today date := (now() at time zone 'Europe/Lisbon')::date;
  v_close_id uuid := gen_random_uuid();
  v_shared uuid;
  v_line public.monthly_close_lines%rowtype;
  v_tx uuid;
  v_transfer_id uuid;
  v_result jsonb;
  v_goal public.goals%rowtype;
  v_deadline date;
  v_line_id uuid;
  v_d jsonb;
begin
  -- ------------------------------------------------------------- membership
  if p_user_id is null or p_family_id is null or not exists (
    select 1 from public.family_members fm where fm.family_id = p_family_id and fm.user_id = p_user_id
  ) then
    raise exception using errcode = 'HF403', message = 'not_family_member';
  end if;

  if p_month is null or extract(day from p_month) <> 1 then
    raise exception using errcode = 'HF400', message = 'invalid_month';
  end if;

  -- ------------------------------------------------------- shape of p_lines
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0
     or jsonb_array_length(p_lines) > 500 then
    raise exception using errcode = 'HF400', message = 'invalid_lines';
  end if;
  if exists (
    select 1
      from jsonb_array_elements(p_lines) e
     where jsonb_typeof(e) is distinct from 'object'
        or jsonb_typeof(e -> 'key') is distinct from 'string' or btrim(e ->> 'key') = ''
        or coalesce(e ->> 'kind', '') not in ('income', 'transfer', 'allocation')
        or jsonb_typeof(e -> 'label') is distinct from 'string' or btrim(e ->> 'label') = ''
        -- CASE guards the casts (OR does not guarantee the evaluation order).
        or case when jsonb_typeof(e -> 'final_amount') = 'number'
                then abs((e ->> 'final_amount')::numeric) >= 1e12
                     or (e ->> 'final_amount')::numeric <> round((e ->> 'final_amount')::numeric, 2)
                else true end
        or case coalesce(jsonb_typeof(e -> 'rule_amount'), 'null')
                when 'null' then false
                when 'number' then abs((e ->> 'rule_amount')::numeric) >= 1e12
                                   or (e ->> 'rule_amount')::numeric <> round((e ->> 'rule_amount')::numeric, 2)
                else true end
        or exists (
             select 1
               from unnest(array['member_id', 'category_id', 'from_account_id', 'to_account_id', 'goal_id']) as f(name)
              where coalesce(jsonb_typeof(e -> f.name), 'null') not in ('string', 'null')
                 or (jsonb_typeof(e -> f.name) = 'string' and (e ->> f.name) !~ c_uuid_re))
        or (e ->> 'kind' = 'income' and (e ->> 'member_id' is null or e ->> 'category_id' is null))
        or (e ->> 'kind' = 'transfer' and (e ->> 'member_id' is null or e ->> 'from_account_id' is null
                                           or e ->> 'to_account_id' is null
                                           or lower(e ->> 'from_account_id') = lower(e ->> 'to_account_id')))
        or (e ->> 'kind' = 'allocation' and e ->> 'goal_id' is null)
  ) or (select count(distinct e ->> 'key') <> count(*) from jsonb_array_elements(p_lines) e) then
    raise exception using errcode = 'HF400', message = 'invalid_lines';
  end if;

  -- No negative line (checked before anything is written: the table also refuses it).
  if exists (select 1 from jsonb_array_elements(p_lines) e where (e ->> 'final_amount')::numeric < 0) then
    raise exception using errcode = 'HF400', message = 'lines_do_not_balance';
  end if;

  -- ------------------------------------------------- shape of p_goal_deadlines
  if jsonb_typeof(v_deadlines) <> 'array' then
    raise exception using errcode = 'HF400', message = 'invalid_lines';
  end if;
  if exists (
    select 1
      from jsonb_array_elements(v_deadlines) d
     where jsonb_typeof(d) is distinct from 'object'
        or jsonb_typeof(d -> 'goal_id') is distinct from 'string' or (d ->> 'goal_id') !~ c_uuid_re
        or jsonb_typeof(d -> 'deadline') is distinct from 'string' or (d ->> 'deadline') !~ '^\d{4}-\d{2}-\d{2}$'
  ) or (select count(distinct lower(d ->> 'goal_id')) <> count(*) from jsonb_array_elements(v_deadlines) d) then
    raise exception using errcode = 'HF400', message = 'invalid_lines';
  end if;
  begin
    perform count((d ->> 'deadline')::date) from jsonb_array_elements(v_deadlines) d;
  exception when others then
    raise exception using errcode = 'HF400', message = 'invalid_lines';
  end;

  -- ------------------------------------------------ one close per (family, month)
  perform pg_advisory_xact_lock(hashtext('monthly_close:' || p_family_id::text || ':' || p_month::text));
  if exists (select 1 from public.monthly_closes
              where family_id = p_family_id and month = p_month and status = 'confirmed') then
    raise exception using errcode = 'HF409', message = 'close_already_exists';
  end if;

  begin
    insert into public.monthly_closes (id, family_id, month, status, created_by)
    values (v_close_id, p_family_id, p_month, 'confirmed', p_user_id);
  exception when unique_violation then
    raise exception using errcode = 'HF409', message = 'close_already_exists';
  end;

  -- The lines are recorded first and used as the working set; any error below rolls them back.
  insert into public.monthly_close_lines (
    close_id, position, kind, key, member_id, category_id, from_account_id, to_account_id, goal_id,
    label, rule_amount, final_amount
  )
  select v_close_id, x.ord::smallint, x.e ->> 'kind', x.e ->> 'key',
         (x.e ->> 'member_id')::uuid, (x.e ->> 'category_id')::uuid,
         (x.e ->> 'from_account_id')::uuid, (x.e ->> 'to_account_id')::uuid, (x.e ->> 'goal_id')::uuid,
         btrim(x.e ->> 'label'),
         case when jsonb_typeof(x.e -> 'rule_amount') = 'number' then (x.e ->> 'rule_amount')::numeric end,
         (x.e ->> 'final_amount')::numeric
    from jsonb_array_elements(p_lines) with ordinality as x(e, ord);

  -- ------------------------------------------------------------- semantics
  -- Members: human members of the family. Categories: of the family.
  if exists (
    select 1 from public.monthly_close_lines l
     where l.close_id = v_close_id and l.member_id is not null
       and not exists (select 1 from public.family_members fm
                        where fm.id = l.member_id and fm.family_id = p_family_id
                          and coalesce(fm.kind::text, 'human') <> 'system')
  ) or exists (
    select 1 from public.monthly_close_lines l
     where l.close_id = v_close_id and l.category_id is not null
       and not exists (select 1 from public.categories c where c.id = l.category_id and c.family_id = p_family_id)
  ) then
    raise exception using errcode = 'HF400', message = 'invalid_lines';
  end if;

  -- Income: the member's personal account (not archived).
  update public.monthly_close_lines l
     set to_account_id = (select ba.id from public.bank_accounts ba
                           where ba.family_id = p_family_id and ba.owner_member_id = l.member_id
                             and ba.archived_at is null
                           order by ba.id limit 1),
         from_account_id = null
   where l.close_id = v_close_id and l.kind = 'income';
  if exists (select 1 from public.monthly_close_lines l
              where l.close_id = v_close_id and l.kind = 'income' and l.to_account_id is null) then
    raise exception using errcode = 'HF404', message = 'account_not_found';
  end if;

  -- Allocation without from_account_id: the one account every transfer goes to.
  if exists (select 1 from public.monthly_close_lines l
              where l.close_id = v_close_id and l.kind = 'allocation' and l.from_account_id is null) then
    select min(l.to_account_id::text)::uuid into v_shared
      from public.monthly_close_lines l
     where l.close_id = v_close_id and l.kind = 'transfer'
    having count(distinct l.to_account_id) = 1;
    if v_shared is null then
      -- No transfer (e.g. only zero lines): the family's only shared account, if there is exactly one.
      select min(ba.id::text)::uuid into v_shared
        from public.bank_accounts ba
       where ba.family_id = p_family_id and ba.owner_member_id is null and ba.archived_at is null
      having count(*) = 1;
    end if;
    if v_shared is null then
      raise exception using errcode = 'HF400', message = 'invalid_lines';
    end if;
    update public.monthly_close_lines l set from_account_id = v_shared
     where l.close_id = v_close_id and l.kind = 'allocation' and l.from_account_id is null;
  end if;

  -- Lock order (as apply_goal_movement_v1): goals, then accounts, each by ascending id.
  perform 1 from public.goals g
   where g.id in (select l.goal_id from public.monthly_close_lines l where l.close_id = v_close_id
                  union select (d ->> 'goal_id')::uuid from jsonb_array_elements(v_deadlines) d)
   order by g.id
     for update;
  perform 1 from public.bank_accounts ba
   where ba.id in (select l.from_account_id from public.monthly_close_lines l where l.close_id = v_close_id
                   union select l.to_account_id from public.monthly_close_lines l where l.close_id = v_close_id)
   order by ba.id
     for update;

  -- Accounts: of the family and not archived.
  if exists (
    select 1
      from public.monthly_close_lines l
      cross join lateral (values (l.from_account_id), (l.to_account_id)) as a(id)
     where l.close_id = v_close_id and a.id is not null
       and not exists (select 1 from public.bank_accounts ba
                        where ba.id = a.id and ba.family_id = p_family_id and ba.archived_at is null)
  ) then
    raise exception using errcode = 'HF404', message = 'account_not_found';
  end if;

  -- Goals: of the family (goals have no family_id: through their account).
  if exists (
    select 1
      from (select l.goal_id as id from public.monthly_close_lines l where l.close_id = v_close_id and l.goal_id is not null
            union select (d ->> 'goal_id')::uuid from jsonb_array_elements(v_deadlines) d) as gl
     where not exists (select 1 from public.goals g join public.bank_accounts ba on ba.id = coalesce(g.bank_account_id, g.account_id)
                        where g.id = gl.id and ba.family_id = p_family_id)
  ) then
    raise exception using errcode = 'HF404', message = 'goal_not_found';
  end if;

  -- Roles: transfer personal → shared; allocation from the shared account the goal lives on;
  -- a deadline moves an existing deadline.
  if exists (
    select 1 from public.monthly_close_lines l
      join public.bank_accounts src on src.id = l.from_account_id
      join public.bank_accounts dst on dst.id = l.to_account_id
     where l.close_id = v_close_id and l.kind = 'transfer'
       and (src.owner_member_id is distinct from l.member_id or dst.owner_member_id is not null)
  ) or exists (
    select 1 from public.monthly_close_lines l
      join public.bank_accounts src on src.id = l.from_account_id
      join public.goals g on g.id = l.goal_id
     where l.close_id = v_close_id and l.kind = 'allocation'
       and (src.owner_member_id is not null or coalesce(g.bank_account_id, g.account_id) is distinct from l.from_account_id)
  ) or exists (
    select 1 from jsonb_array_elements(v_deadlines) d
      join public.goals g on g.id = (d ->> 'goal_id')::uuid
     where g.deadline is null
  ) then
    raise exception using errcode = 'HF400', message = 'invalid_lines';
  end if;

  -- Balance: per member, transfers <= incomes; per shared account, allocations <= transfers into it.
  if exists (
    select 1
      from public.monthly_close_lines l
     where l.close_id = v_close_id and l.member_id is not null
     group by l.member_id
    having coalesce(sum(l.final_amount) filter (where l.kind = 'transfer'), 0)
           > coalesce(sum(l.final_amount) filter (where l.kind = 'income'), 0)
  ) or exists (
    select 1
      from (select l.from_account_id as account_id, l.final_amount as alloc, 0::numeric as inflow
              from public.monthly_close_lines l where l.close_id = v_close_id and l.kind = 'allocation'
            union all
            select l.to_account_id, 0, l.final_amount
              from public.monthly_close_lines l where l.close_id = v_close_id and l.kind = 'transfer') as m
     group by m.account_id
    having sum(m.alloc) > sum(m.inflow)
  ) then
    raise exception using errcode = 'HF400', message = 'lines_do_not_balance';
  end if;

  -- ------------------------------------------------------------- movements
  for v_line in
    select * from public.monthly_close_lines l
     where l.close_id = v_close_id and l.final_amount > 0
     order by l.position
  loop
    if v_line.kind = 'income' then
      insert into public.transactions (
        family_id, bank_account_id, created_by, assigned_to, amount, type, category_id, description, date, reference_month
      ) values (
        p_family_id, v_line.to_account_id, p_user_id, v_line.member_id, v_line.final_amount,
        'income'::public.transaction_kind, v_line.category_id, v_line.label, v_today, p_month
      )
      returning id into v_tx;
      perform public.apply_account_balance_delta_v1(v_line.to_account_id, v_line.final_amount);

    elsif v_line.kind = 'transfer' then
      v_transfer_id := gen_random_uuid();
      v_result := public.create_transaction_v1(p_user_id, p_family_id, jsonb_build_object(
        'kind', 'transfer',
        'type', 'transfer',
        'bank_account_id', v_line.from_account_id,
        'to_bank_account_id', v_line.to_account_id,
        'amount', v_line.final_amount,
        'date', v_today,
        'description', v_line.label,
        'tagged_description', v_line.label,
        'assigned_to', v_line.member_id,
        'category_id', null,
        'member_ids', '[]'::jsonb,
        'transfer_id', v_transfer_id,
        'transfer_source_tag', format('[transfer:%s:source]', v_transfer_id),
        'transfer_dest_tag', format('[transfer:%s:dest]', v_transfer_id)
      ));
      v_tx := (v_result -> 'transaction' ->> 'id')::uuid;

    else
      v_result := public.apply_goal_movement_v1(
        md5(v_close_id::text || v_line.key)::uuid, p_family_id, v_line.goal_id, v_line.from_account_id, p_user_id,
        'allocate', round(v_line.final_amount * 100)::bigint, v_today, v_line.label, null, null, null);
      v_tx := (v_result ->> 'transaction_id')::uuid;
    end if;

    update public.monthly_close_lines l
       set transaction_id = v_tx,
           transaction_fingerprint = (select md5(t.amount::text || t.bank_account_id::text || t.date::text || t.type::text)
                                        from public.transactions t where t.id = v_tx)
     where l.id = v_line.id;
  end loop;

  -- ------------------------------------------------------------- deadlines
  for v_d in select d from jsonb_array_elements(v_deadlines) d loop
    select * into v_goal from public.goals where id = (v_d ->> 'goal_id')::uuid;
    v_deadline := (v_d ->> 'deadline')::date;

    select l.id into v_line_id
      from public.monthly_close_lines l
     where l.close_id = v_close_id and l.kind = 'allocation' and l.goal_id = v_goal.id
     order by l.position
     limit 1;
    if v_line_id is not null then
      update public.monthly_close_lines set previous_deadline = v_goal.deadline where id = v_line_id;
    else
      insert into public.monthly_close_lines (close_id, position, kind, key, goal_id, label, rule_amount, final_amount, previous_deadline)
      select v_close_id, (max(l.position) + 1)::smallint, 'allocation', 'deadline:' || v_goal.id::text, v_goal.id,
             'Prazo: ' || coalesce(nullif(btrim(v_goal.name), ''), 'Poupança'), null, 0, v_goal.deadline
        from public.monthly_close_lines l where l.close_id = v_close_id;
    end if;

    update public.goals set deadline = v_deadline where id = v_goal.id;
  end loop;

  return jsonb_build_object(
    'close_id', v_close_id,
    'transaction_ids', (select coalesce(jsonb_agg(l.transaction_id order by l.position), '[]'::jsonb)
                          from public.monthly_close_lines l
                         where l.close_id = v_close_id and l.transaction_id is not null)
  );
end;
$function$;

revoke all on function public.confirm_monthly_close_v1(uuid, uuid, date, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_monthly_close_v1(uuid, uuid, date, jsonb, jsonb) to service_role;

-- ============================================================================ void
create or replace function public.void_monthly_close_v1(
  p_user_id uuid,
  p_family_id uuid,
  p_close_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_close public.monthly_closes%rowtype;
  v_line public.monthly_close_lines%rowtype;
  v_today date := (now() at time zone 'Europe/Lisbon')::date;
  v_transfer_id uuid;
begin
  if p_user_id is null or p_family_id is null or not exists (
    select 1 from public.family_members fm where fm.family_id = p_family_id and fm.user_id = p_user_id
  ) then
    raise exception using errcode = 'HF403', message = 'not_family_member';
  end if;

  select * into v_close from public.monthly_closes where id = p_close_id for update;
  if not found or v_close.family_id is distinct from p_family_id then
    raise exception using errcode = 'HF404', message = 'close_not_found';
  end if;
  if v_close.status <> 'confirmed' then
    raise exception using errcode = 'HF409', message = 'close_already_voided';
  end if;

  -- Lock order: goals, then accounts (as apply_goal_movement_v1).
  perform 1 from public.goals g
   where g.id in (select l.goal_id from public.monthly_close_lines l where l.close_id = p_close_id)
   order by g.id
     for update;
  perform 1 from public.bank_accounts ba
   where ba.id in (select t.bank_account_id from public.monthly_close_lines l
                     join public.transactions t on t.id = l.transaction_id
                    where l.close_id = p_close_id
                   union
                   select tr.dest_account_id from public.monthly_close_lines l
                     join public.transactions t on t.id = l.transaction_id
                     join public.transfers tr on tr.id = t.transfer_id
                    where l.close_id = p_close_id)
   order by ba.id
     for update;

  -- Every movement the close created is still there and unchanged (checked before reverting anything).
  if exists (
    select 1
      from public.monthly_close_lines l
      left join public.transactions t on t.id = l.transaction_id
      left join public.goals g on g.id = l.goal_id
     where l.close_id = p_close_id
       and l.transaction_fingerprint is not null
       and (t.id is null
            or md5(t.amount::text || t.bank_account_id::text || t.date::text || t.type::text) <> l.transaction_fingerprint
            or (l.kind = 'transfer' and (t.transfer_id is null
                                         or not exists (select 1 from public.transfers tr where tr.id = t.transfer_id)))
            or (l.kind = 'allocation' and (g.id is null
                                           or coalesce(g.bank_account_id, g.account_id) is distinct from t.bank_account_id)))
  ) or exists (
    -- The goals still hold what the close allocated (nothing spent or released since).
    select 1
      from public.monthly_close_lines l
      join public.goals g on g.id = l.goal_id
     where l.close_id = p_close_id and l.kind = 'allocation' and l.transaction_id is not null
     group by g.id, g.current_amount
    having coalesce(g.current_amount, 0) < sum(l.final_amount)
  ) then
    raise exception using errcode = 'HF409', message = 'close_movements_changed';
  end if;

  -- Reverse order.
  for v_line in
    select * from public.monthly_close_lines l
     where l.close_id = p_close_id and l.transaction_id is not null
     order by l.position desc
  loop
    if v_line.kind = 'allocation' then
      perform public.apply_goal_movement_v1(
        md5('void:' || p_close_id::text || v_line.key)::uuid, p_family_id, v_line.goal_id, v_line.from_account_id, p_user_id,
        'release', round(v_line.final_amount * 100)::bigint, v_today, 'Anulação do fecho: ' || v_line.label,
        null, null, null);
    elsif v_line.kind = 'transfer' then
      select t.transfer_id into v_transfer_id from public.transactions t where t.id = v_line.transaction_id;
      perform public.delete_transaction_v1(p_user_id, p_family_id, v_line.transaction_id, v_transfer_id);
    else
      perform public.delete_transaction_v1(p_user_id, p_family_id, v_line.transaction_id, null);
    end if;
  end loop;

  -- Previous deadlines back (stored on allocation lines by confirm).
  update public.goals g
     set deadline = l.previous_deadline
    from public.monthly_close_lines l
   where l.close_id = p_close_id and l.kind = 'allocation'
     and l.previous_deadline is not null and g.id = l.goal_id;

  update public.monthly_closes
     set status = 'voided', voided_at = now(), voided_by = p_user_id
   where id = p_close_id;

  return jsonb_build_object('close_id', p_close_id, 'status', 'voided');
end;
$function$;

revoke all on function public.void_monthly_close_v1(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.void_monthly_close_v1(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
