-- Owner, 3 Dec 2026 (R185): a task made in the chat that still has nobody on it waits in «يحتاجك» for whoever made it
-- (the app, «وش يحتاجني» on WhatsApp and the morning report all read this one list, so the number stays one).
-- Only tasks typed or said in the chat, from the last 30 days; tasks found in tools have their own list.
create or replace function public.needs_you_items(p_profile uuid)
returns table (kind text, task_id uuid, decision_id uuid, at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select 'request', d.task_id, d.id, d.created_at
    from public.decisions d
   where d.manager_id = p_profile and d.status = 'pending'
  union all
  select 'review', t.id, null::uuid, t.updated_at
    from public.tasks t
   where t.status = 'submitted' and t.owner_id is distinct from p_profile
     and (t.assigner_id = p_profile
          or exists (select 1 from public.reviews r where r.task_id = t.id and r.reviewer_id = p_profile and r.decision is null))
  union all
  select x.kind, x.task_id, null::uuid, x.at from (
    select distinct on (a.kind, a.task_id)
           case a.kind when 'cancel_asked' then 'cancel' when 'detail_asked' then 'question' else 'comment' end as kind,
           a.task_id, a.created_at as at
      from public.alerts a
      join public.tasks t on t.id = a.task_id
     where a.profile_id = p_profile and a.read_at is null
       and a.kind in ('cancel_asked', 'detail_asked', 'task_comment')
       and a.created_at > now() - interval '14 days'
       and t.status not in ('done', 'cancelled')
     order by a.kind, a.task_id, a.created_at desc
  ) x
  union all
  select 'owner', t.id, null::uuid, t.created_at
    from public.tasks t
   where t.assigner_id = p_profile and t.owner_id is null and t.status = 'draft'
     and t.source in ('text', 'voice')
     and t.created_at > now() - interval '30 days';
$$;
revoke all on function public.needs_you_items(uuid) from public, anon, authenticated;

-- «🙋 عندي» / a name under «ما لها مسؤول» on WhatsApp, as THIS seat (whichever company the login last opened in the
-- app — reviewer, 3 Dec 2026, R162): only someone the seat may give work to, only while the task has no owner
create or replace function public.set_task_owner_as(p_actor uuid, p_task uuid, p_owner uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  acct uuid;
  t record;
begin
  select user_id, account_id into uid, acct from public.profiles where id = p_actor;
  if uid is null then
    raise exception 'No signed-in user behind this profile';
  end if;
  select id, owner_id, assigner_id, status into t from public.tasks where id = p_task;
  if t.id is null then return 'gone'; end if;
  if t.owner_id is not null then return 'owned'; end if;
  if t.status in ('done', 'cancelled') then return 'closed'; end if;
  -- only whoever gave it, or an admin of that company (reviewer, 3 Dec 2026, R25)
  if t.assigner_id is distinct from p_actor and not exists (
       select 1 from public.profiles a join public.profiles g on g.account_id = a.account_id
        where a.id = p_actor and a.role in ('admin', 'super_admin') and g.id = t.assigner_id) then
    return 'not_yours';
  end if;
  if p_owner <> p_actor and not exists (select 1 from public.assignable_for(p_actor) a where a = p_owner) then
    return 'not_allowed';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('muntej.acting_account', acct::text, true);
  perform public.update_task_from_chat(p_task, jsonb_build_object('owner_id', p_owner));
  return 'ok';
end;
$$;
revoke all on function public.set_task_owner_as(uuid, uuid, uuid) from public, anon, authenticated;

-- Saree3 tells people about it (testers first)
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('owner_pick', 'manager', now(), false, 'Who does it, in one tap',
   'مين يسويها، بلمسة وحدة',
   'A task with no owner shows «Me» and the people it names: one tap gives it. Tasks still without one wait in «Needs you».',
   'المهمة اللي ما لها مسؤول تطلع تحتها «عندي» والأسماء اللي فيها: لمسة وحدة وتروح له. واللي باقي بدون مسؤول ينتظرك في «يحتاجك».', -37)
on conflict (key) do nothing;
