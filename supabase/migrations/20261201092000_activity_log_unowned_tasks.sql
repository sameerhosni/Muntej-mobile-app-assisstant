-- Follow-up to 20261201090000/091000: a task nobody owns yet has its company from its giver, so its activity rows
-- stay visible to the giver (and their managers) exactly as before. The admin shortcut covers owned tasks only, as
-- can_see_task did (is_manager_of(null owner) is false).
--
-- On purpose (reviewer, 1 Dec 2026): a row is filed under the company of the person it is about. If someone acts from
-- one company seat on a person in another company (two seats of one login), the row shows in that person's company,
-- where the same login also has a seat (switch company to see it). Before this, no such row existed (checked: 0 rows
-- across all profiles, including the 4 two-seat logins).

create or replace function public.activity_log_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- always recomputed, so a caller can't place a row in another company
  new.account_id := coalesce(
    (select p.account_id from public.profiles p where p.id = new.subject_id),
    (select p.account_id from public.profiles p where p.id = new.actor_id),
    (select p.account_id from public.tasks t join public.profiles p on p.id = coalesce(t.owner_id, t.assigner_id) where t.id = new.task_id)
  );
  return new;
end;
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
    join public.profiles o on o.id = coalesce(t.owner_id, t.assigner_id)
    cross join me
   where o.account_id = me.acc
     and (
       t.owner_id = me.pid
       or t.assigner_id = me.pid
       or t.helper_id = me.pid
       or (me.adm and t.owner_id is not null) -- is_manager_of(owner): admins manage everyone in the company
       or t.owner_id = any (me.team)          -- is_manager_of(owner): your team's
       or t.assigner_id = any (me.team)       -- is_below(giver, you): your team gave it
       or me.pid = any (t.mentioned_ids)      -- it names you
     );
$$;

-- rows on unowned tasks that got no company the first time
update public.activity_log set account_id = null where account_id is null and task_id is not null;
