-- Reviewer, 10 Dec 2026 (R69, R209): the late card's proof and «✓ خلصت، قفّلها» / «✕ ألغ المهمة» go to testers first.
-- One server serves the Test build and the live store build, so every new server path waits on
-- feature_on_for('late_card_close', …) until `ship --live` turns the row on for everyone (the owner's "all companies").
update public.features set testing = true where key = 'late_card_close';

-- «يحتاجك»: a seat the feature is off for keeps the note row (its old late card doesn't show the proof)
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
     and t.created_at > now() - interval '30 days'
  union all
  select 'evidence', y.task_id, null::uuid, y.at from (
    select distinct on (e.task_id) e.task_id, e.created_at as at
      from public.done_evidence e
      join public.tasks t on t.id = e.task_id
     where e.state = 'open'
       and t.status in ('assigned', 'in_progress', 'blocked', 'returned')
       and (t.owner_id = p_profile or e.profile_id = p_profile)
       -- one item per task: a late card of mine about it already carries the words (R106); every reader of this list
       -- (the app's rows, WhatsApp's cards, the report) skips the same notes
       -- (the giver of a note found elsewhere hears it as an alert and answers it on the task page or his late card)
       and not (public.feature_on_for('late_card_close', p_profile)
                and exists (select 1 from public.decisions d
                             where d.task_id = e.task_id and d.manager_id = p_profile and d.status = 'pending' and d.details ? 'escalation'))
     order by e.task_id, e.created_at desc
  ) y;
$$;
revoke all on function public.needs_you_items(uuid) from public, anon, authenticated;

-- answer_escalation: close / cancel only where the feature is on
do $do$
declare
  def text := pg_get_functiondef('public.answer_escalation(uuid, text, uuid)'::regprocedure);
  anchor text := $q$  if me is null then raise exception 'Not signed in'; end if;
  select task_id into task_id_ from public.decisions where id = p_decision;$q$;
begin
  if position('late_card_close' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'answer_escalation changed shape: patch it by hand'; end if;
  execute replace(def, anchor, $q$  if me is null then raise exception 'Not signed in'; end if;
  if not public.feature_on_for('late_card_close', me) then
    raise exception 'Not available yet · لسه ما وصلتك هالميزة' using errcode = '42501';
  end if;
  select task_id into task_id_ from public.decisions where id = p_decision;$q$);
end;
$do$;
-- «رجّعها» brings the late card back too (QA, 10 Dec 2026): cancel_task's own trigger (tell_escalated_when_done) settles
-- the late cards before cancel_task lists what to bring back, so the card's cancel adds them to that list itself
do $do$
declare
  def text := pg_get_functiondef('public.answer_escalation(uuid, text, uuid)'::regprocedure);
  anchor text := $q$    perform public.cancel_task(t.id);
    return jsonb_build_object('result', 'cancelled');$q$;
begin
  if position('late cards this cancel settled' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'answer_escalation cancel changed shape: patch it by hand'; end if;
  execute replace(def, anchor, $q$    perform public.cancel_task(t.id);
    -- the late cards this cancel settled come back with «رجّعها» (restore_task → reopen_restored_decisions)
    update public.activity_log l
       set undo_payload = jsonb_set(coalesce(l.undo_payload, '{}'::jsonb), '{restore,decisions}',
             coalesce(l.undo_payload -> 'restore' -> 'decisions', '[]'::jsonb)
             || coalesce((select jsonb_agg(x.id) from public.decisions x
                           where x.task_id = t.id and x.details ? 'escalation' and x.status = 'expired' and x.resolved_at = now()), '[]'::jsonb))
     where l.id = (select id from public.activity_log where task_id = t.id and action = 'task_cancelled' and undone_at is null
                    order by created_at desc limit 1);
    return jsonb_build_object('result', 'cancelled');$q$);
end;
$do$;