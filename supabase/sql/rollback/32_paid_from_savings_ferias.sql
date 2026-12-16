-- Rollback of SQL 32. Idempotent; no-op if SQL 31's column/table do not exist (already rolled back).
-- Unflags exactly the rows SQL 32 recorded (category_name = 'Férias 🏖️✈️'), deletes those backfill rows and
-- the sql32 per-family markers. Flags set by SQL 31 or in the app are not touched.
-- Run BEFORE rollback/31 (which drops the column and the table).

do $$
begin
  if to_regclass('public.paid_from_savings_backfill') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public'
                     and table_name = 'transactions' and column_name = 'paid_from_savings') then
    raise notice 'rollback 32: SQL 31 objects do not exist, nothing to do';
    return;
  end if;
  update public.transactions t
     set paid_from_savings = false
   where t.paid_from_savings
     and t.id in (select b.transaction_id from public.paid_from_savings_backfill b
                   where b.kind = 'flagged' and b.category_name = 'Férias 🏖️✈️');
  delete from public.paid_from_savings_backfill
   where (kind = 'flagged' and category_name = 'Férias 🏖️✈️')
      or (kind = 'done' and transaction_id = md5('sql32:' || family_id::text)::uuid);
end $$;
