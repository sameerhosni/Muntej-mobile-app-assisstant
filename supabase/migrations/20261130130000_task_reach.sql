-- Owner, 30 Nov 2026 (consultant item 4): a task given to someone Muntej can't reach (no app notifications on any of
-- their phones, no WhatsApp linked) used to be silently lost. The giver now sees «ما وصلت لفيصل للحين» on the task
-- with a button to send them a sign-in link. Only for whoever gave it, the doer's managers, or an admin.
create or replace function public.task_reach(p_task uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  t public.tasks;
  p public.profiles;
  has_push boolean;
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null or t.owner_id is null or t.owner_id = me then return null; end if;
  if me is distinct from t.assigner_id and not public.is_manager_of(t.owner_id) and not (public.is_admin() and public.same_account(t.owner_id)) then
    return null;
  end if;
  select * into p from public.profiles where id = t.owner_id;
  select exists (
    select 1 from public.push_tokens k join public.profiles q on q.id = k.profile_id
     where k.profile_id = p.id or (p.user_id is not null and q.user_id = p.user_id)
  ) into has_push;
  return jsonb_build_object(
    'seen', t.seen_at is not null,
    'push', has_push,
    'whatsapp', coalesce(p.whatsapp_connected, false),
    'signed_in', p.user_id is not null,
    'phone', p.phone
  );
end;
$$;
revoke all on function public.task_reach(uuid) from public, anon;
grant execute on function public.task_reach(uuid) to authenticated;
