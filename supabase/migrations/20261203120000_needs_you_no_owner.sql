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
