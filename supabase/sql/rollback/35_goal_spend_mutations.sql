-- Do not remove the audit trail after an expense has been edited/deleted.
do $$ begin
  if to_regclass('public.goal_spend_mutation_audit') is not null then
    if exists(select 1 from public.goal_spend_mutation_audit) then
      raise exception 'Goal expense audit history exists; keep the migration installed.';
    end if;
  end if;
end $$;
drop function if exists public.mutate_goal_spend_v1(uuid,uuid,uuid,jsonb);
drop table if exists public.goal_spend_mutation_audit;
notify pgrst,'reload schema';
