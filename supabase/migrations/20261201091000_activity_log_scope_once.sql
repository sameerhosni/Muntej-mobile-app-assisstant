-- Follow-up to 20261201090000: a manager (not admin) in a busy company still waited ~6 s, because «is this person on
-- my team» (is_manager_of) and «can I see this task» (can_see_task) ran per row, ~7 ms each. Both are now worked out
-- once per query: the people under you, and the tasks you can see in your company. Same answers as before:
--   is_manager_of(s)  = same company and (admin, or s is below you)   -> admin flag, or s in my_team_ids()
--   can_see_task(t)   = owner/giver/helper is you, owner is managed by you, giver is below you, or it names you
--                                                                       -> t in my_visible_task_ids()

create or replace function public.my_team_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(p.id), '{}')
    from public.profiles p
   where p.account_id = public.current_account_id()
     and public.is_below(p.id, public.current_profile_id());
$$;

create or replace function public.my_visible_task_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  with me as materialized (
    select public.current_profile_id() as pid, public.current_account_id() as acc, public.is_admin() as adm,
           public.my_team_ids() as team
  )
  select coalesce(array_agg(t.id), '{}')
    from public.tasks t
    join public.profiles o on o.id = t.owner_id
    cross join me
   where o.account_id = me.acc
     and (
       t.owner_id = me.pid
       or t.assigner_id = me.pid
       or t.helper_id = me.pid
       or me.adm                              -- is_manager_of(owner): admins manage everyone in the company
       or t.owner_id = any (me.team)          -- is_manager_of(owner): your team's
       or t.assigner_id = any (me.team)       -- is_below(giver, you): your team gave it
       or me.pid = any (t.mentioned_ids)      -- it names you
     );
$$;

revoke all on function public.my_team_ids() from public, anon;
revoke all on function public.my_visible_task_ids() from public, anon;
grant execute on function public.my_team_ids() to authenticated, service_role;
grant execute on function public.my_visible_task_ids() to authenticated, service_role;

drop policy if exists activity_select on public.activity_log;
create policy activity_select on public.activity_log
  for select to authenticated
  using (
    account_id = (select public.current_account_id())
    and (
      actor_id = (select public.current_profile_id())
      or subject_id = (select public.current_profile_id())
      or (subject_id is not null and ((select public.is_admin()) or subject_id = any ((select public.my_team_ids())::uuid[])))
      or (task_id is not null and task_id = any ((select public.my_visible_task_ids())::uuid[]))
    )
  );
