-- SQL 22 (T404): materialize_recurring_v1 — an idempotent SQL executor for recurring transactions,
-- a unique index (recurring_id, recurring_occurrence_date) and recurring_transactions.anchor_day.
--
-- What it reproduces (per occurrence, the SAME effect as materializeRecurringBackfill in
-- src/app/api/recurring-transactions/route.ts, the path used by POST "recalculate" and on create):
--   * id          = recurring_occurrence_id_v1(rule, date, account): the deterministic SHA-256 uuid of
--                   src/server/recurring/occurrence-id.ts (same value; tested against fixed vectors);
--   * description = rule.description (with [members:…], [goal:…], [loan:…] … as stored) without a
--                   trailing [recurring:…] tag, trimmed, + ' [recurring:<rule id>:<YYYY-MM-DD>]'
--                   (buildTransactionMeta(description, { recurring }) in src/server/transactions/meta.ts);
--   * columns     = recurring_id / recurring_occurrence_date + goal_id, goal_move_type, transfer_id,
--                   transfer_side, loan_id read from the tags of that description (first match, strict
--                   UUID: metaColumnsFromDescription in src/lib/tx-meta.ts = the SQL 21 backfill);
--   * type        = 'income' if the rule's category is income, else 'expense'; category = the
--                   category name or 'Recurring'; assigned_to / category_id / amount from the rule;
--                   created_by = user_id = rule.created_by (see "created_by NULL" below);
--   * deltas      = apply_account_balance_delta_v1(account, ±amount) (SQL 16); a [goal:] tag on the rule
--                   and amount > 0 → goals.current_amount + amount; expense + category.affects_loan +
--                   [loan:] tag + amount > 0 → apply_loan_remaining_delta_v1(loan, -amount) (SQL 16).
--                   Deltas are applied ONLY for rows really inserted (INSERT … ON CONFLICT DO NOTHING
--                   RETURNING id).
--   * schedule    = next_execution_date moves past p_today with recurrence_next_occurrence_v1.
--
-- Next date (identical to src/lib/recurrence.ts, nextOccurrenceDate): monthly/yearly dates are
-- anchored to anchor_day: next = first day of (month + interval [×12 for years]),
-- day = least(anchor_day, last day of that month): 31 Jan → 28/29 Feb → 31 Mar → 30 Apr;
-- yearly 29 Feb → 28 Feb (→ 29 Feb in the next leap year). Daily / weekly add 1 / 7 days × interval.
-- Frequency parsing = normalizeFrequency (every:N:unit, "every N units", daily/weekly/monthly/
-- quarterly/yearly, anything else → every:1:month); N is capped at 9999 (the API accepts ≤ 4 digits).
--
-- "Today" = (now() at time zone 'Europe/Lisbon')::date unless p_today is given (MASTER_PLAN §8);
-- src/lib/api-auth.ts todayIsoDate() uses Europe/Lisbon too since T404.
--
-- Concurrency: each due rule is locked FOR UPDATE SKIP LOCKED (a second caller skips rules being
-- processed); occurrences are inserted with ON CONFLICT DO NOTHING against the primary key
-- (deterministic id) and the unique index below, so the TypeScript path (still active until T405)
-- and this function can run at the same time without duplicates or double deltas.
--
-- Differences from the TypeScript path (deliberate, documented in the T404 report):
--   * the goal / loan deltas only touch a goal / loan of the rule's family (TS did not check; a
--     missing loan made the TS delta fail silently, here it is skipped instead of aborting the run);
--   * a rule whose bank account / category no longer exists is skipped with a NOTICE (TS: per-rule error);
--   * created_by NULL → the family's first owner with a user_id (TS used the calling user); a rule with
--     no such user is skipped with a NOTICE;
--   * more than 5000 due occurrences of one rule: progress is kept and the next call continues
--     (TS returned an error and left next_execution_date unchanged);
--   * there is no end_date / active flag on recurring_transactions (the API validates end_date but
--     never stores it), so every rule with next_execution_date <= today is due, as in the TS code.
--
-- The unique index is created ONLY if there are no duplicates (as SQL 15): otherwise a NOTICE is
-- raised, nothing fails and the rest of the file is applied — resolve the duplicates with the report
-- of SQL 21 (5a) and run this file again. materialize_recurring_v1 never creates duplicates itself
-- (it also checks for an existing occurrence before inserting), but only the index protects against
-- a concurrent TypeScript insert.
--
-- Idempotent: safe to re-run (ADD COLUMN IF NOT EXISTS, backfill WHERE anchor_day IS NULL,
-- CREATE … IF NOT EXISTS, CREATE OR REPLACE). Apply in the SQL Editor (one transaction), after SQL 21,
-- 21b and 21c, and BEFORE deploying the T404 code (it reads/writes anchor_day).
--
-- Rollback: supabase/sql/rollback/22_materialize_recurring_v1.sql (anchor_day stays).

