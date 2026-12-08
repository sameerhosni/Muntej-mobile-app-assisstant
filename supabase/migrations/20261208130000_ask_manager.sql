-- «🙋 اطلبها من مديري» (owner, 8 Dec 2026, the approved picture): Arwa (manager Faisal) can't give her manager a task
-- (assign rules), so «مين يسويها؟» showed only herself. Now every owner picker offers ONE more line, for someone who can't
-- give their DIRECT manager work and has one: «🙋 اطلبها من مديري (فيصل)» · «توصله طلب، وهو يقرر».
--   the ask       request_task_from_manager: a task_request decision LINKED to the same task (details.task_ask), one
--                 pending per task (an index + the task row lock, R76). The task stays hers while it waits
--                 («⏳ تنتظر فيصل يقبلها · المهمة باسمك لين يرد»), and she can take it back (withdraw_manager_ask).
--   his answer    answer_manager_ask, only from the card's own buttons (R200: decision_task_ask_guard refuses any generic
--                 approve / decline / «خلصت أصلاً»):
--                   take     «آخذها»: the SAME task moves to him through edit_task (the checked hand-over: the assign
--                            rule as him, follow-ups to him, his deliverable step), and he becomes its giver
--                   give     «أعطيها لـ…»: to someone he may give work to (assignable_for), through the same path
--                   decline  «لا، مع السبب»: a short reason, which reaches her word for word; the task doesn't change
--                 A stale tap re-reads the task (R133/R199): closed → 'closed', the owner changed since → 'stale'.
--   she hears     «✅ فيصل أخذ «X». يوصلك خبر لما يخلصها.» / «فيصل ما أخذ «X»: «…»», and when it's done
--                 (tell_asker_when_done: an approved task_request on the task).
--   cleanup       a task that closes, is cancelled or changes hands while the ask waits settles it (R94), and his
--                 card leaves his lists at once (R164).
-- Every step is in activity_log; the hand-over itself is edit_task's undoable 'task_updated' row. Testers first
-- (features.ask_manager_picker, R69). Idempotent: safe to run twice. Apply as UTF-8 (R74).

-- ─── Saree3 tells testers about it (R69) ──────────────────────────────────────
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('ask_manager_picker', 'all', now(), true, 'Ask your manager to take a task',
   'اطلبها من مديرك',
   'Can''t give your manager a task? In «Who does it?» pick «🙋 Ask my manager»: they get a request and decide. The task stays yours until they answer.',
   'ما تقدر تعطي مديرك مهمة؟ من «مين يسويها؟» اختر «🙋 اطلبها من مديري»: يوصله طلب وهو يقرر، والمهمة باسمك لين يرد.', -40)
on conflict (key) do nothing;

-- ─── one waiting ask per task (R76) ───────────────────────────────────────────
create unique index if not exists decisions_one_task_ask on public.decisions (task_id)
  where status = 'pending' and type = 'task_request' and (details ? 'task_ask');

-- ─── whom the picker offers: your DIRECT manager, only when you can't give them work yourself ──
-- (never the manager's manager; nothing when you can assign them, have none, or the feature is off for you). R5: the
-- picker shows what the server says.
create or replace function public.my_ask_manager()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'id', m.id,
           'name', split_part(m.full_name, ' ', 1),
           'name_ar', split_part(coalesce(nullif(m.full_name_ar, ''), m.full_name), ' ', 1))
    from public.profiles me
    join public.profiles m on m.id = me.manager_id
   where me.id = public.current_profile_id()
     and m.account_id = me.account_id and m.status <> 'deleted' and m.role <> 'super_admin'
     and public.feature_on('ask_manager_picker')
     and not public.can_assign_to(m.id);
$$;
revoke all on function public.my_ask_manager() from public, anon;
grant execute on function public.my_ask_manager() to authenticated;

