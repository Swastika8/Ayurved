-- Hold follow-up reminders while the visit's day is covered by doctor leave; they go out if the leave is removed in time.
-- Patches the live function instead of repeating 009. To edit dispatch later, start from pg_get_functiondef, not from 009.
begin;
do $patch$
declare
  source text := pg_get_functiondef('clinic_private.dispatch(uuid,uuid,text,jsonb)'::regprocedure);
  due text := 'and (n.due_at is null or n.due_at<=today)';
begin
  if array_length(string_to_array(source,due),1) is distinct from 2 then
    raise exception 'dispatch is not the version from migration 009';
  end if;
  execute replace(source,due,due||'
          and not (n.kind=''followup-reminder'' and exists(select 1 from clinic_private.leaves l
            where l.archived_at is null and a.date between l.start_date and l.end_date))');
end;
$patch$;
commit;
