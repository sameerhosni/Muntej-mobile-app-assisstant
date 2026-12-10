-- The «رجعت مفتوحة» alert keeps the giver's old key (closed_by_reply_undone:<log>, read by QA and anything older);
-- the doer's own copy (added for the late card) gets :owner. Everything else as 20261210120000.
create or replace function public.evidence_close_undone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.action <> 'closed_by_reply' or old.undone_at is not null or new.undone_at is null or new.task_id is null then
    return new;
  end if;
  update public.done_evidence set state = 'undone' where log_id = new.id;
  update public.alerts set read_at = now() where dedupe_key like 'closed_by_reply:' || new.id || ':%' and read_at is null;
  update public.alerts set read_at = now()
   where task_id = new.task_id and kind = 'new_submission' and dedupe_key like 'review:%' and read_at is null
     and created_at >= new.created_at - interval '5 seconds';
  -- the late cards this close settled wait again at the same level; the ladder goes on from where it was (owner,
  -- 10 Dec 2026), and nobody is told "done" twice
  perform set_config('muntej.escalation_ok', 'on', true);
  -- (the note is 'undone' now: the card comes back without the proof, unless another note is open for the task)
  update public.decisions d
     set status = 'pending', resolved_by = null, resolved_at = null,
         details = (d.details - 'answer' - 'close_log' - 'evidence')
                   || coalesce((select jsonb_build_object('evidence', public.evidence_card_json(e))
                                  from public.done_evidence e where e.task_id = t.id and e.state = 'open'
                                 order by e.created_at desc limit 1), '{}'::jsonb)
    from public.tasks t
   where t.id = new.task_id and d.task_id = t.id and d.details ? 'escalation'
     and d.status in ('expired', 'finished')
     and d.resolved_at between new.created_at - interval '5 seconds' and new.created_at + interval '30 seconds'
     and t.status in ('assigned', 'in_progress', 'blocked', 'returned')
     and (d.details -> 'escalation' ->> 'due_at')::timestamptz is not distinct from t.due_at
     and (d.details -> 'escalation' ->> 'owner_id')::uuid is not distinct from t.owner_id;
  update public.task_escalations set done_told_at = null
   where task_id = new.task_id and done_told_at between new.created_at - interval '5 seconds' and new.created_at + interval '30 seconds';
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
  select x.pid, 'changed_for_you', new.actor_id, t.id,
         left(format('"%s" is open again: the close was undone', t.title), 200), '',
         left(format('«%s» رجعت مفتوحة: تراجعوا عن قفلها', t.title), 200), '',
         'closed_by_reply_undone:' || new.id || x.sfx
    from public.tasks t
    cross join lateral (select t.assigner_id as pid, ''::text as sfx union select t.owner_id, ':owner' where t.owner_id is distinct from t.assigner_id) x
   where t.id = new.task_id and x.pid is not null
     and not public.same_login(x.pid, new.actor_id)
  on conflict (dedupe_key) do nothing;
  return new;
end;
$$;
