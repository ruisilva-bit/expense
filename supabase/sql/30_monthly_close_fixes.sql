-- SQL 30 (monthly close, final review fixes).
--
--   * goals.annual_since (date): the day a goal became annual. The close only counts a goal spend made
--     on or after that day as "paid this cycle" (before, a spend paid while the deadline was still moved
--     by hand made the deadline jump two years). Back-fill: goals that are already annual get
--     current_date. Trigger goals_annual_since_trg keeps it when is_annual changes (e.g. in the SQL
--     Editor): to true → current_date (if empty); to false → null.
--   * materialize_recurring_v1: the 23b_rpc_no_legacy.sql body plus a filter that skips rules whose bank
--     account is archived (no rows created, next_execution_date not advanced: if the account is
--     unarchived or the rule moved to another account, the overdue occurrences are created on the next run).
--     Rules affected (DEPLOY_FECHO.md):
--       select b.name, count(*) from public.recurring_transactions rt
--         join public.bank_accounts b on b.id = rt.bank_account_id
--        where b.archived_at is not null group by b.name;
--
-- Idempotent. Apply in the SQL Editor (one transaction), after SQL 29.
-- Rollback: supabase/sql/rollback/30_monthly_close_fixes.sql (restores the 23b body, drops annual_since).

-- ---------------------------------------------------------------------------- goals.annual_since
alter table public.goals add column if not exists annual_since date;

update public.goals
   set annual_since = coalesce(annual_since, current_date)
 where is_annual and annual_since is null;

create or replace function public.goals_annual_since_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  if new.is_annual and (tg_op = 'INSERT' or not old.is_annual) then
    new.annual_since := coalesce(new.annual_since, current_date);
  elsif not new.is_annual then
    new.annual_since := null;
  end if;
  return new;
end;
$function$;

revoke all on function public.goals_annual_since_v1() from public, anon, authenticated;

drop trigger if exists goals_annual_since_trg on public.goals;
create trigger goals_annual_since_trg
  before insert or update of is_annual on public.goals
  for each row execute function public.goals_annual_since_v1();

-- ---------------------------------------------------------------------------- materialize_recurring_v1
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
       -- SQL 30: a rule of an archived account materializes nothing (and keeps its next date).
       and not exists (select 1 from public.bank_accounts b
                        where b.id = rt.bank_account_id and b.archived_at is not null)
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
