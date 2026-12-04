-- Owner, 4 Dec 2026 (backlog 3.00n, all 8 items, option B): «✓ يبان إنها خلصت». When a later message (email, chat,
-- WhatsApp, a reply in the same thread…) shows a task is finished, Muntej never closes it on a guess: it raises ONE note
-- on the task with the words it found (who, where, when) and asks «قفّلها ✓» / «لا، باقية».
--   done_evidence          one note per (task, message): open → closed | review | rejected | undone | stale.
--                          «لا، باقية» marks it rejected, so the same message never raises it again for that task.
--   raise_done_evidence    (server only) the readers call it; one open note per task; logged 'evidence_found'; the seat
--                          doing it is told (alert done_evidence), and the giver too when it was found in their mailbox.
--   answer_done_evidence   the app's two buttons, as the signed-in seat; answer_done_evidence_as for WhatsApp (R162).
--   close_by_reply         now applies the proof gate itself (the require_proof trigger can't see who acts here): a task
--                          that needs proof gets the message attached as its proof and goes for review, never closed on
--                          a guess. A tap by the giver approves it. Signature kept (3 args still work): the calendar
--                          reader closes «make a meeting» tasks with it once Muntej's own invite is sent.
--   the giver hears it     closed → «فيصل قفّل «X»: لقينا الرد في الإيميل «أرسلته» (الثلاثاء)»; review → the review
--                          alert carries the same words; undone → «X رجعت مفتوحة».
--   needs_you_items        open notes wait in «يحتاجك» (kind 'evidence'), so the number stays one everywhere (R106, R139).
-- Testers first (features.done_evidence, R69): notes are only raised when feature_on_for says so.

-- ─── the notes ────────────────────────────────────────────────────────────────
create table if not exists public.done_evidence (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  -- the seat whose mailbox / chat / WhatsApp showed it (the doer, or the giver for the doer's task)
  profile_id uuid not null references public.profiles (id) on delete cascade,
  -- gmail · outlook · teams · google_chat · whatsapp · meet · calendar · outlook_calendar · chat · paste …
  source text not null,
  -- the words, as written (never the model's summary)
  quote text not null,
  said_by text,
  said_at timestamptz,
  link text,
  -- the incoming item / message it came from
  source_ref text,
  -- one message, once per task
  message_key text not null,
  state text not null default 'open' check (state in ('open', 'closed', 'review', 'rejected', 'undone', 'stale')),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  -- the closed_by_reply log row (its «تراجع»)
  log_id uuid,
  created_at timestamptz not null default now(),
  unique (task_id, message_key)
);
create index if not exists done_evidence_open_idx on public.done_evidence (profile_id) where state = 'open';
create index if not exists done_evidence_task_idx on public.done_evidence (task_id);
create index if not exists done_evidence_log_idx on public.done_evidence (log_id) where log_id is not null;

alter table public.done_evidence enable row level security;
drop policy if exists done_evidence_read on public.done_evidence;
-- only the seats on the task: whoever does it, whoever gave it, and the seat it was found for (R14, R25)
create policy done_evidence_read on public.done_evidence for select to authenticated
  using (
    profile_id = (select public.current_profile_id())
    or exists (select 1 from public.tasks t
                where t.id = done_evidence.task_id
                  and (t.owner_id = (select public.current_profile_id()) or t.assigner_id = (select public.current_profile_id())))
  );
revoke all on public.done_evidence from anon, authenticated;
grant select on public.done_evidence to authenticated;

-- ─── the alert kind ───────────────────────────────────────────────────────────
-- (built from the constraint as it is now, so another migration's kinds stay)
do $do$
declare
  def text;
begin
  select pg_get_constraintdef(c.oid) into def
    from pg_constraint c where c.conname = 'alerts_kind_check' and c.conrelid = 'public.alerts'::regclass;
  if def is null then raise exception 'alerts_kind_check is missing: patch it by hand'; end if;
  if position('''done_evidence''' in def) > 0 then return; end if;
  if position('ARRAY[' in def) = 0 then raise exception 'alerts_kind_check changed shape: patch it by hand'; end if;
  execute 'alter table public.alerts drop constraint alerts_kind_check';
  execute 'alter table public.alerts add constraint alerts_kind_check ' || replace(def, 'ARRAY[', 'ARRAY[''done_evidence''::text, ');
end;
$do$;

-- ─── words (one place, so the note, the push and the giver's line say the same) ──
create or replace function public.evidence_where(p_source text, p_ar boolean)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_source in ('gmail', 'outlook', 'email') then case when p_ar then 'الإيميل' else 'email' end
    when p_source = 'whatsapp' then case when p_ar then 'الواتساب' else 'WhatsApp' end
    when p_source = 'google_chat' then 'Google Chat'
    when p_source = 'slack' then 'Slack'
    when p_source = 'teams' then 'Teams'
    when p_source in ('meet', 'meeting', 'calendar', 'outlook_calendar') then case when p_ar then 'الاجتماع' else 'the meeting' end
    when p_source = 'chat' then case when p_ar then 'المحادثة مع سريع' else 'the chat with Saree3' end
    else case when p_ar then 'رسالة' else 'a message' end
  end;
$$;

-- the day (and time) in Riyadh, Gregorian, 0–9 digits (R56)
create or replace function public.evidence_day(p_at timestamptz, p_ar boolean, p_time boolean default false)
returns text
language sql
stable
set search_path = ''
as $$
  select case when p_at is null then '' else
    case when p_ar
         then (array['الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'الأحد'])[extract(isodow from p_at at time zone 'Asia/Riyadh')::int]
         else to_char(p_at at time zone 'Asia/Riyadh', 'FMDay') end
    || case when p_time then ' ' || to_char(p_at at time zone 'Asia/Riyadh', 'HH24:MI') else '' end
  end;
$$;

-- «لقينا الرد في الإيميل «أرسلته» (الثلاثاء)»
create or replace function public.evidence_line(p_source text, p_quote text, p_at timestamptz, p_ar boolean)
returns text
language sql
stable
set search_path = ''
as $$
  select case when p_ar
    then format('لقينا الرد في %s «%s»%s', public.evidence_where(p_source, true), left(coalesce(p_quote, ''), 160),
                case when p_at is null then '' else format(' (%s)', public.evidence_day(p_at, true)) end)
    else format('found the reply in %s "%s"%s', public.evidence_where(p_source, false), left(coalesce(p_quote, ''), 160),
                case when p_at is null then '' else format(' (%s)', public.evidence_day(p_at, false)) end)
  end;
$$;

-- two seats of one login are one person (R34)
create or replace function public.same_login(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select a is not null and b is not null and (a = b or exists (
    select 1 from public.profiles x join public.profiles y on y.user_id = x.user_id
     where x.id = a and y.id = b and x.user_id is not null));
$$;
revoke all on function public.same_login(uuid, uuid) from public, anon, authenticated;

-- ─── close_by_reply: the proof gate and the giver's line ───────────────────────
drop function if exists public.close_by_reply(uuid, uuid, text);
create or replace function public.close_by_reply(
  p_task uuid,
  p_profile uuid,
  p_why text,
  p_quote text default null,
  p_link text default null,
  p_source text default null,
  -- the seat that tapped «قفّلها ✓» (the doer, or the giver); null = Muntej's own action
  p_actor uuid default null,
  p_said_at timestamptz default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
  o public.profiles;
  actor uuid := coalesce(p_actor, p_profile);
  by_giver boolean;
  can_close boolean;
  needs_proof boolean;
  to_status public.task_status;
  reviewer uuid;
  next_round integer;
  claims text;
  lid uuid;
  ev_ar text;
  ev_en text;
  doer text;
  doer_ar text;
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null or t.owner_id is distinct from p_profile then return 'not_theirs'; end if;
  if t.status not in ('assigned', 'in_progress', 'blocked', 'returned') then return t.status::text; end if;
  -- a tap: only the seat doing it or the one who gave it (R25)
  if p_actor is not null and p_actor <> t.owner_id and p_actor is distinct from t.assigner_id then return 'not_theirs'; end if;
  select * into o from public.profiles where id = p_profile;
  by_giver := p_actor is not null and p_actor <> t.owner_id and p_actor = t.assigner_id;
  -- set_task_status's rule for the owner tapping Done (R107); the giver's own tap is an approval
  can_close := by_giver
    or coalesce(t.closes_itself, false)
    or o.role in ('admin', 'super_admin')
    or ((t.assigner_id is null or t.assigner_id = p_profile) and o.manager_id is null)
    or (t.assigner_id is not null and t.assigner_id <> p_profile and public.is_below(t.assigner_id, p_profile));
  reviewer := case when t.assigner_id is not null and t.assigner_id <> p_profile then t.assigner_id else o.manager_id end;
  ev_ar := case when coalesce(p_quote, '') <> '' then public.evidence_line(p_source, p_quote, p_said_at, true) else left(coalesce(p_why, ''), 200) end;
  ev_en := case when coalesce(p_quote, '') <> '' then public.evidence_line(p_source, p_quote, p_said_at, false) else left(coalesce(p_why, ''), 200) end;

  -- proof (owner, 4 Dec 2026): what was found is attached as the proof and the work goes for review; it never closes on
  -- a guess. Only the giver's own tap (an approval) or nobody above to review it closes it with the proof attached.
  needs_proof := coalesce(t.proof_required, 'none') <> 'none';
  if needs_proof then
    insert into public.evidence (task_id, uploaded_by, type, title, url)
    values (t.id, p_profile, 'link', left(coalesce(nullif(p_quote, ''), p_why, ''), 200), nullif(p_link, ''));
    if not by_giver and reviewer is not null then can_close := false; end if;
  end if;
  to_status := case when can_close then 'done' else 'submitted' end;

  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable, undo_payload)
  values (case when p_actor is null then 'muntej' else 'user' end::public.actor_type, actor, p_profile, t.id, 'closed_by_reply',
          case when can_close then format('Closed "%s": %s', t.title, ev_en) else format('Sent "%s" for review: %s', t.title, ev_en) end,
          case when can_close then format('قفّل «%s»: %s', t.title, ev_ar) else format('أرسل «%s» للمراجعة: %s', t.title, ev_ar) end,
          left(coalesce(nullif(p_quote, ''), p_why, ''), 300), true,
          jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', t.id, 'previous',
            jsonb_build_object('status', t.status, 'progress', t.progress, 'closed_at', coalesce(t.closed_at::text, ''))))))
  returning id into lid;

  -- (as no signed-in person, like the reader always ran: the proof is handled above, and the trigger would refuse an
  -- owner's tap on a task asking for a file or a photo even with the message attached)
  claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '{}', true);
  update public.tasks
     set status = to_status,
         progress = case when can_close then 100 else greatest(progress, 90) end,
         closed_at = case when can_close then now() else null end
   where id = t.id;
  perform set_config('request.jwt.claims', coalesce(claims, ''), true);
  update public.followups set status = 'cancelled' where task_id = t.id and status = 'scheduled';
  if can_close then
    -- nothing left to decide on a finished task (R94)
    update public.decisions set status = 'finished', resolved_by = actor, resolved_at = now()
     where task_id = t.id and status = 'pending';
  else
    select coalesce(max(round), 0) + 1 into next_round from public.reviews where task_id = t.id;
    insert into public.reviews (task_id, round, submitted_by, submission_note, reviewer_id)
    values (t.id, next_round, p_profile, left(ev_ar, 500), reviewer);
  end if;

  select split_part(full_name, ' ', 1), split_part(coalesce(full_name_ar, full_name), ' ', 1) into doer, doer_ar
    from public.profiles where id = p_profile;

  -- the seat doing it: when Muntej did it, or the giver tapped (never to whoever tapped, R34)
  if p_actor is null or (by_giver and not public.same_login(p_actor, p_profile)) then
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (p_profile, 'changed_for_you', p_actor, t.id,
            left(case when can_close then format('"%s" is closed', t.title) else format('"%s" went for review', t.title) end, 200),
            left(ev_en || '. Not right? Open it and undo.', 300),
            left(case when can_close then format('«%s» انقفلت', t.title) else format('«%s» راحت للمراجعة', t.title) end, 200),
            left(ev_ar || '. مو صحيح؟ افتحها وتراجع.', 300),
            'closed_by_reply:' || lid)
    on conflict (dedupe_key) do nothing;
  end if;

  -- whoever gave it hears it with the words (owner, 4 Dec 2026; the log row is Muntej's or skipped by
  -- notify_subject_of_change, so nobody told them before): closed outright, or the review waiting on them
  if can_close then
    if t.assigner_id is not null and t.assigner_id <> p_profile and not public.same_login(t.assigner_id, actor) then
      insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
      values (t.assigner_id, 'changed_for_you', p_profile, t.id,
              left(case when p_actor is null then format('"%s" is closed: %s', t.title, ev_en) else format('%s closed "%s": %s', coalesce(doer, 'They'), t.title, ev_en) end, 200),
              '',
              left(case when p_actor is null then format('«%s» انقفلت: %s', t.title, ev_ar) else format('%s قفّل «%s»: %s', coalesce(doer_ar, doer, 'أحد'), t.title, ev_ar) end, 200),
              '',
              'closed_by_reply:' || lid || ':giver')
      on conflict (dedupe_key) do nothing;
    end if;
  -- (the review waiting on the reviewer is told by reviews_notify: its body is the submission note, the same words — R34)
  end if;
  return to_status::text;
end;
$$;
revoke all on function public.close_by_reply(uuid, uuid, text, text, text, text, uuid, timestamptz) from public, anon, authenticated;

-- ─── raising a note ───────────────────────────────────────────────────────────
create or replace function public.raise_done_evidence(
  p_task uuid,
  p_profile uuid,
  p_source text,
  p_quote text,
  p_said_by text,
  p_said_at timestamptz,
  p_link text,
  p_key text,
  p_ref text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
  n public.done_evidence;
  q text := left(btrim(regexp_replace(coalesce(p_quote, ''), '[[:cntrl:]]+', ' ', 'g')), 300);
  by_ text := nullif(left(btrim(regexp_replace(coalesce(p_said_by, ''), '[[:cntrl:]]+', ' ', 'g')), 80), '');
  when_ar text;
  when_en text;
begin
  if q = '' or coalesce(p_key, '') = '' then return null; end if;
  select * into t from public.tasks where id = p_task;
  if t.id is null or t.owner_id is null or t.status not in ('assigned', 'in_progress', 'blocked', 'returned') then return null; end if;
  -- only for the seat doing it or the one who gave it (R25)
  if p_profile is distinct from t.owner_id and p_profile is distinct from t.assigner_id then return null; end if;
  if not public.feature_on_for('done_evidence', p_profile) then return null; end if;
  -- one open note per task; a message already raised (or answered «لا، باقية») never comes back
  if exists (select 1 from public.done_evidence e where e.task_id = t.id and (e.state = 'open' or e.message_key = p_key)) then return null; end if;
  insert into public.done_evidence (task_id, profile_id, source, quote, said_by, said_at, link, source_ref, message_key)
  values (t.id, p_profile, coalesce(nullif(p_source, ''), 'paste'), q, by_, p_said_at, nullif(left(coalesce(p_link, ''), 500), ''), left(p_ref, 200), left(p_key, 300))
  on conflict (task_id, message_key) do nothing
  returning * into n;
  if n.id is null then return null; end if;

  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
  values ('muntej', null, t.owner_id, t.id, 'evidence_found',
          format('Looks like "%s" is done: %s', t.title, public.evidence_line(n.source, q, n.said_at, false)),
          format('يبان إن «%s» خلصت: %s', t.title, public.evidence_line(n.source, q, n.said_at, true)),
          q, false);

  when_ar := case when n.said_at is null then '' else ' ' || public.evidence_day(n.said_at, true, true) end;
  when_en := case when n.said_at is null then '' else ' ' || public.evidence_day(n.said_at, false, true) end;
  -- the seat doing it, and the giver too when it was found in the giver's mailbox (owner, 4 Dec 2026)
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
  select x.pid, 'done_evidence', null, t.id,
         left(format('Looks like "%s" is done', t.title), 200),
         left(case when by_ is null then format('The reply: "%s"%s. Close it?', left(q, 120), when_en)
                   else format('%s replied "%s"%s. Close it?', by_, left(q, 120), when_en) end, 300),
         left(format('يبدو إن «%s» خلصت', t.title), 200),
         left(case when by_ is null then format('الرد: «%s»%s. نقفّلها؟', left(q, 120), when_ar)
                   else format('ردّ %s «%s»%s. نقفّلها؟', by_, left(q, 120), when_ar) end, 300),
         'evidence:' || n.id || ':' || x.pid
    from (select t.owner_id as pid union select p_profile) x
   where x.pid is not null
  on conflict (dedupe_key) do nothing;
  return n.id;
end;
$$;
revoke all on function public.raise_done_evidence(uuid, uuid, text, text, text, timestamptz, text, text, text) from public, anon, authenticated;

-- ─── answering a note: «قفّلها ✓» / «لا، باقية» ─────────────────────────────────
create or replace function public.done_evidence_answer(p_actor uuid, p_note uuid, p_answer text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n public.done_evidence;
  t public.tasks;
  r text;
  lid uuid;
  told boolean;
begin
  if p_answer not in ('close', 'keep') then raise exception 'Unknown answer'; end if;
  select * into n from public.done_evidence where id = p_note for update;
  if n.id is null then return jsonb_build_object('result', 'gone'); end if;
  select * into t from public.tasks where id = n.task_id;
  if p_actor is distinct from t.owner_id and p_actor is distinct from t.assigner_id and p_actor is distinct from n.profile_id then
    return jsonb_build_object('result', 'not_yours');
  end if;
  -- an older button checks again and says only what really happened (R133)
  if n.state <> 'open' then return jsonb_build_object('result', n.state, 'log_id', n.log_id); end if;
  if t.status not in ('assigned', 'in_progress', 'blocked', 'returned') then
    update public.done_evidence set state = 'stale', decided_at = now() where id = n.id;
    update public.alerts set read_at = now() where dedupe_key like 'evidence:' || n.id || ':%' and read_at is null;
    return jsonb_build_object('result', 'task_' || t.status::text);
  end if;
  if p_answer = 'keep' then
    update public.done_evidence set state = 'rejected', decided_by = p_actor, decided_at = now() where id = n.id;
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', p_actor, t.owner_id, t.id, 'evidence_rejected',
            format('Kept "%s" open: not done yet', t.title), format('خلّى «%s» مفتوحة: باقية', t.title), n.quote, false);
    update public.alerts set read_at = now() where dedupe_key like 'evidence:' || n.id || ':%' and read_at is null;
    return jsonb_build_object('result', 'kept');
  end if;
  r := public.close_by_reply(t.id, t.owner_id, public.evidence_line(n.source, n.quote, n.said_at, false), n.quote, n.link, n.source, p_actor, n.said_at);
  select l.id into lid from public.activity_log l where l.task_id = t.id and l.action = 'closed_by_reply' order by l.created_at desc limit 1;
  update public.done_evidence
     set state = case r when 'done' then 'closed' when 'submitted' then 'review' else state end,
         decided_by = p_actor, decided_at = now(), log_id = lid
   where id = n.id;
  update public.alerts set read_at = now() where dedupe_key like 'evidence:' || n.id || ':%' and read_at is null;
  -- whoever gave it was really told (a close line, or the review waiting on them): the reply says so only then (R1)
  told := exists (select 1 from public.alerts a where a.dedupe_key = 'closed_by_reply:' || lid || ':giver')
       or (r = 'submitted' and exists (select 1 from public.alerts a join public.reviews v on a.dedupe_key = 'review:' || v.id
                                         where v.task_id = t.id and v.decision is null and v.created_at >= now() - interval '1 minute'));
  return jsonb_build_object('result', r, 'log_id', lid, 'told_giver', told);
end;
$$;
revoke all on function public.done_evidence_answer(uuid, uuid, text) from public, anon, authenticated;

-- the app: as the seat that is signed in
create or replace function public.answer_done_evidence(p_note uuid, p_answer text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
begin
  if me is null then raise exception 'Not signed in'; end if;
  return public.done_evidence_answer(me, p_note, p_answer);
end;
$$;
revoke all on function public.answer_done_evidence(uuid, text) from public, anon;
grant execute on function public.answer_done_evidence(uuid, text) to authenticated;

-- WhatsApp: as the seat whose card it was (R162), server only
create or replace function public.answer_done_evidence_as(p_actor uuid, p_note uuid, p_answer text)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.done_evidence_answer(p_actor, p_note, p_answer);
$$;
revoke all on function public.answer_done_evidence_as(uuid, uuid, text) from public, anon, authenticated;

-- WhatsApp «↩️ تراجع» after «قفّلها ✓»: as the seat that tapped (R162), never the company the login last opened in the
-- app; undo_task_changes keeps every check (only its own log row, 7 days for a reply close, nobody acted since — R108)
create or replace function public.undo_task_changes_as(p_actor uuid, p_log uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  acct uuid;
begin
  select user_id, account_id into uid, acct from public.profiles where id = p_actor;
  if uid is null then raise exception 'No signed-in user behind this profile'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('muntej.acting_account', acct::text, true);
  return public.undo_task_changes(p_log);
end;
$$;
revoke all on function public.undo_task_changes_as(uuid, uuid) from public, anon, authenticated;

-- ─── undo: the note follows it, the giver is told it came back ────────────────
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
  -- the review it opened is gone: so are the reviewer's lines (its own close lines, and reviews_notify's «review:<id>»)
  update public.alerts set read_at = now() where dedupe_key like 'closed_by_reply:' || new.id || ':%' and read_at is null;
  update public.alerts set read_at = now()
   where task_id = new.task_id and kind = 'new_submission' and dedupe_key like 'review:%' and read_at is null
     and created_at >= new.created_at - interval '5 seconds';
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
  select t.assigner_id, 'changed_for_you', new.actor_id, t.id,
         left(format('"%s" is open again: the close was undone', t.title), 200), '',
         left(format('«%s» رجعت مفتوحة: تراجعوا عن قفلها', t.title), 200), '',
         'closed_by_reply_undone:' || new.id
    from public.tasks t
   where t.id = new.task_id and t.assigner_id is not null and t.assigner_id is distinct from t.owner_id
     and not public.same_login(t.assigner_id, new.actor_id)
  on conflict (dedupe_key) do nothing;
  return new;
end;
$$;
drop trigger if exists evidence_close_undone on public.activity_log;
create trigger evidence_close_undone after update of undone_at on public.activity_log
  for each row execute function public.evidence_close_undone();

-- the close and «لا، باقية» send their own, clearer lines: the generic "changed for you" skips them (R34)
do $do$
declare
  def text := pg_get_functiondef('public.notify_subject_of_change'::regproc);
  anchor text := $$'cancel_asked', 'cancel_kept')$$;
begin
  if position('evidence_rejected' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'notify_subject_of_change changed shape: patch it by hand'; end if;
  execute replace(def, anchor, $$'cancel_asked', 'cancel_kept', 'closed_by_reply', 'evidence_rejected')$$);
end;
$do$;

-- ─── «يحتاجك»: an open note waits there (one list, one number — R106, R139) ─────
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
     order by e.task_id, e.created_at desc
  ) y;
$$;
revoke all on function public.needs_you_items(uuid) from public, anon, authenticated;

-- ─── Saree3 tells testers about it (R69) ───────────────────────────────────────
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('done_evidence', 'all', now(), true, 'Looks done? Close it in one tap',
   'يبان إنها خلصت؟ قفّلها بلمسة',
   'When a later email, chat or WhatsApp message shows a task is finished, Saree3 shows you the words and asks: one tap closes it, or keeps it open. A task that needs proof goes for review with the message attached.',
   'إذا إيميل أو محادثة أو واتساب بعدها يبيّن إن المهمة خلصت، سريع يوريك الكلام ويسألك: لمسة تقفّلها، أو تخليها مفتوحة. واللي تحتاج إثبات تروح للمراجعة والرسالة مرفقة معها.', -38)
on conflict (key) do nothing;
