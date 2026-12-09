-- The due-time reminder is the first of at most 2 (owner, 9 Dec 2026: "maximum 1 or 2 times"; the autopilot counts the
-- `late:<task>:<due>` mark since R205). The task page's «next» line reads this count, so it never promises a 3rd.
create or replace function public.late_reminders(p_task uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  t public.tasks;
  boss uuid;
  sent int;
  off boolean := false;
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null or t.due_at is null then return null; end if;
  if me is distinct from t.owner_id and me is distinct from t.assigner_id and not public.is_manager_of(t.owner_id) then
    return null;
  end if;
  select count(*) into sent from public.autopilot_marks
   where task_id = p_task and created_at >= t.due_at
     and (key like 'chase:' || p_task || ':%' or key = 'late:' || p_task || ':' || (to_jsonb(t.due_at) #>> '{}'));
  if t.assigner_id is not null and t.assigner_id <> t.owner_id then
    select manager_id into boss from public.profiles where id = t.owner_id;
    select bool_or(coalesce(rules ->> 'chase_late', 'true') = 'false') into off
      from public.autopilot_prefs where profile_id in (coalesce(boss, t.assigner_id), t.assigner_id);
  end if;
  return jsonb_build_object('sent', sent, 'on', not coalesce(off, false));
end;
$$;
revoke all on function public.late_reminders(uuid) from public, anon;
grant execute on function public.late_reminders(uuid) to authenticated;