-- ─── the ask ──────────────────────────────────────────────────────────────────
-- p_base_owner: who the screen showed as its owner (R199); anything else since → 'moved_on', nothing sent.
-- Returns { result: 'sent' | 'already' | 'closed' | 'no_manager' | 'can_assign' | 'same' | 'moved_on', id, manager_id }.
create or replace function public.request_task_from_manager(p_task uuid, p_base_owner uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  t public.tasks;
  my public.profiles;
  mgr public.profiles;
  did uuid := gen_random_uuid();
  existing uuid;
  my_ar text;
  my_en text;
  mgr_ar text;
  when_ar text;
  when_en text;
begin
  if me is null then
    raise exception 'Not signed in';
  end if;
  if not public.feature_on('ask_manager_picker') then
    raise exception 'Asking your manager isn''t on for you yet';
  end if;
  -- one ask at a time per task: a second one waits here, then finds the first (R76)
  select * into t from public.tasks where id = p_task for update;
  if t.id is null or not (t.owner_id = me or (t.owner_id is null and t.assigner_id = me)) then
    raise exception 'Task not found';
  end if;
  if t.status in ('submitted', 'done', 'cancelled') then
    return jsonb_build_object('result', 'closed', 'status', t.status);
  end if;
  if p_base_owner is not null and t.owner_id is distinct from p_base_owner and t.owner_id is not null then
    return jsonb_build_object('result', 'moved_on');
  end if;
  select * into my from public.profiles where id = me;
  select * into mgr from public.profiles
   where id = my.manager_id and account_id = my.account_id and status <> 'deleted' and role <> 'super_admin';
  if mgr.id is null then
    return jsonb_build_object('result', 'no_manager');
  end if;
  if public.can_assign_to(mgr.id) then
    return jsonb_build_object('result', 'can_assign', 'manager_id', mgr.id);
  end if;
  if t.owner_id = mgr.id then
    return jsonb_build_object('result', 'same', 'manager_id', mgr.id);
  end if;
  select id into existing from public.decisions
   where task_id = t.id and type = 'task_request' and status = 'pending' and details ? 'task_ask';
  if existing is not null then
    return jsonb_build_object('result', 'already', 'id', existing, 'manager_id', mgr.id);
  end if;

  -- a task nobody has yet is hers while it waits (the screen promised «المهمة باسمك لين يرد»)
  if t.owner_id is null then
    update public.tasks set owner_id = me, status = case when status = 'draft' then 'assigned'::public.task_status else status end
     where id = t.id;
    t.owner_id := me;
  end if;

  my_ar := split_part(coalesce(nullif(my.full_name_ar, ''), my.full_name), ' ', 1);
  my_en := split_part(my.full_name, ' ', 1);
  mgr_ar := split_part(coalesce(nullif(mgr.full_name_ar, ''), mgr.full_name), ' ', 1);
  when_ar := case when t.due_at is null then '' else format(' (موعدها %s)', public.task_edit_when(t.due_at, true)) end;
  when_en := case when t.due_at is null then '' else format(' (due %s)', public.task_edit_when(t.due_at, false)) end;

  -- his alert first, under the key the generic «قرار ينتظرك» would use, so that one adds nothing (one alert, R34);
  -- it waits on him, so it goes at once (decision_waiting is in PRAYER_SKIP_KINDS, R36)
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
  values (
    mgr.id, 'decision_waiting', me, t.id,
    left(format('🙋 %s asks you to take "%s"%s', my_en, t.title, when_en), 200),
    'Take it, give it to someone, or say no with a reason.',
    left(format('🙋 طلب من %s: تاخذ «%s»%s', my_ar, t.title, when_ar), 200),
    'آخذها، أعطيها لأحد، أو لا مع السبب.',
    'decision:' || did)
  on conflict (dedupe_key) do nothing;

  insert into public.decisions (id, task_id, manager_id, requested_by, type, title, title_ar, details, recommendation, recommendation_ar)
  values (
    did, t.id, mgr.id, me, 'task_request',
    left(format('🙋 %s asks you to take "%s"%s', my_en, t.title, when_en), 200),
    left(format('🙋 طلب من %s: تاخذ «%s»%s', my_ar, t.title, when_ar), 200),
    jsonb_build_object('task_ask', true, 'title', t.title, 'due_at', t.due_at, 'owner_id', t.owner_id,
                       'asker_ar', my_ar, 'asker_en', my_en),
    format('It stays with %s until you answer.', my_en),
    format('تبقى عند %s لين ترد.', my_ar))
  on conflict do nothing;
  if not found then
    delete from public.alerts where dedupe_key = 'decision:' || did;
    select id into existing from public.decisions
     where task_id = t.id and type = 'task_request' and status = 'pending' and details ? 'task_ask';
    return jsonb_build_object('result', 'already', 'id', existing, 'manager_id', mgr.id);
  end if;

  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
  values ('user', me, mgr.id, t.id, 'task_ask_sent',
          left(format('Asked %s to take "%s"', split_part(mgr.full_name, ' ', 1), t.title), 500),
          left(format('طلبت من %s ياخذ «%s»', mgr_ar, t.title), 500),
          'Can''t give the direct manager a task: asked them instead (they decide)', false);
  return jsonb_build_object('result', 'sent', 'id', did, 'manager_id', mgr.id);
end;
$$;
revoke all on function public.request_task_from_manager(uuid, uuid) from public, anon;
grant execute on function public.request_task_from_manager(uuid, uuid) to authenticated;

-- ─── his answer ───────────────────────────────────────────────────────────────
-- p_choice: 'take' | 'give' (p_owner) | 'decline' (p_reason). Returns { result: 'taken' | 'given' | 'declined' |
-- 'already' | 'closed' | 'stale' | 'not_allowed' | 'same' | 'need_reason', owner_id, log_id }.
create or replace function public.answer_manager_ask(p_decision uuid, p_choice text, p_owner uuid default null, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  tid uuid;
  t public.tasks;
  d public.decisions;
  det jsonb;
  target uuid;
  why text;
  me_ar text;
  me_en text;
  to_ar text;
  to_en text;
  ttl text;
  res jsonb;
begin
  if me is null then
    raise exception 'Not signed in';
  end if;
  -- the task first, then the card (the same order as the triggers on tasks, R179)
  select task_id into tid from public.decisions where id = p_decision;
  select * into t from public.tasks where id = tid for update;
  select * into d from public.decisions where id = p_decision for update;
  if d.id is null or not (coalesce(d.details, '{}'::jsonb) ? 'task_ask') then
    raise exception 'Request not found';
  end if;
  if d.manager_id is distinct from me then
    raise exception 'Only the person it was sent to can answer it · القرار لللي وصله الطلب' using errcode = '42501';
  end if;
  if d.status <> 'pending' then
    return jsonb_build_object('result', 'already', 'status', d.status, 'answer', d.details ->> 'answer');
  end if;
  perform set_config('muntej.task_ask_ok', 'on', true);
  det := d.details;
  if t.id is null or t.status in ('submitted', 'done', 'cancelled') then
    update public.decisions set status = 'expired', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'closed') where id = d.id;
    update public.alerts set read_at = now() where dedupe_key = 'decision:' || d.id and read_at is null;
    return jsonb_build_object('result', 'closed', 'status', t.status);
  end if;
  if t.owner_id is distinct from nullif(det ->> 'owner_id', '')::uuid then
    update public.decisions set status = 'expired', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'stale') where id = d.id;
    update public.alerts set read_at = now() where dedupe_key = 'decision:' || d.id and read_at is null;
    return jsonb_build_object('result', 'stale');
  end if;

  select split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1), split_part(full_name, ' ', 1)
    into me_ar, me_en from public.profiles where id = me;
  ttl := t.title;

  if p_choice = 'decline' then
    -- clean words, kept as they were said (R77, R87)
    why := left(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), 300);
    if why = '' then
      return jsonb_build_object('result', 'need_reason');
    end if;
    -- her line, before the status change, so the generic «رد على طلبك» adds nothing (one alert)
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (d.requested_by, 'request_answered', me, t.id,
            left(format('%s didn''t take "%s": "%s"', me_en, ttl, why), 200), 'It stays with you.',
            left(format('%s ما أخذ «%s»: «%s»', me_ar, ttl, why), 200), 'المهمة باقية باسمك.',
            'answer:' || d.id)
    on conflict (dedupe_key) do nothing;
    update public.decisions set status = 'declined', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'declined', 'reason', why) where id = d.id;
    update public.alerts set read_at = now() where dedupe_key = 'decision:' || d.id and read_at is null;
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', me, d.requested_by, t.id, 'task_ask_answered',
            left(format('Didn''t take "%s" (asked by %s): %s', ttl, det ->> 'asker_en', why), 500),
            left(format('ما أخذت «%s» (طلب %s): %s', ttl, det ->> 'asker_ar', why), 500),
            why, false);
    return jsonb_build_object('result', 'declined');
  end if;

  if p_choice = 'take' then
    target := me;
  elsif p_choice = 'give' then
    target := p_owner;
    if target is null then
      raise exception 'Pick who takes it';
    end if;
    -- the same rule as every other hand-over tap (R186): someone this seat may give work to
    if target <> me and not exists (select 1 from public.assignable_for(me) a where a = target) then
      return jsonb_build_object('result', 'not_allowed');
    end if;
  else
    raise exception 'Unknown answer';
  end if;
  if target = t.owner_id then
    return jsonb_build_object('result', 'same');
  end if;
  select split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1), split_part(full_name, ' ', 1)
    into to_ar, to_en from public.profiles where id = target;

  -- her line first (before the status change: the generic «وافق» adds nothing)
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
  values (d.requested_by, 'request_answered', me, t.id,
          left(case when target = me then format('✅ %s took "%s"', me_en, ttl)
                    else format('✅ %s gave "%s" to %s', me_en, ttl, to_en) end, 200),
          'You''ll hear when it''s done.',
          left(case when target = me then format('✅ %s أخذ «%s»', me_ar, ttl)
                    else format('✅ %s عطى «%s» لـ%s', me_ar, ttl, to_ar) end, 200),
          case when target = me then 'يوصلك خبر لما يخلصها.' else 'يوصلك خبر لما تخلص.' end,
          'answer:' || d.id)
  on conflict (dedupe_key) do nothing;
  -- the card is settled before the task moves (task_ask_follows_task only settles a card still waiting)
  update public.decisions set status = 'approved', resolved_by = me, resolved_at = now(),
         details = details || jsonb_build_object('answer', p_choice, 'new_owner', target) where id = d.id;
  update public.alerts set read_at = now() where dedupe_key = 'decision:' || d.id and read_at is null;

  -- the SAME task moves through the checked hand-over (the assign rule as him, the follow-ups and his deliverable step,
  -- «عطاك» to someone else he gives it to), logged with its own 5-minute undo
  res := public.edit_task(t.id, jsonb_build_object('owner_id', target, 'from', 'manager_ask'));
  if res ->> 'log_id' is not null then
    update public.activity_log set reason = format('At %s''s request («🙋 اطلبها من مديري»)', det ->> 'asker_en')
     where id = (res ->> 'log_id')::uuid;
  end if;
  -- he gives it now: follow-ups and escalation follow him as its giver
  update public.tasks set assigner_id = me where id = t.id and assigner_id is distinct from me;

  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable, undo_payload)
  values ('user', me, d.requested_by, t.id, 'task_ask_answered',
          left(case when target = me then format('Took "%s" at %s''s request', ttl, det ->> 'asker_en')
                    else format('Gave "%s" to %s at %s''s request', ttl, to_en, det ->> 'asker_en') end, 500),
          left(case when target = me then format('أخذت «%s» بطلب من %s', ttl, det ->> 'asker_ar')
                    else format('عطيت «%s» لـ%s بطلب من %s', ttl, to_ar, det ->> 'asker_ar') end, 500),
          'Answered «🙋 اطلبها من مديري»', false,
          jsonb_build_object('task_id', t.id, 'decision_id', d.id, 'edit_log', res ->> 'log_id',
                             'previous_assigner', t.assigner_id, 'previous_owner', t.owner_id));
  return jsonb_build_object('result', case when target = me then 'taken' else 'given' end,
                            'owner_id', target, 'log_id', res ->> 'log_id');