-- ---------------------------------------------------------------------------- 1. anchor_day
alter table public.recurring_transactions add column if not exists anchor_day smallint;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'recurring_transactions_anchor_day_check'
                    and conrelid = 'public.recurring_transactions'::regclass) then
    alter table public.recurring_transactions
      add constraint recurring_transactions_anchor_day_check check (anchor_day between 1 and 31) not valid;
  end if;
end
$$;

-- The day of next_execution_date is the best anchor we have for existing rules (a rule already
-- clamped to 28 Feb keeps day 28: fix those by hand if needed, e.g. set anchor_day = 31).
update public.recurring_transactions
   set anchor_day = extract(day from next_execution_date)::smallint
 where anchor_day is null
   and next_execution_date is not null;

alter table public.recurring_transactions validate constraint recurring_transactions_anchor_day_check;

-- ---------------------------------------------------------------------------- 2. unique occurrence
do $$
begin
  if exists (
    select 1 from public.transactions
     where recurring_id is not null
     group by recurring_id, recurring_occurrence_date
    having count(*) > 1
  ) then
    raise notice 'Existem ocorrencias recorrentes duplicadas (recurring_id, recurring_occurrence_date); indice unico transactions_recurring_occurrence_uidx NAO criado. Ver o relatorio 5a do SQL 21, resolver manualmente e voltar a correr este ficheiro.';
  else
    create unique index if not exists transactions_recurring_occurrence_uidx
      on public.transactions (recurring_id, recurring_occurrence_date)
      where recurring_id is not null;
  end if;
end
$$;

-- ---------------------------------------------------------------------------- 3. helpers
-- normalizeFrequency + parseFrequency of src/lib/recurrence.ts → (interval, unit).
create or replace function public.recurrence_parse_frequency_v1(
  p_frequency text,
  out interval_count integer,
  out unit text
)
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_raw text := lower(regexp_replace(coalesce(p_frequency, ''), '^\s+|\s+$', '', 'g'));
  v_match text[];
begin
  interval_count := 1;
  unit := 'month';
  if v_raw = '' then
    return;
  end if;

  v_match := coalesce(
    regexp_match(v_raw, '^every:(\d+):(day|days|week|weeks|month|months|year|years)$'),
    regexp_match(v_raw, '^every\s+(\d+)\s+(day|days|week|weeks|month|months|year|years)$')
  );
  if v_match is not null then
    interval_count := greatest(1, least(v_match[1]::numeric, 9999))::integer;
    unit := regexp_replace(v_match[2], 's$', '');
    return;
  end if;

  case v_raw
    when 'daily' then unit := 'day';
    when 'weekly' then unit := 'week';
    when 'monthly' then unit := 'month';
    when 'quarterly' then interval_count := 3;
    when 'yearly' then unit := 'year';
    else null;
  end case;
end;
$function$;

-- nextOccurrenceDate of src/lib/recurrence.ts.
create or replace function public.recurrence_next_occurrence_v1(
  p_current date,
  p_frequency text,
  p_anchor_day integer
)
returns date
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_interval integer;
  v_unit text;
  v_anchor integer;
  v_first date;
  v_last_day integer;
begin
  if p_current is null then
    return null;
  end if;
  select f.interval_count, f.unit into v_interval, v_unit
    from public.recurrence_parse_frequency_v1(p_frequency) f;

  if v_unit = 'day' then
    return p_current + v_interval;
  elsif v_unit = 'week' then
    return p_current + v_interval * 7;
  end if;

  v_anchor := least(31, greatest(1, coalesce(p_anchor_day, extract(day from p_current)::integer)));
  v_first := (date_trunc('month', p_current)
              + make_interval(months => case when v_unit = 'year' then v_interval * 12 else v_interval end))::date;
  v_last_day := extract(day from (v_first + interval '1 month' - interval '1 day'))::integer;
  return v_first + (least(v_anchor, v_last_day) - 1);
