-- Owner, 30 Nov 2026: "I found you changed the deadline without any approval from the owner, let the consultant fix
-- this gap in the whole system". Muntej never changes a due date by itself (autopilot no longer moves your own late
-- tasks: it reminds you, and you pick the date). Here:
--  1. shift_task_due (an objective's new dates, «وزّعها») tells each task's doer and giver what moved and to when.
--  2. original_due / restore_original_due: a task Saree3 moved before («أجّلتها…») can go back to its first date.
--  3. answer_task_detail: the person doing their own task (no giver) can set its new date from WhatsApp too.

-- ─── 1. objective re-timing: everyone on the task is told ─────────────────────
create or replace function public.shift_task_due(p_task uuid, new_due timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  t public.tasks;
  ratio double precision;
  obj text;
  obj_ar text;
  person uuid;
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null or new_due is null or t.due_at is not distinct from new_due then
    return;
  end if;
  update public.tasks set due_at = new_due, expected_close_at = new_due where id = p_task;
  if t.due_at is not null and t.due_at > now() and new_due > now() then
    ratio := extract(epoch from (new_due - now())) / greatest(extract(epoch from (t.due_at - now())), 1);
    update public.followups f
       set scheduled_at = least(now() + (f.scheduled_at - now()) * ratio, new_due)
     where f.task_id = p_task and f.status = 'scheduled' and f.scheduled_at > now();
  end if;
  select title, coalesce(title_ar, title) into obj, obj_ar from public.objectives where id = t.objective_id;
  -- one log row per person on the task (the doer, and the giver when that is someone else): the change-notice
  -- trigger turns each into «أحمد: غيّر موعد «X» للخميس 4 ديسمبر (تغيّرت مواعيد الهدف)» for them
  foreach person in array array_remove(array[t.owner_id, case when t.assigner_id is distinct from t.owner_id then t.assigner_id end], null) loop
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', me, person, t.id, 'due_changed',
            format('Moved "%s" to %s', t.title, to_char(new_due at time zone 'Asia/Riyadh', 'Dy DD Mon')),
            format('غيّر موعد «%s» لـ %s', t.title, to_char(new_due at time zone 'Asia/Riyadh', 'DD/MM')),
            format('The objective "%s" changed its dates (was %s)', coalesce(obj, ''), to_char(t.due_at at time zone 'Asia/Riyadh', 'DD/MM')),
            false);
  end loop;
end;
$$;
revoke all on function public.shift_task_due(uuid, timestamptz) from public, anon, authenticated;

-- ─── 2. the date before Saree3 moved it ──────────────────────────────────────
-- The first «أجّلت…» (activity_log due_moved, written by the old autopilot) since the task's date was last put back.
create or replace function public.original_due(p_task uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  t public.tasks;
  since timestamptz;
  why text;
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null or t.status in ('done', 'cancelled') then return null; end if;
  if me is distinct from t.owner_id and me is distinct from t.assigner_id and not public.is_manager_of(t.owner_id) then
    return null;
  end if;
  select max(created_at) into since from public.activity_log where task_id = p_task and action = 'due_restored';
  select reason into why from public.activity_log
   where task_id = p_task and action = 'due_moved' and actor_type = 'muntej' and created_at > coalesce(since, '-infinity')
   order by created_at limit 1;
  if why is null then return null; end if;
  return nullif(substring(why from '\(was ([^)]+)\)'), '')::timestamptz;
exception when others then
  return null;
end;
$$;
revoke all on function public.original_due(uuid) from public, anon;
grant execute on function public.original_due(uuid) to authenticated;

create or replace function public.restore_original_due(p_task uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  t public.tasks;
  first_due timestamptz := public.original_due(p_task);
begin
  if me is null then raise exception 'Not signed in'; end if;
  select * into t from public.tasks where id = p_task;
  if t.id is null then raise exception 'Task not found'; end if;
  if first_due is null then raise exception 'Nothing to put back'; end if;
  update public.tasks set due_at = first_due, expected_close_at = first_due where id = p_task;
  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
  values ('user', me, coalesce(t.owner_id, me), t.id, 'due_restored',
          format('Put "%s" back to its first date: %s', t.title, to_char(first_due at time zone 'Asia/Riyadh', 'Dy DD Mon')),
          format('رجّع «%s» لموعدها الأصلي: %s', t.title, to_char(first_due at time zone 'Asia/Riyadh', 'DD/MM')),
          format('Saree3 had moved it by himself (was %s)', t.due_at), false);
  return first_due;
end;
$$;
revoke all on function public.restore_original_due(uuid) from public, anon;
grant execute on function public.restore_original_due(uuid) to authenticated;

-- ─── 3. your own task's new date from WhatsApp («📅 موعد جديد» under a late reminder) ─
create or replace function public.answer_task_detail(p_task uuid, p_what text, p_text text default null, p_due timestamptz default null, p_none boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  t public.tasks;
  who_en text;
  who_ar text;
  said_en text;
  said_ar text;
  asker uuid;
begin
  if me is null then raise exception 'Not signed in'; end if;
  select * into t from public.tasks where id = p_task;
  if t.id is null then raise exception 'Task not found'; end if;
  -- the giver (or an admin of the company); a task with no giver belongs to the person doing it
  if t.assigner_id is distinct from me and not (t.assigner_id is null and t.owner_id = me)
     and not (public.is_admin() and public.same_account(t.owner_id)) then
    raise exception 'Only who gave this task can answer that';
  end if;
  if p_what not in ('due', 'doneDef', 'budget') then raise exception 'Unknown detail'; end if;
  select split_part(full_name, ' ', 1), split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1)
    into who_en, who_ar from public.profiles where id = me;

  if p_none then
    if p_what = 'due' then raise exception 'A task needs a due date'; end if;
    said_en := case p_what when 'budget' then 'there''s no budget for it' else 'nothing more is needed to call it done' end;
    said_ar := case p_what when 'budget' then 'ما لها ميزانية' else 'ما يحتاج شي زيادة عشان تعتبر خالصة' end;
  elsif p_what = 'due' then
    if p_due is null then raise exception 'Which date?'; end if;
    update public.tasks set due_at = p_due, expected_close_at = p_due where id = t.id;
    said_en := 'set the due date: ' || to_char(p_due at time zone 'Asia/Riyadh', 'Dy DD Mon, HH12:MI AM');
    said_ar := 'حطّ الموعد: ' || to_char(p_due at time zone 'Asia/Riyadh', 'DD/MM HH24:MI');
  else
    if coalesce(trim(p_text), '') = '' then raise exception 'Nothing to save'; end if;
    if p_what = 'doneDef' then
      update public.tasks set definition_of_done = left(trim(p_text), 1000) where id = t.id;
      said_en := 'set when it counts as done: ' || left(trim(p_text), 120);
      said_ar := 'حطّ تعريف الإنجاز: ' || left(trim(p_text), 120);
    else
      update public.tasks set budget = left(trim(p_text), 200) where id = t.id;
      said_en := 'set the budget: ' || left(trim(p_text), 120);
      said_ar := 'حطّ الميزانية: ' || left(trim(p_text), 120);
    end if;
  end if;

  select a.subject_id into asker from public.alerts a
   where a.profile_id = me and a.kind = 'detail_asked' and a.task_id = t.id and a.dedupe_key like 'ask:' || t.id || ':' || p_what || ':%'
   order by a.created_at desc limit 1;
  asker := coalesce(asker, t.owner_id);
  update public.alerts set read_at = coalesce(read_at, now())
   where profile_id = me and kind = 'detail_asked' and task_id = t.id and dedupe_key like 'ask:' || t.id || ':' || p_what || ':%';

  if asker is not null and asker <> me then
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (asker, 'request_answered', me, t.id,
            left(format('%s %s', who_en, said_en), 200), format('"%s"', t.title),
            left(format('%s %s', who_ar, said_ar), 200), format('«%s»', t.title),
            'answered:' || t.id || ':' || p_what || ':' || extract(epoch from now())::bigint)
    on conflict (dedupe_key) do nothing;
  end if;
  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, undoable)
  values ('user', me, me, t.id, 'detail_answered', format('Answered: %s', said_en), format('جاوب: %s', said_ar), false);
  return said_ar;
end;
$$;
revoke all on function public.answer_task_detail(uuid, text, text, timestamptz, boolean) from public, anon;
grant execute on function public.answer_task_detail(uuid, text, text, timestamptz, boolean) to authenticated;

-- Reviewer, 30 Nov: WhatsApp «📅 موعد جديد» acts as the seat that owns the task (R162), not the company the login
-- last opened in the app. Service role only, like cancel_task_as.
create or replace function public.answer_task_detail_as(p_actor uuid, p_task uuid, p_what text, p_text text default null, p_due timestamptz default null, p_none boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  acct uuid;
begin
  select user_id, account_id into uid, acct from public.profiles where id = p_actor;
  if uid is null then
    raise exception 'No signed-in user behind this profile';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('muntej.acting_account', acct::text, true);
  return public.answer_task_detail(p_task, p_what, p_text, p_due, p_none);
end;
$$;
revoke all on function public.answer_task_detail_as(uuid, uuid, text, text, timestamptz, boolean) from public, anon, authenticated;

-- Reviewer, 30 Nov: the task page says «بذكّرك …» on a late task only when a reminder will really come: how many late
-- reminders went out for the current date (at most 2), and whether chasing is switched on for it.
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
   where task_id = p_task and key like 'chase:' || p_task || ':%' and created_at >= t.due_at;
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