end;
$$;
revoke all on function public.answer_manager_ask(uuid, text, uuid, text) from public, anon;
grant execute on function public.answer_manager_ask(uuid, text, uuid, text) to authenticated;

-- WhatsApp: as the seat the ask went to (R18, R43), server only
create or replace function public.answer_manager_ask_as(p_actor uuid, p_decision uuid, p_choice text, p_owner uuid default null, p_reason text default null)
returns jsonb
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
  return public.answer_manager_ask(p_decision, p_choice, p_owner, p_reason);
end;
$$;
revoke all on function public.answer_manager_ask_as(uuid, uuid, text, uuid, text) from public, anon, authenticated;

-- ─── she takes it back while it waits ─────────────────────────────────────────
create or replace function public.withdraw_manager_ask(p_decision uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  tid uuid;
  d public.decisions;
  seen boolean;
  ttl text;
begin
  select task_id into tid from public.decisions where id = p_decision;
  perform 1 from public.tasks where id = tid for update;
  select * into d from public.decisions where id = p_decision for update;
  if d.id is null or not (coalesce(d.details, '{}'::jsonb) ? 'task_ask') or d.requested_by is distinct from me then
    raise exception 'Request not found';
  end if;
  if d.status <> 'pending' then
    return jsonb_build_object('result', 'already', 'status', d.status, 'answer', d.details ->> 'answer');
  end if;
  update public.decisions set status = 'expired', resolved_by = me, resolved_at = now(),
         details = details || jsonb_build_object('answer', 'withdrawn', 'withdrawn', true) where id = d.id;
  -- his card leaves at once; not sent yet → never sent
  select delivered_at is not null into seen from public.alerts where dedupe_key = 'decision:' || d.id;
  update public.alerts set read_at = now(), delivered_at = coalesce(delivered_at, now()),
         whatsapp_status = case when delivered_at is null then 'withdrawn' else whatsapp_status end
   where dedupe_key = 'decision:' || d.id and read_at is null;
  ttl := coalesce((select title from public.tasks where id = tid), d.details ->> 'title');
  -- he already saw it: one line so he doesn't look for it
  if coalesce(seen, false) and not public.same_login(d.manager_id, me) then
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (d.manager_id, 'changed_for_you', me, tid,
            left(format('%s took back the request about "%s"', d.details ->> 'asker_en', ttl), 200), 'Nothing for you to do.',
            left(format('%s سحب طلبه عن «%s»', d.details ->> 'asker_ar', ttl), 200), 'ما يحتاج منك شي.',
            'ask_withdrawn:' || d.id)
    on conflict (dedupe_key) do nothing;
  end if;
  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
  values ('user', me, d.manager_id, tid, 'task_ask_withdrawn',
          left(format('Took back the request to the manager about "%s"', ttl), 500),
          left(format('سحبت طلبي من مديري عن «%s»', ttl), 500),
          'Withdrawn while it waited', false);
  return jsonb_build_object('result', 'withdrawn');
end;
$$;
revoke all on function public.withdraw_manager_ask(uuid) from public, anon;
grant execute on function public.withdraw_manager_ask(uuid) to authenticated;

-- ─── where an ask about a task stands (the task page, for whoever asked or whoever it went to) ─
-- the one waiting, else the latest answered in the last 3 days. Names come with it, so the line says only what is true.
create or replace function public.task_manager_ask(p_task uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'id', d.id, 'status', d.status, 'answer', d.details ->> 'answer', 'reason', d.details ->> 'reason',
           'requested_by', d.requested_by, 'manager_id', d.manager_id, 'resolved_at', d.resolved_at,
           'title', d.title, 'title_ar', d.title_ar, 'details', d.details,
           'manager_name', split_part(m.full_name, ' ', 1),
           'manager_name_ar', split_part(coalesce(nullif(m.full_name_ar, ''), m.full_name), ' ', 1),
           'new_owner', d.details ->> 'new_owner',
           'new_owner_name', split_part(o.full_name, ' ', 1),
           'new_owner_name_ar', split_part(coalesce(nullif(o.full_name_ar, ''), o.full_name), ' ', 1))
    from public.decisions d
    join public.profiles m on m.id = d.manager_id
    left join public.profiles o on o.id = nullif(d.details ->> 'new_owner', '')::uuid
   where d.task_id = p_task and d.type = 'task_request' and d.details ? 'task_ask'
     and (d.requested_by = public.current_profile_id() or d.manager_id = public.current_profile_id())
     and (d.status = 'pending' or d.resolved_at > now() - interval '3 days')
   order by (d.status = 'pending') desc, coalesce(d.resolved_at, d.created_at) desc
   limit 1;
$$;
revoke all on function public.task_manager_ask(uuid) from public, anon;
grant execute on function public.task_manager_ask(uuid) to authenticated;

-- ─── only its own answers settle it (R200) ────────────────────────────────────
-- a generic «وافق» / «لا» (Home, Decisions, WhatsApp «d:», answer_task_request, a direct update) would make a copy or
-- settle it without moving the task: refused for every path. answer_manager_ask sets muntej.task_ask_ok for its own
-- transaction; withdrawing and the task's own changes only ever expire it, and closing the task (close_by_reply's
-- 'finished', the cancel's 'expired') stays open, as for the late-task cards.
create or replace function public.decision_task_ask_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(old.details, '{}'::jsonb) ? 'task_ask' and new.status is distinct from old.status
     and new.status in ('approved', 'declined')
     and coalesce(current_setting('muntej.task_ask_ok', true), '') <> 'on' then
    raise exception 'Answer this request with its own buttons · جاوب الطلب بأزراره'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists decision_task_ask_guard on public.decisions;
create trigger decision_task_ask_guard before update of status on public.decisions
  for each row execute function public.decision_task_ask_guard();

-- ─── the task closes or changes hands while the ask waits: it's settled (R94, R164) ─
create or replace function public.task_ask_follows_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := public.current_profile_id();
  c record;
  closed boolean := new.status in ('submitted', 'done', 'cancelled');
begin
  if new.status is not distinct from old.status and new.owner_id is not distinct from old.owner_id then
    return new;
  end if;
  for c in
    select d.id, d.manager_id, d.requested_by, d.details from public.decisions d
     where d.task_id = new.id and d.type = 'task_request' and d.status = 'pending' and d.details ? 'task_ask'
       and (closed or new.owner_id is distinct from nullif(d.details ->> 'owner_id', '')::uuid)
  loop
    update public.decisions set status = 'expired', resolved_at = now(),
           details = details || jsonb_build_object('answer', case when closed then 'closed' else 'stale' end)
     where id = c.id;
    -- his card leaves his lists at once; never sent yet → never sent
    update public.alerts set read_at = now(), delivered_at = coalesce(delivered_at, now()),
           whatsapp_status = case when delivered_at is null then 'stale' else whatsapp_status end
     where dedupe_key = 'decision:' || c.id and read_at is null;
    -- whoever asked hears it once, unless they did it themselves (R34)
    continue when c.requested_by is null or public.same_login(c.requested_by, actor);
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (c.requested_by, 'request_answered', coalesce(actor, c.manager_id), new.id,
            left(format(case when closed then 'Your request about "%s" is closed: the task is %s'
                             else 'Your request about "%s" is closed: someone else has the task now' end,
                        new.title, new.status), 200),
            'Nothing for you to do.',
            left(case when closed then format('طلبك عن «%s» انقفل: المهمة %s', new.title,
                                              case new.status when 'done' then 'خلصت' when 'cancelled' then 'انلغت' else 'تنتظر المراجعة' end)
                      else format('طلبك عن «%s» انقفل: المهمة صارت عند غيرك', new.title) end, 200),
            'ما يحتاج منك شي.',
            'answer:' || c.id)
    on conflict (dedupe_key) do nothing;
  end loop;
  return new;
end;
$$;
drop trigger if exists task_ask_follows_task on public.tasks;
create trigger task_ask_follows_task after update of status, owner_id on public.tasks
  for each row execute function public.task_ask_follows_task();

-- ─── his 5-minute undo of the hand-over puts it back whole ─────────────────────
-- undo_task_changes puts the owner back through edit_task and marks the edit undone; here the giver goes back too, the
-- ask is closed (answer 'undone', so it no longer reads as taken and «done» news no longer goes to her), and she hears it
create or replace function public.task_ask_undo_follows()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  ttl text;
  who_ar text;
  who_en text;
begin
  if new.action <> 'task_updated' or new.undone_at is null or old.undone_at is not null
     or coalesce(new.undo_payload ->> 'from', '') <> 'manager_ask' then
    return new;
  end if;
  for a in
    select l.id, l.actor_id, l.task_id, l.undo_payload from public.activity_log l
     where l.action = 'task_ask_answered' and l.undo_payload ->> 'edit_log' = new.id::text
  loop
    update public.tasks set assigner_id = nullif(a.undo_payload ->> 'previous_assigner', '')::uuid
     where id = a.task_id and assigner_id is distinct from nullif(a.undo_payload ->> 'previous_assigner', '')::uuid;
    update public.decisions set status = 'expired', resolved_at = now(),
           details = details || jsonb_build_object('answer', 'undone')
     where id = (a.undo_payload ->> 'decision_id')::uuid and status = 'approved';
    select title into ttl from public.tasks where id = a.task_id;
    select split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1), split_part(full_name, ' ', 1)
      into who_ar, who_en from public.profiles where id = a.actor_id;
    -- her «أخذها» line and the undo's generic «عطاك», if still waiting, are taken back; one clear line instead
    update public.alerts set delivered_at = now(), read_at = now(), whatsapp_status = 'withdrawn'
     where delivered_at is null
       and (dedupe_key = 'answer:' || (a.undo_payload ->> 'decision_id')
            or dedupe_key in (select 'change:' || u.id from public.activity_log u where u.undo_payload ->> 'undo_of' = new.id::text));
    begin
      insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
      select d.requested_by, 'request_answered', a.actor_id, a.task_id,
             left(format('%s put %s back with you', who_en, ttl), 200), 'Your request is closed; the task is yours again.',
             left(format('%s رجّع «%s» لك', who_ar, ttl), 200), 'طلبك انقفل، والمهمة رجعت باسمك.',
             'ask_undone:' || d.id
        from public.decisions d where d.id = (a.undo_payload ->> 'decision_id')::uuid and d.requested_by is not null
         and not public.same_login(d.requested_by, a.actor_id)
      on conflict (dedupe_key) do nothing;
    end;
    update public.activity_log set undone_at = now() where id = a.id and undone_at is null;
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', a.actor_id, (select requested_by from public.decisions where id = (a.undo_payload ->> 'decision_id')::uuid), a.task_id,
            'task_ask_undone', left(format('Undid taking "%s": back with whoever asked, as they gave it', ttl), 500),
            left(format('تراجعت عن «%s»: رجعت للي طلبها، ومن عطاها مثل ما كان', ttl), 500), 'Undo of the hand-over', false);
  end loop;
  return new;
end;
$$;
drop trigger if exists task_ask_undo_follows on public.activity_log;
create trigger task_ask_undo_follows after update of undone_at on public.activity_log
  for each row execute function public.task_ask_undo_follows();

-- ─── the ask, the answer and the withdraw send their own, clearer lines: the generic "changed for you" skips them (R34) ─
do $do$
declare
  def text := pg_get_functiondef('public.notify_subject_of_change'::regproc);
  anchor text := $q$'escalation_answered', 'task_snoozed', 'escalation_settings')$q$;
begin
  if position('task_ask_sent' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'notify_subject_of_change changed shape: patch it by hand'; end if;
  execute replace(def, anchor, $q$'escalation_answered', 'task_snoozed', 'escalation_settings', 'task_ask_sent', 'task_ask_answered', 'task_ask_withdrawn', 'task_ask_undone')$q$);
end;
$do$;