end;
$function$;

-- recurringOccurrenceId of src/server/recurring/occurrence-id.ts: SHA-256 of
-- '<recurring id>:<YYYY-MM-DD>:<bank account id>', first 32 hex digits, hex[12] = '5',
-- hex[16] = (hex[16] & 3) | 8 (0-based positions, as the TypeScript).
create or replace function public.recurring_occurrence_id_v1(
  p_recurring_id uuid,
  p_occurrence_date date,
  p_bank_account_id uuid
)
returns uuid
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_hex text;
  v_nibble integer;
begin
  v_hex := substr(encode(sha256(convert_to(
             format('%s:%s:%s', p_recurring_id, to_char(p_occurrence_date, 'YYYY-MM-DD'), p_bank_account_id),
             'UTF8')), 'hex'), 1, 32);
  v_hex := overlay(v_hex placing '5' from 13 for 1);
  v_nibble := strpos('0123456789abcdef', substr(v_hex, 17, 1)) - 1;
  v_hex := overlay(v_hex placing to_hex((v_nibble & 3) | 8) from 17 for 1);
  return v_hex::uuid;
end;
$function$;

-- ---------------------------------------------------------------------------- 4. executor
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
  v_label text;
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
  v_has_accounts_table boolean := to_regclass('public.accounts') is not null;
  v_accounts_has_type boolean;
begin
  v_accounts_has_type := v_has_accounts_table and exists (
    select 1 from pg_catalog.pg_attribute a
     where a.attrelid = to_regclass('public.accounts') and a.attname = 'type' and a.attnum > 0 and not a.attisdropped
  );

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
    v_label := coalesce(v_category_name, 'Recurring');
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

    -- Legacy mirror in public.accounts (transactions.account_id → accounts in the legacy schema),
    -- as create_transaction_v1 does; no-op when it exists or the table is gone.
    if v_has_accounts_table then
      if v_accounts_has_type then
        execute 'insert into public.accounts (id, name, type) values ($1, $2, ''personal'') on conflict do nothing'
          using v_account.id, v_account.name;
      else
        execute 'insert into public.accounts (id, name) values ($1, $2) on conflict do nothing'
          using v_account.id, v_account.name;
      end if;
    end if;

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
          id, family_id, bank_account_id, account_id, assigned_to,
          amount, type, category_id, category, description, date, created_by, user_id,
          goal_id, goal_move_type, transfer_id, transfer_side, loan_id,
          recurring_id, recurring_occurrence_date
        ) values (
          public.recurring_occurrence_id_v1(r.id, v_date, r.bank_account_id),
          r.family_id, r.bank_account_id, r.bank_account_id, r.assigned_to,
          v_amount, v_type::public.transaction_kind, r.category_id, v_label,
          case when v_base = '' then v_marker else v_base || ' ' || v_marker end,
          v_date, v_user, v_user,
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

-- ---------------------------------------------------------------------------- 5. privileges
revoke all on function public.recurrence_parse_frequency_v1(text) from public, anon, authenticated;
grant execute on function public.recurrence_parse_frequency_v1(text) to service_role;
revoke all on function public.recurrence_next_occurrence_v1(date, text, integer) from public, anon, authenticated;
grant execute on function public.recurrence_next_occurrence_v1(date, text, integer) to service_role;
revoke all on function public.recurring_occurrence_id_v1(uuid, date, uuid) from public, anon, authenticated;
grant execute on function public.recurring_occurrence_id_v1(uuid, date, uuid) to service_role;
revoke all on function public.materialize_recurring_v1(date, uuid) from public, anon, authenticated;
grant execute on function public.materialize_recurring_v1(date, uuid) to service_role;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------- 6. checks (read only)
-- Unique index present? (absent → duplicates; see the NOTICE above)
--   select to_regclass('public.transactions_recurring_occurrence_uidx');
-- Rules whose anchor_day was taken from an already clamped date (28/29/30 at month end): review by hand.
--   select id, next_execution_date, anchor_day, frequency from public.recurring_transactions
--    where anchor_day >= 28 and anchor_day = extract(day from (date_trunc('month', next_execution_date) + interval '1 month - 1 day'));
-- Dry run in staging (rolls back): begin; select public.materialize_recurring_v1(); … inspect …; rollback;
