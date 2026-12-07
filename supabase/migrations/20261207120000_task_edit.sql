-- «✏️ عدّل المهمة» (owner, 7 Dec 2026, option A of the picture): the giver edits a task by hand on its page — title,
-- description, due date and time, priority, «لما تخلصها», proof, owner and helper — through ONE path, edit_task (the
-- chat's update_task_from_chat is now a thin wrapper of it, so the chat, WhatsApp, the late-task card and «🙋 عندي» all
-- share it):
--   who        whoever gave it, anyone above its doer, a company admin. The doer never (he asks for more time or a
--              change with the buttons he has). Nothing changes while it waits for review, or once closed/cancelled.
--              Enforced here AND on the table (tasks_edit_guard): a doer's direct update of these columns is refused,
--              while his status changes, proof, comments and «more time» (server functions) still work.
--   what moves the follow-ups re-plan on a new date and go to a new owner (the hand-over's own checks: tasks_check_assign),
--              a new owner starts at «got it?», the late-task cards close (escalation_cards_follow_task) and the ladder
--              restarts from the new date (task_escalations is keyed by date and doer), a «late» line still waiting
--              for the old date is dropped, the translation clears and runs again on new words (task_source_changed).
--   who hears  the doer gets ONE line saying exactly what changed, before → after («✏️ أحمد غيّر موعد «X» من الخميس 5م
--              إلى الأحد 12م»), pushed at once and on WhatsApp inside the 24 h window (notify.ts); a new owner hears
--              «عطاك»; the old one «نقل … لـ…»; never the editor himself (R34). It replaces the vague «أحمد: عدّلت "X"».
--   undo       activity_log 'task_updated' keeps before/after; undo_task_changes puts it back through the same path
--              (5 minutes, only while nobody changed it since); a line still waiting is taken back instead of a second.
-- Testers first (features.task_edit, R69). Idempotent: safe to run twice.

-- ─── who may edit a task ─────────────────────────────────────────────────────
-- whoever gave it, anyone above its doer (is_manager_of: the same company, and above in the tree or an admin), or an
-- admin of the company when nobody has it yet
create or replace function public.task_editor(p_assigner uuid, p_owner uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.current_profile_id() is not null and (
       p_assigner = public.current_profile_id()
    or public.is_manager_of(p_owner)
    or (p_owner is null and public.is_admin() and public.same_account(p_assigner))
  );
$$;

-- the page's «✏️ عدّل المهمة»: this person may edit it now (and the feature is on for them)
create or replace function public.can_edit_task(p_task uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select public.task_editor(t.assigner_id, t.owner_id) and t.status not in ('submitted', 'done', 'cancelled')
           and public.feature_on('task_edit')
      from public.tasks t where t.id = p_task), false);
$$;
grant execute on function public.can_edit_task(uuid) to authenticated;

-- ─── the table refuses the doer's own edits ──────────────────────────────────
-- Security invoker on purpose: current_user is 'authenticated' for the app's own updates and the chat's (run as the
-- person); the server's checked functions (security definer) and jobs (service role) pass — they hold their own rules
-- (the doer's «more time», «🙋 عندي», the late-task card, answers to his questions).
create or replace function public.tasks_edit_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if (new.title, new.description, new.due_at, new.priority, new.definition_of_done, new.proof_required,
      new.owner_id, new.helper_id, new.budget, new.goal)
     is not distinct from
     (old.title, old.description, old.due_at, old.priority, old.definition_of_done, old.proof_required,
      old.owner_id, old.helper_id, old.budget, old.goal) then
    return new;
  end if;
  if not public.task_editor(old.assigner_id, old.owner_id) then
    raise exception 'Only whoever gave this task (or someone above its doer) can change it · بس اللي عطى المهمة أو اللي فوق صاحبها يقدر يعدّلها'
      using errcode = '42501';
  end if;
  if old.status in ('submitted', 'done', 'cancelled') then
    raise exception 'This task can''t be changed now: it is % · ما تتعدّل الحين', old.status
      using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists tasks_edit_guard on public.tasks;
create trigger tasks_edit_guard
  before update of title, description, due_at, priority, definition_of_done, proof_required, owner_id, helper_id, budget, goal
  on public.tasks for each row execute function public.tasks_edit_guard();

-- ─── how a change reads ───────────────────────────────────────────────────────
-- «الخميس 5م» / "Thu 5 PM" (Riyadh); a past date, or one more than 6 days away, carries its day and month too
create or replace function public.task_edit_when(p_at timestamptz, p_ar boolean)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_at is null then case when p_ar then 'بدون موعد' else 'no due date' end
    else (
      select case when p_ar then
               (array['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'])[extract(dow from l.t)::int + 1]
               || case when l.t::date < l.n::date or l.t::date - l.n::date > 6 then ' ' || to_char(l.t, 'FMDD/FMMM') else '' end
               || ' ' || to_char(l.t, 'FMHH12') || case when extract(minute from l.t) > 0 then to_char(l.t, ':MI') else '' end
               || case when extract(hour from l.t) < 12 then 'ص' else 'م' end
             else
               to_char(l.t, 'Dy') || case when l.t::date < l.n::date or l.t::date - l.n::date > 6 then to_char(l.t, ' FMDD Mon') else '' end
               || ' ' || to_char(l.t, 'FMHH12') || case when extract(minute from l.t) > 0 then to_char(l.t, ':MI') else '' end
               || case when extract(hour from l.t) < 12 then ' AM' else ' PM' end
             end
        from (select p_at at time zone 'Asia/Riyadh' as t, now() at time zone 'Asia/Riyadh' as n) l)
  end;
$$;

-- one field's value in words (a person's first name, a priority, a proof kind, a date, or the text itself)
create or replace function public.task_edit_value(p_field text, p_value text, p_ar boolean)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case p_field
    when 'due_at' then public.task_edit_when(nullif(p_value, '')::timestamptz, p_ar)
    when 'priority' then case p_value
      when 'low' then case when p_ar then 'منخفضة' else 'low' end
      when 'medium' then case when p_ar then 'عادية' else 'normal' end
      when 'high' then case when p_ar then 'عالية' else 'high' end
      when 'urgent' then case when p_ar then 'عاجلة' else 'urgent' end
      else p_value end
    when 'proof_required' then case coalesce(nullif(p_value, ''), 'none')
      when 'none' then case when p_ar then 'ما يحتاج' else 'none' end
      when 'any' then case when p_ar then 'أي إثبات' else 'any proof' end
      when 'file' then case when p_ar then 'ملف' else 'a file' end
      when 'image' then case when p_ar then 'صورة' else 'a photo' end
      when 'link' then case when p_ar then 'رابط' else 'a link' end
      else p_value end
    when 'helper_id' then coalesce(
      (select split_part(case when p_ar then coalesce(nullif(full_name_ar, ''), full_name) else full_name end, ' ', 1)
         from public.profiles where id = nullif(p_value, '')::uuid),
      case when p_ar then 'ولا أحد' else 'nobody' end)
    when 'owner_id' then coalesce(
      (select split_part(case when p_ar then coalesce(nullif(full_name_ar, ''), full_name) else full_name end, ' ', 1)
         from public.profiles where id = nullif(p_value, '')::uuid),
      case when p_ar then 'ولا أحد' else 'nobody' end)
    else nullif(p_value, '')
  end;
$$;

-- What changed, in one line: { doer_title_ar/en, doer_body_ar/en (several fields: the parts go in the body), self_ar/en }.
-- One field: «✏️ أحمد غيّر موعد «X» من الخميس 5م إلى الأحد 12م». Several: «✏️ أحمد عدّل «X»» + «الموعد من … إلى …، الأولوية
-- من … إلى …». The owner is not in it (a new owner gets his own line). self = what Saree3 says back («غيّرت موعد …»).
create or replace function public.task_edit_lines(p_prev jsonb, p_after jsonb, p_title text, p_who_ar text, p_who_en text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  order_of constant text[] := array['due_at', 'title', 'priority', 'description', 'definition_of_done', 'proof_required', 'helper_id', 'budget', 'goal'];
  keys text[];
  k text;
  a_ar text; b_ar text; a_en text; b_en text;
  long_text boolean;
  parts_ar text[] := '{}';
  parts_en text[] := '{}';
  one_ar text; one_en text;
  clip_ar text; clip_en text;
begin
  select coalesce(array_agg(x order by coalesce(array_position(order_of, x), 99)), '{}') into keys
    from jsonb_object_keys(coalesce(p_after, '{}'::jsonb)) x
   where x = any(order_of);
  if cardinality(keys) = 0 then
    return jsonb_build_object();
  end if;
  foreach k in array keys loop
    a_ar := public.task_edit_value(k, p_prev ->> k, true);
    b_ar := public.task_edit_value(k, p_after ->> k, true);
    a_en := public.task_edit_value(k, p_prev ->> k, false);
    b_en := public.task_edit_value(k, p_after ->> k, false);
    long_text := k in ('description', 'definition_of_done', 'budget', 'goal');
    clip_ar := case when b_ar is null then null else '«' || left(b_ar, 60) || case when length(b_ar) > 60 then '…' else '' end || '»' end;
    clip_en := case when b_en is null then null else '"' || left(b_en, 60) || case when length(b_en) > 60 then '…' else '' end || '"' end;
    parts_ar := parts_ar || case k
      when 'due_at' then format('الموعد من %s إلى %s', a_ar, b_ar)
      when 'title' then format('الاسم من «%s» إلى «%s»', a_ar, b_ar)
      when 'priority' then format('الأولوية من %s إلى %s', a_ar, b_ar)
      when 'proof_required' then format('الإثبات من %s إلى %s', a_ar, b_ar)
      when 'helper_id' then format('المساعد من %s إلى %s', a_ar, b_ar)
      when 'description' then coalesce('الوصف: ' || clip_ar, 'الوصف انشال')
      when 'definition_of_done' then coalesce('تعريف الإنجاز: ' || clip_ar, 'تعريف الإنجاز انشال')
      when 'budget' then coalesce('الميزانية: ' || clip_ar, 'الميزانية انشالت')
      else coalesce('الهدف: ' || clip_ar, 'الهدف انشال') end;
    parts_en := parts_en || case k
      when 'due_at' then format('due %s → %s', a_en, b_en)
      when 'title' then format('name "%s" → "%s"', a_en, b_en)
      when 'priority' then format('priority %s → %s', a_en, b_en)
      when 'proof_required' then format('proof %s → %s', a_en, b_en)
      when 'helper_id' then format('helper %s → %s', a_en, b_en)
      when 'description' then coalesce('description: ' || clip_en, 'description removed')
      when 'definition_of_done' then coalesce('done when: ' || clip_en, 'done-when removed')
      when 'budget' then coalesce('budget: ' || clip_en, 'budget removed')
      else coalesce('goal: ' || clip_en, 'goal removed') end;
  end loop;

  if cardinality(keys) = 1 then
    k := keys[1];
    -- {v1} {v2} {v3} = the verbs (غيّر / شال / عدّل, or Saree3's own غيّرت / شلت / عدّلت): one sentence serves both
    -- (replaced, not format(): a title may hold a %)
    one_ar := case k
      when 'due_at' then format('{v1} موعد «%s» من %s إلى %s', p_title, a_ar, b_ar)
      when 'title' then format('{v1} اسم «%s» إلى «%s»', a_ar, b_ar)
      when 'priority' then format('{v1} أولوية «%s» من %s إلى %s', p_title, a_ar, b_ar)
      when 'proof_required' then format('{v1} الإثبات المطلوب في «%s» من %s إلى %s', p_title, a_ar, b_ar)
      when 'helper_id' then format('{v1} المساعد في «%s» من %s إلى %s', p_title, a_ar, b_ar)
      when 'description' then case when b_ar is null then format('{v2} وصف «%s»', p_title) else format('{v3} وصف «%s»: %s', p_title, clip_ar) end
      when 'definition_of_done' then case when b_ar is null then format('{v2} تعريف الإنجاز من «%s»', p_title) else format('{v3} تعريف الإنجاز في «%s»: %s', p_title, clip_ar) end
      when 'budget' then case when b_ar is null then format('{v2} ميزانية «%s»', p_title) else format('{v3} ميزانية «%s»: %s', p_title, clip_ar) end
      else case when b_ar is null then format('{v2} هدف «%s»', p_title) else format('{v3} هدف «%s»: %s', p_title, clip_ar) end
    end;
    one_en := case k
      when 'due_at' then format('moved "%s" from %s to %s', p_title, a_en, b_en)
      when 'title' then format('renamed "%s" to "%s"', a_en, b_en)
      when 'priority' then format('changed the priority of "%s" from %s to %s', p_title, a_en, b_en)
      when 'proof_required' then format('changed the proof "%s" needs from %s to %s', p_title, a_en, b_en)
      when 'helper_id' then format('changed who helps on "%s" from %s to %s', p_title, a_en, b_en)
      when 'description' then case when b_en is null then format('removed the description of "%s"', p_title) else format('updated the description of "%s": %s', p_title, clip_en) end
      when 'definition_of_done' then case when b_en is null then format('removed what counts as done on "%s"', p_title) else format('updated what counts as done on "%s": %s', p_title, clip_en) end
      when 'budget' then case when b_en is null then format('removed the budget of "%s"', p_title) else format('updated the budget of "%s": %s', p_title, clip_en) end
      else case when b_en is null then format('removed the goal of "%s"', p_title) else format('updated the goal of "%s": %s', p_title, clip_en) end
    end;
    return jsonb_build_object(
      'doer_title_ar', '✏️ ' || p_who_ar || ' ' || replace(replace(replace(one_ar, '{v1}', 'غيّر'), '{v2}', 'شال'), '{v3}', 'عدّل'),
      'doer_body_ar', '',
      'doer_title_en', '✏️ ' || p_who_en || ' ' || one_en,
      'doer_body_en', '',
      'self_ar', replace(replace(replace(one_ar, '{v1}', 'غيّرت'), '{v2}', 'شلت'), '{v3}', 'عدّلت'),
      'self_en', upper(left(one_en, 1)) || substr(one_en, 2));
  end if;

  return jsonb_build_object(
    'doer_title_ar', format('✏️ %s عدّل «%s»', p_who_ar, p_title),
    'doer_body_ar', array_to_string(parts_ar, '، '),
    'doer_title_en', format('✏️ %s edited "%s"', p_who_en, p_title),
    'doer_body_en', array_to_string(parts_en, ', '),
    'self_ar', format('عدّلت «%s»: %s', p_title, array_to_string(parts_ar, '، ')),
    'self_en', format('Edited "%s": %s', p_title, array_to_string(parts_en, ', ')));
end;
$$;

-- ─── the one path ─────────────────────────────────────────────────────────────
-- patch: any of title, description, due_at, priority, definition_of_done, proof_required, owner_id, helper_id, budget,
-- goal; and
--   base       the values the screen showed (R199): if any of them changed since, nothing is saved → 'moved_on'
--   from       'screen' (the page; testers first), 'roadmap', 'load_radar' or 'chat'
--   undo_of    the edit this one takes back (undo_task_changes)
-- Returns { result: 'ok' | 'same' | 'moved_on', log_id, changes, self_ar, self_en }.
-- Security invoker: RLS and tasks_edit_guard judge it as the person; called from a checked server function (the late-task
-- card, «🙋 عندي» on WhatsApp) it runs with that function's rules instead.
create or replace function public.edit_task(p_task uuid, patch jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  direct boolean := current_user = 'authenticated';
  old public.tasks;
  k text;
  n_title text;
  n_desc text;
  n_due timestamptz;
  n_owner uuid;
  n_helper uuid;
  n_priority public.task_priority;
  n_dod text;
  n_budget text;
  n_goal text;
  n_proof text;
  prev jsonb;
  nxt jsonb;
  aft jsonb := '{}'::jsonb;
  changes text[] := '{}';
  owner_locale text;
  ratio double precision;
  old_end timestamptz;
  log_id uuid := gen_random_uuid();
  undo_of uuid := nullif(patch ->> 'undo_of', '')::uuid;
  lines jsonb;
  t_title text;
begin
  -- one edit at a time (R76): a second one waits, then judges what the first left
  select * into old from public.tasks where id = p_task for update;
  if not found then
    raise exception 'Task not found';
  end if;
  if direct then
    if not public.task_editor(old.assigner_id, old.owner_id) then
      raise exception 'Only whoever gave this task (or someone above its doer) can change it · بس اللي عطى المهمة أو اللي فوق صاحبها يقدر يعدّلها'
        using errcode = '42501';
    end if;
    if old.status in ('submitted', 'done', 'cancelled') then
      raise exception 'This task can''t be changed now: it is % · ما تتعدّل الحين', old.status using errcode = '42501';
    end if;
    if patch ->> 'from' = 'screen' and not public.feature_on('task_edit') then
      raise exception 'Editing a task here isn''t on for you yet';
    end if;
  end if;

  -- what the screen saw is still what is there (R199)
  if jsonb_typeof(patch -> 'base') = 'object' then
    for k in select jsonb_object_keys(patch -> 'base') loop
      if k = 'due_at' then
        if nullif(patch -> 'base' ->> k, '')::timestamptz is distinct from old.due_at then
          return jsonb_build_object('result', 'moved_on', 'field', k);
        end if;
      elsif coalesce(to_jsonb(old) ->> k, '') is distinct from coalesce(patch -> 'base' ->> k, '') then
        return jsonb_build_object('result', 'moved_on', 'field', k);
      end if;
    end loop;
  end if;

  n_title := coalesce(nullif(trim(patch ->> 'title'), ''), old.title);
  n_desc := case when patch ? 'description' then nullif(trim(patch ->> 'description'), '') else old.description end;
  n_due := case when patch ? 'due_at' then nullif(patch ->> 'due_at', '')::timestamptz else old.due_at end;
  n_owner := case when patch ? 'owner_id' then nullif(patch ->> 'owner_id', '')::uuid else old.owner_id end;
  n_helper := case when patch ? 'helper_id' then nullif(patch ->> 'helper_id', '')::uuid else old.helper_id end;
  -- the new owner can't also be their own helper
  if n_helper is not null and n_helper = n_owner then n_helper := null; end if;
  n_priority := coalesce(nullif(patch ->> 'priority', '')::public.task_priority, old.priority);
  n_dod := case when patch ? 'definition_of_done' then nullif(trim(patch ->> 'definition_of_done'), '') else old.definition_of_done end;
  n_budget := case when patch ? 'budget' then nullif(trim(patch ->> 'budget'), '') else old.budget end;
  n_goal := case when patch ? 'goal' then nullif(trim(patch ->> 'goal'), '') else old.goal end;
  n_proof := case when patch ? 'proof_required' then coalesce(nullif(patch ->> 'proof_required', ''), 'none') else old.proof_required end;
  if n_proof is not null and n_proof not in ('none', 'any', 'file', 'image', 'link') then
    raise exception 'Unknown proof kind';
  end if;

  prev := jsonb_build_object(
    'title', old.title, 'description', old.description, 'due_at', old.due_at, 'owner_id', old.owner_id,
    'helper_id', old.helper_id, 'priority', old.priority, 'definition_of_done', old.definition_of_done,
    'budget', old.budget, 'goal', old.goal, 'proof_required', coalesce(old.proof_required, 'none'));
  nxt := jsonb_build_object(
    'title', n_title, 'description', n_desc, 'due_at', n_due, 'owner_id', n_owner,
    'helper_id', n_helper, 'priority', n_priority, 'definition_of_done', n_dod,
    'budget', n_budget, 'goal', n_goal, 'proof_required', coalesce(n_proof, 'none'));
  for k in select jsonb_object_keys(nxt) loop
    if k = 'due_at' then
      if n_due is distinct from old.due_at then changes := changes || k; aft := aft || jsonb_build_object(k, nxt -> k); end if;
    elsif (prev -> k) is distinct from (nxt -> k) then
      changes := changes || k;
      aft := aft || jsonb_build_object(k, nxt -> k);
    end if;
  end loop;
  if cardinality(changes) = 0 then
    return jsonb_build_object('result', 'same', 'changes', '[]'::jsonb);
  end if;

  update public.tasks t set
    title = n_title,
    description = n_desc,
    owner_id = n_owner,
    helper_id = n_helper,
    due_at = n_due,
    expected_close_at = case when 'due_at' = any(changes) then n_due else t.expected_close_at end,
    priority = n_priority,
    definition_of_done = n_dod,
    budget = n_budget,
    goal = n_goal,
    proof_required = n_proof,
    status = case
      when t.status = 'draft' and n_owner is not null then 'assigned'::public.task_status
      -- a new doer starts at «got it?»
      when 'owner_id' = any(changes) and n_owner is not null and t.status in ('in_progress', 'blocked', 'returned') then 'assigned'::public.task_status
      else t.status end,
    seen_at = case when 'owner_id' = any(changes) then null else t.seen_at end
  where t.id = p_task;

  -- follow-ups go to the new owner
  if 'owner_id' = any(changes) and n_owner is not null then
    update public.followups set recipient_id = n_owner where task_id = p_task and status = 'scheduled';
  end if;

  -- due date moved: stretch the remaining plan between now and the new due date
  if 'due_at' = any(changes) and n_due is not null then
    -- the old plan ended at the old due date, or (no due date yet) at its last scheduled step
    old_end := coalesce(old.due_at, (select max(scheduled_at) from public.followups where task_id = p_task and status = 'scheduled'));
    if old_end is not null and old_end > now() then
      ratio := extract(epoch from (n_due - now())) / greatest(extract(epoch from (old_end - now())), 1);
      update public.followups f
        set scheduled_at = least(now() + (f.scheduled_at - now()) * ratio, n_due)
      where f.task_id = p_task and f.status = 'scheduled' and f.scheduled_at > now();
    end if;
  end if;
  -- a new date or a hand-over: the deliverable is collected on the due date, by whoever does it now (a task that had
  -- nobody gets its whole plan from the chat / WhatsApp that gives it: followup-plan)
  if ('due_at' = any(changes) or ('owner_id' = any(changes) and old.owner_id is not null)) and n_due is not null and n_due > now() and n_owner is not null
     and not exists (select 1 from public.followups where task_id = p_task and status = 'scheduled' and scheduled_at = n_due) then
    select locale into owner_locale from public.profiles where id = n_owner;
    insert into public.followups (task_id, recipient_id, scheduled_at, channel, message, status)
    values (
      p_task, n_owner, n_due, 'in_app',
      case when owner_locale = 'ar' then 'اليوم موعد التسليم، ارفعه هنا لو سمحت.' else 'It is due today. Please upload it here.' end,
      'scheduled'
    );
  end if;
  -- a new owner with nothing planned before the due date: one check halfway (the plan the hand-over owes them)
  if 'owner_id' = any(changes) and old.owner_id is not null and n_owner is not null and n_due is not null and n_due > now() + interval '1 day'
     and not exists (select 1 from public.followups where task_id = p_task and status = 'scheduled' and scheduled_at < n_due) then
    select locale into owner_locale from public.profiles where id = n_owner;
    insert into public.followups (task_id, recipient_id, scheduled_at, channel, message, status)
    values (
      p_task, n_owner, now() + (n_due - now()) / 2, 'in_app',
      case when owner_locale = 'ar' then format('كيف ماشية «%s»؟ باقي على موعدها شوي.', n_title) else format('How is "%s" going? It''s due soon.', n_title) end,
      'scheduled'
    );
  end if;

  select title into t_title from public.tasks where id = p_task;
  lines := public.task_edit_lines(prev, aft, coalesce(t_title, n_title), '', '');
  -- (the owner alone moved: Saree3 says it as a hand-over)
  if lines ->> 'self_ar' is null and 'owner_id' = any(changes) then
    lines := jsonb_build_object(
      'self_ar', format('عطيت «%s» لـ%s', n_title, public.task_edit_value('owner_id', n_owner::text, true)),
      'self_en', format('Gave "%s" to %s', n_title, public.task_edit_value('owner_id', n_owner::text, false)));
  elsif 'owner_id' = any(changes) then
    lines := lines || jsonb_build_object(
      'self_ar', (lines ->> 'self_ar') || format('، وصارت عند %s', public.task_edit_value('owner_id', n_owner::text, true)),
      'self_en', (lines ->> 'self_en') || format('; %s has it now', public.task_edit_value('owner_id', n_owner::text, false)));
  end if;

  -- the lines to the doer, the new owner and the old one are written by activity_edit_lines (below), from this row
  insert into public.activity_log (id, actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable, undo_payload)
  values (
    log_id, 'user', me, coalesce(n_owner, me), p_task, 'task_updated',
    left(case when undo_of is not null then 'Undid: ' else '' end || (lines ->> 'self_en'), 500),
    left(case when undo_of is not null then 'تراجعت: ' else '' end || (lines ->> 'self_ar'), 500),
    case when undo_of is not null then 'Undo of an edit'
         when patch ->> 'from' = 'screen' then 'Edited on the task page'
         when patch ->> 'from' = 'roadmap' then 'Moved on the roadmap'
         when patch ->> 'from' = 'load_radar' then 'Moved on Load Radar'
         else 'Asked in the chat' end,
    undo_of is null,
    jsonb_build_object(
      'task_id', p_task,
      'previous', prev || jsonb_build_object('status', old.status, 'seen_at', old.seen_at),
      'after', aft,
      'changes', to_jsonb(changes),
      'direct', direct,
      'from', coalesce(patch ->> 'from', 'chat'))
    || case when undo_of is not null then jsonb_build_object('undo_of', undo_of) else '{}'::jsonb end
  );

  return jsonb_build_object('result', 'ok', 'log_id', log_id, 'changes', to_jsonb(changes),
                            'self_ar', lines ->> 'self_ar', 'self_en', lines ->> 'self_en');
end;
$$;
grant execute on function public.edit_task(uuid, jsonb) to authenticated;

-- the chat's own name for it (the chat, bulk changes, the late-task card, «🙋 عندي»): the same path
create or replace function public.update_task_from_chat(p_task uuid, patch jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.edit_task(p_task, patch);
end;
$$;

-- ─── who hears it ─────────────────────────────────────────────────────────────
-- Before the edit's activity_log row is written (and before notify_subject_of_change, which then finds the line already
-- there under the same key and adds nothing): the doer's one line, or «عطاك» to a new owner and «نقل» to the old one
-- (only for an edit made by the person — the late-task card tells the old doer itself). Never to the editor (R34).
-- An undo while the edit's lines still wait takes them back and sends nothing new.
create or replace function public.activity_edit_lines()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  p jsonb := new.undo_payload;
  me uuid := public.current_profile_id();
  t record;
  prev jsonb;
  aft jsonb;
  who_ar text;
  who_en text;
  ln jsonb;
  old_owner uuid;
  withdrawn integer := 0;
begin
  if new.action <> 'task_updated' or new.actor_type <> 'user' or new.actor_id is null or new.task_id is null
     or p is null or jsonb_typeof(p -> 'after') <> 'object' then
    return new;
  end if;
  -- only the person's own edit (a row someone else wrote tells nobody)
  if me is not null and me is distinct from new.actor_id then
    return new;
  end if;
  select id, title, owner_id, due_at into t from public.tasks where id = new.task_id;
  if t.id is null then
    return new;
  end if;
  prev := p -> 'previous';
  aft := p -> 'after';

  if nullif(p ->> 'undo_of', '') is not null then
    with w as (
      update public.alerts set delivered_at = now(), read_at = now(), whatsapp_status = 'withdrawn'
       where dedupe_key in ('change:' || (p ->> 'undo_of'), 'edit:' || (p ->> 'undo_of') || ':was') and delivered_at is null
      returning 1)
    select count(*) into withdrawn from w;
    if withdrawn > 0 then
      -- nobody heard the edit: nobody hears the undo either (the generic line skips a row about yourself)
      new.subject_id := new.actor_id;
      return new;
    end if;
  end if;

  -- a «late» line still waiting is about the old date
  if aft ? 'due_at' then
    update public.alerts set delivered_at = now(), read_at = now(), whatsapp_status = 'stale'
     where task_id = t.id and kind = 'task_late' and delivered_at is null;
  end if;

  select split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1), split_part(full_name, ' ', 1)
    into who_ar, who_en from public.profiles where id = new.actor_id;
  who_ar := coalesce(who_ar, 'أحد');
  who_en := coalesce(who_en, 'Someone');

  if aft ? 'owner_id' then
    old_owner := nullif(prev ->> 'owner_id', '')::uuid;
    if t.owner_id is not null and not public.same_login(t.owner_id, new.actor_id) then
      -- a first owner gets the plan's own hand-off message too: «X عطاك» merges into it (notify: one push, not two);
      -- a task moved from someone keeps its plan, so this line is the hand-off and goes out at once (✏️)
      insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
      values (
        t.owner_id, case when old_owner is null then 'task_assigned' else 'changed_for_you' end, new.actor_id, t.id,
        left(format(case when old_owner is null then '%s gave you "%s"' else '✏️ %s gave you "%s"' end, who_en, t.title), 200),
        case when t.due_at is null then 'No due date yet.' else format('Due %s.', public.task_edit_when(t.due_at, false)) end,
        left(format(case when old_owner is null then '%s عطاك «%s»' else '✏️ %s عطاك «%s»' end, who_ar, t.title), 200),
        case when t.due_at is null then 'ما لها موعد للحين.' else format('موعدها %s.', public.task_edit_when(t.due_at, true)) end,
        'change:' || new.id)
      on conflict (dedupe_key) do nothing;
    end if;
    if coalesce((p ->> 'direct')::boolean, false) and old_owner is not null and not public.same_login(old_owner, new.actor_id) then
      insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
      values (
        old_owner, 'changed_for_you', new.actor_id, t.id,
        left(case when t.owner_id is null then format('✏️ %s took "%s" off you', who_en, t.title)
                  else format('✏️ %s moved "%s" to %s', who_en, t.title, public.task_edit_value('owner_id', t.owner_id::text, false)) end, 200),
        'You don’t need to do it anymore.',
        left(case when t.owner_id is null then format('✏️ %s شال «%s» عنك', who_ar, t.title)
                  else format('✏️ %s نقل «%s» لـ%s', who_ar, t.title, public.task_edit_value('owner_id', t.owner_id::text, true)) end, 200),
        'ما عادت مطلوبة منك.',
        'edit:' || new.id || ':was')
      on conflict (dedupe_key) do nothing;
    end if;
    return new;
  end if;

  if t.owner_id is not null and not public.same_login(t.owner_id, new.actor_id) then
    ln := public.task_edit_lines(prev, aft, t.title, who_ar, who_en);
    if ln ->> 'doer_title_ar' is not null then
      insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
      values (
        t.owner_id, 'changed_for_you', new.actor_id, t.id,
        left(ln ->> 'doer_title_en', 200), coalesce(ln ->> 'doer_body_en', ''),
        left(ln ->> 'doer_title_ar', 200), coalesce(ln ->> 'doer_body_ar', ''),
        'change:' || new.id)
      on conflict (dedupe_key) do nothing;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists activity_edit_lines on public.activity_log;
create trigger activity_edit_lines
  before insert on public.activity_log
  for each row when (new.action = 'task_updated')
  execute function public.activity_edit_lines();

-- ─── undo ─────────────────────────────────────────────────────────────────────
-- undo_task_changes as it was, plus an edit ('task_updated' with before/after): back through edit_task, only while every
-- field it changed still holds what it set (someone changed it since → "moved on", nothing changes)
create or replace function public.undo_task_changes(p_log uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  l public.activity_log;
  item jsonb;
  prev jsonb;
  n integer := 0;
  k text;
  cur jsonb;
  back jsonb := '{}'::jsonb;
begin
  select * into l from public.activity_log where id = p_log;
  if not found or l.actor_id is distinct from me then
    raise exception 'Nothing to undo';
  end if;
  if l.undone_at is not null then
    raise exception 'Already undone';
  end if;

  if l.action = 'task_updated' then
    if not l.undoable or jsonb_typeof(l.undo_payload -> 'after') <> 'object' then
      raise exception 'This change can''t be undone';
    end if;
    if l.created_at < now() - interval '5 minutes' then
      raise exception 'Too late to undo (5 minutes)';
    end if;
    select to_jsonb(t) into cur from public.tasks t where t.id = l.task_id;
    if cur is null then
      raise exception 'Nothing to undo';
    end if;
    for k in select jsonb_object_keys(l.undo_payload -> 'after') loop
      if k = 'due_at' then
        if nullif(cur ->> 'due_at', '')::timestamptz is distinct from nullif(l.undo_payload -> 'after' ->> 'due_at', '')::timestamptz then
          raise exception 'It moved on since: someone already changed it';
        end if;
      elsif coalesce(cur ->> k, case when k = 'proof_required' then 'none' else '' end) is distinct from coalesce(l.undo_payload -> 'after' ->> k, '') then
        raise exception 'It moved on since: someone already changed it';
      end if;
      back := back || jsonb_build_object(k, coalesce(l.undo_payload -> 'previous' -> k, 'null'::jsonb));
    end loop;
    perform public.edit_task(l.task_id, back || jsonb_build_object('undo_of', p_log, 'from', l.undo_payload ->> 'from'));
    -- the owner went back: so does where the task stood with him
    if l.undo_payload -> 'after' ? 'owner_id' then
      update public.tasks t
         set status = (l.undo_payload -> 'previous' ->> 'status')::public.task_status,
             seen_at = nullif(l.undo_payload -> 'previous' ->> 'seen_at', '')::timestamptz
       where t.id = l.task_id and t.status = 'assigned'
         and l.undo_payload -> 'previous' ->> 'status' in ('draft', 'assigned', 'in_progress', 'blocked', 'returned');
    end if;
    update public.activity_log set undone_at = now() where id = p_log;
    return 1;
  end if;

  if not l.undoable or l.undo_payload is null or not (l.undo_payload ? 'tasks') then
    raise exception 'This change can''t be undone';
  end if;
  if l.created_at < now() - (interval '5 minutes' + (l.action = 'closed_by_reply')::int * interval '7 days') then
    raise exception 'Too late to undo (5 minutes)';
  end if;

  -- a late undo of a reply-close never overrides what happened since (R108)
  if l.action = 'closed_by_reply' and (
       exists (select 1 from public.reviews r where r.task_id = l.task_id and r.decided_at > l.created_at)
       or (select tk.status from public.tasks tk where tk.id = l.task_id) not in ('done', 'submitted')) then
    raise exception 'It moved on since: someone already acted on it';
  end if;
  for item in select * from jsonb_array_elements(l.undo_payload -> 'tasks') loop
    prev := item -> 'previous';
    update public.tasks t set
      status = (prev ->> 'status')::public.task_status,
      closed_at = nullif(prev ->> 'closed_at', '')::timestamptz,
      progress = coalesce((prev ->> 'progress')::smallint, t.progress),
      due_at = case when prev ? 'due_at' then nullif(prev ->> 'due_at', '')::timestamptz else t.due_at end,
      expected_close_at = case when prev ? 'expected_close_at' then nullif(prev ->> 'expected_close_at', '')::timestamptz else t.expected_close_at end,
      priority = case when prev ? 'priority' then (prev ->> 'priority')::public.task_priority else t.priority end,
      owner_id = case when prev ? 'owner_id' then nullif(prev ->> 'owner_id', '')::uuid else t.owner_id end
    where t.id = (item ->> 'task_id')::uuid;
    if found then
      n := n + 1;
      if prev ->> 'status' <> 'submitted' then
        delete from public.reviews r
         where r.task_id = (item ->> 'task_id')::uuid and r.decision is null
           and r.submitted_by = me and r.created_at >= l.created_at - interval '5 seconds';
      end if;
    end if;
  end loop;

  update public.activity_log set undone_at = now() where id = p_log;
  insert into public.activity_log (actor_type, actor_id, subject_id, action, summary, summary_ar, undoable)
  values ('user', me, me, 'tasks_change_undone', format('Undid a change on %s tasks', n), format('تراجعت عن تعديل %s مهام', n), false);
  return n;
end;
$$;

-- ─── Saree3 tells people about it (testers first, R69) ───────────────────────
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('task_edit', 'manager', now(), true, 'Edit a task by hand',
   'عدّل المهمة بيدك',
   'On a task you gave: «✏️ Edit the task» changes the title, date, priority, done-when, proof or who does it. Follow-ups move with it, and the doer gets one line saying exactly what changed.',
   'في المهمة اللي عطيتها: «✏️ عدّل المهمة» تغيّر الاسم أو الموعد أو الأولوية أو «لما تخلصها» أو الإثبات أو مين يسويها. المتابعة تمشي معها، واللي يسويها توصله سطر واحد يقول وش تغيّر بالضبط.', -39)
on conflict (key) do nothing;
