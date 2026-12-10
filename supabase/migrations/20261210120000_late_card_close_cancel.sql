-- Owner, 10 Dec 2026 (all 8 items ✓, option A, the exact words): a late task that looks done says so ON its late card.
--   the late card carries the proof   details.evidence on every pending late-task card of the task (the open note: the
--                                     words, who, where, when, the link), kept in step with the note both ways, so the
--                                     app, WhatsApp and «يحتاجك» read one thing and the count stays one (R106, R139)
--   whoever gave it sees it           raise_done_evidence also tells the giver when it was found in the doer's own email
--                                     or WhatsApp; «يحتاجك» lists the note for the giver too, unless their late card
--                                     about that task already shows it
--   «✓ خلصت، قفّلها» · «✕ ألغها»       two more answers of answer_escalation (now a thin wrapper; the old body is
--                                     answer_escalation_core): close = the holder's tap is the approval (close_by_reply,
--                                     the proof kept with it, undoable 7 days); cancel = cancel_task as the giver (Level 1)
--   undo                              «تراجع» of a close brings the late card back at the same level (the ladder is not
--                                     restarted); «رجّعها» of a cancel already reopens it (reopen_restored_decisions)
--   the doer hears who did it         «أحمد قفّل «X»: لقينا الرد في الإيميل «أرسلته» (الثلاثاء). مو صحيح؟ افتحها وتراجع.»

-- ─── close_by_reply: a late-card holder may approve; the doer hears who closed it ──
-- (signature kept; muntej.close_approver = the seat whose late card this is, set only by answer_escalation)
create or replace function public.close_by_reply(
  p_task uuid,
  p_profile uuid,
  p_why text,
  p_quote text default null,
  p_link text default null,
  p_source text default null,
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
  approver boolean := p_actor is not null and coalesce(current_setting('muntej.close_approver', true), '') = p_actor::text;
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
  who text;
  who_ar text;
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null or t.owner_id is distinct from p_profile then return 'not_theirs'; end if;
  if t.status not in ('assigned', 'in_progress', 'blocked', 'returned') then return t.status::text; end if;
  -- a tap: only the seat doing it, the one who gave it, or the holder of its late card (R25)
  if p_actor is not null and p_actor <> t.owner_id and p_actor is distinct from t.assigner_id and not approver then return 'not_theirs'; end if;
  select * into o from public.profiles where id = p_profile;
  by_giver := p_actor is not null and p_actor <> t.owner_id and (p_actor = t.assigner_id or approver);
  can_close := by_giver
    or coalesce(t.closes_itself, false)
    or o.role in ('admin', 'super_admin')
    or ((t.assigner_id is null or t.assigner_id = p_profile) and o.manager_id is null)
    or (t.assigner_id is not null and t.assigner_id <> p_profile and public.is_below(t.assigner_id, p_profile));
  reviewer := case when t.assigner_id is not null and t.assigner_id <> p_profile then t.assigner_id else o.manager_id end;
  ev_ar := case when coalesce(p_quote, '') <> '' then public.evidence_line(p_source, p_quote, p_said_at, true) else left(coalesce(p_why, ''), 200) end;
  ev_en := case when coalesce(p_quote, '') <> '' then public.evidence_line(p_source, p_quote, p_said_at, false) else left(coalesce(p_why, ''), 200) end;
  -- a close from the late card with no message: said in each language
  if coalesce(p_quote, '') = '' and p_why = 'late_card' then
    ev_en := 'closed from the late-task card';
    ev_ar := 'قفّلها من بطاقة التأخير';
  end if;

  -- proof: what was found is attached as the proof; only an approval (the giver's or the late-card holder's tap) or
  -- nobody above to review it closes it, otherwise it goes for review. A close with no message attaches nothing.
  needs_proof := coalesce(t.proof_required, 'none') <> 'none';
  if needs_proof then
    if coalesce(p_quote, '') <> '' or coalesce(p_link, '') <> '' then
      insert into public.evidence (task_id, uploaded_by, type, title, url)
      values (t.id, p_profile, 'link', left(coalesce(nullif(p_quote, ''), p_why, ''), 200), nullif(p_link, ''));
    end if;
    if not by_giver and reviewer is not null then can_close := false; end if;
  end if;
  to_status := case when can_close then 'done' else 'submitted' end;

  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable, undo_payload)
  values (case when p_actor is null then 'muntej' else 'user' end::public.actor_type, actor, p_profile, t.id, 'closed_by_reply',
          case when can_close then format('Closed "%s": %s', t.title, ev_en) else format('Sent "%s" for review: %s', t.title, ev_en) end,
          case when can_close then format('قفّل «%s»: %s', t.title, ev_ar) else format('أرسل «%s» للمراجعة: %s', t.title, ev_ar) end,
          left(coalesce(nullif(p_quote, ''), ev_en, ''), 300), true,
          jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', t.id, 'previous',
            jsonb_build_object('status', t.status, 'progress', t.progress, 'closed_at', coalesce(t.closed_at::text, ''))))))
  returning id into lid;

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
    update public.decisions set status = 'finished', resolved_by = actor, resolved_at = now()
     where task_id = t.id and status = 'pending';
  else
    select coalesce(max(round), 0) + 1 into next_round from public.reviews where task_id = t.id;
    insert into public.reviews (task_id, round, submitted_by, submission_note, reviewer_id)
    values (t.id, next_round, p_profile, left(ev_ar, 500), reviewer);
  end if;

  -- who did it, by name (the doer when Muntej did it on their reply)
  select split_part(full_name, ' ', 1), split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1) into who, who_ar
    from public.profiles where id = actor;

  -- the seat doing it: when Muntej did it, or someone above tapped (never to whoever tapped, R34)
  if p_actor is null or (by_giver and not public.same_login(p_actor, p_profile)) then
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (p_profile, 'changed_for_you', p_actor, t.id,
            left(case when by_giver then format('%s closed "%s"', coalesce(who, 'Someone'), t.title)
                      when can_close then format('"%s" is closed', t.title) else format('"%s" went for review', t.title) end, 200),
            -- only whoever closed it can undo it (undo_task_changes): the doer is pointed at them, never at a button
            -- that would refuse him (R1)
            left(ev_en || case when by_giver then format('. Not right? Tell %s.', coalesce(who, 'them')) else '. Not right? Open it and undo.' end, 300),
            left(case when by_giver then format('%s قفّل «%s»', coalesce(who_ar, who, 'أحد'), t.title)
                      when can_close then format('«%s» انقفلت', t.title) else format('«%s» راحت للمراجعة', t.title) end, 200),
            left(ev_ar || case when by_giver then format('. مو صحيح؟ قل لـ%s.', coalesce(who_ar, who, 'اللي قفّلها')) else '. مو صحيح؟ افتحها وتراجع.' end, 300),
            'closed_by_reply:' || lid)
    on conflict (dedupe_key) do nothing;
  end if;

  -- whoever gave it hears it with the words, by the name of whoever closed it
  if can_close then
    if t.assigner_id is not null and t.assigner_id <> p_profile and not public.same_login(t.assigner_id, actor) then
      insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
      values (t.assigner_id, 'changed_for_you', p_profile, t.id,
              left(case when p_actor is null then format('"%s" is closed: %s', t.title, ev_en) else format('%s closed "%s": %s', coalesce(who, 'They'), t.title, ev_en) end, 200),
              '',
              left(case when p_actor is null then format('«%s» انقفلت: %s', t.title, ev_ar) else format('%s قفّل «%s»: %s', coalesce(who_ar, who, 'أحد'), t.title, ev_ar) end, 200),
              '',
              'closed_by_reply:' || lid || ':giver')
      on conflict (dedupe_key) do nothing;
    end if;
  end if;
  return to_status::text;
end;
$$;
revoke all on function public.close_by_reply(uuid, uuid, text, text, text, text, uuid, timestamptz) from public, anon, authenticated;

-- ─── the proof rides on the late card ─────────────────────────────────────────
create or replace function public.evidence_card_json(n public.done_evidence)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('id', n.id, 'source', n.source, 'quote', n.quote, 'said_by', n.said_by, 'said_at', n.said_at,
                            'link', n.link,
                            'line_ar', public.evidence_line(n.source, n.quote, n.said_at, true),
                            'line_en', public.evidence_line(n.source, n.quote, n.said_at, false),
                            'where_ar', public.evidence_where(n.source, true), 'where_en', public.evidence_where(n.source, false),
                            'day_ar', public.evidence_day(n.said_at, true, true), 'day_en', public.evidence_day(n.said_at, false, true));
$$;

-- a new late card picks up the task's open note
create or replace function public.escalation_card_takes_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  n public.done_evidence;
begin
  if not (coalesce(new.details, '{}'::jsonb) ? 'escalation') or new.task_id is null then return new; end if;
  select * into n from public.done_evidence e where e.task_id = new.task_id and e.state = 'open' order by e.created_at desc limit 1;
  if n.id is not null then
    new.details := coalesce(new.details, '{}'::jsonb) || jsonb_build_object('evidence', public.evidence_card_json(n));
  end if;
  return new;
end;
$$;
drop trigger if exists escalation_card_takes_evidence on public.decisions;
create trigger escalation_card_takes_evidence before insert on public.decisions
  for each row execute function public.escalation_card_takes_evidence();

-- a note raised or answered: the task's waiting late cards follow it (status untouched, so the card guard is not involved)
create or replace function public.evidence_follows_cards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.state is not distinct from old.state then return new; end if;
  if new.state = 'open' then
    update public.decisions set details = coalesce(details, '{}'::jsonb) || jsonb_build_object('evidence', public.evidence_card_json(new))
     where task_id = new.task_id and status = 'pending' and details ? 'escalation';
  else
    update public.decisions set details = details - 'evidence'
     where task_id = new.task_id and status = 'pending' and details ? 'escalation' and details -> 'evidence' ->> 'id' = new.id::text;
  end if;
  return new;
end;
$$;
drop trigger if exists evidence_follows_cards on public.done_evidence;
create trigger evidence_follows_cards after insert or update of state on public.done_evidence
  for each row execute function public.evidence_follows_cards();

-- the cards waiting now pick up the notes open now
update public.decisions d
   set details = d.details || jsonb_build_object('evidence', public.evidence_card_json(n))
  from (select distinct on (task_id) * from public.done_evidence where state = 'open' order by task_id, created_at desc) n
 where d.task_id = n.task_id and d.status = 'pending' and d.details ? 'escalation';

-- ─── raising a note: the giver hears it too (found in the doer's own email or WhatsApp) ──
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
  if p_profile is distinct from t.owner_id and p_profile is distinct from t.assigner_id then return null; end if;
  if not public.feature_on_for('done_evidence', p_profile) then return null; end if;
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

  when_ar := case when n.said_at is null then '' else ' ' || public.evidence_day(n.said_at, true, true) || ' في ' || public.evidence_where(n.source, true) end;
  when_en := case when n.said_at is null then '' else ' ' || public.evidence_day(n.said_at, false, true) || ' in ' || public.evidence_where(n.source, false) end;
  -- the seat doing it, the seat it was found for, and whoever gave it (owner, 10 Dec 2026: the giver sees it even when
  -- it was found in the doer's own email or WhatsApp, with the exact words). One login hears it once (R34).
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
  select x.pid, 'done_evidence', null, t.id,
         left(format('Looks like "%s" is done', t.title), 200),
         left(case when by_ is null then format('The reply: "%s"%s. Close it?', left(q, 120), when_en)
                   else format('%s replied "%s"%s. Close it?', by_, left(q, 120), when_en) end, 300),
         left(format('يبان إن «%s» خلصت', t.title), 200),
         left(case when by_ is null then format('الرد: «%s»%s. نقفّلها؟', left(q, 120), when_ar)
                   else format('ردّ %s «%s»%s. نقفّلها؟', by_, left(q, 120), when_ar) end, 300),
         'evidence:' || n.id || ':' || x.pid
    from (select distinct on (coalesce(pr.user_id::text, x0.pid::text)) x0.pid
            from (select t.owner_id as pid, 1 as o union all select p_profile, 2 union all select t.assigner_id, 3) x0
            join public.profiles pr on pr.id = x0.pid
           where x0.pid is not null
           order by coalesce(pr.user_id::text, x0.pid::text), x0.o) x
  on conflict (dedupe_key) do nothing;
  return n.id;
end;
$$;
revoke all on function public.raise_done_evidence(uuid, uuid, text, text, text, timestamptz, text, text, text) from public, anon, authenticated;

-- ─── «يحتاجك»: the note waits for the giver too, unless their late card shows it ──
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
       and not exists (select 1 from public.decisions d
                        where d.task_id = e.task_id and d.manager_id = p_profile and d.status = 'pending' and d.details ? 'escalation')
     order by e.task_id, e.created_at desc
  ) y;
$$;
revoke all on function public.needs_you_items(uuid) from public, anon, authenticated;

-- ─── the late card's two new answers ──────────────────────────────────────────
do $do$
begin
  if not exists (select 1 from pg_proc where proname = 'answer_escalation_core' and pronamespace = 'public'::regnamespace) then
    alter function public.answer_escalation(uuid, text, uuid) rename to answer_escalation_core;
  end if;
end;
$do$;
revoke all on function public.answer_escalation_core(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.answer_escalation(p_decision uuid, p_choice text, p_owner uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  me uuid := public.current_profile_id();
  d public.decisions;
  t public.tasks;
  n public.done_evidence;
  lvl int;
  r text;
  lid uuid;
  told boolean;
  task_id_ uuid;
begin
  if p_choice not in ('close', 'cancel') then
    return public.answer_escalation_core(p_decision, p_choice, p_owner);
  end if;
  if me is null then raise exception 'Not signed in'; end if;
  select task_id into task_id_ from public.decisions where id = p_decision;
  -- the task first, then the card (R179)
  select * into t from public.tasks where id = task_id_ for update;
  select * into d from public.decisions where id = p_decision for update;
  if d.id is null or not (coalesce(d.details, '{}'::jsonb) ? 'escalation') then raise exception 'Card not found'; end if;
  if d.manager_id is distinct from me then
    raise exception 'Only the person it went to can answer it · القرار لللي وصلته البطاقة';
  end if;
  if d.status <> 'pending' then return jsonb_build_object('result', 'already', 'answer', d.details ->> 'answer'); end if;
  lvl := (d.details -> 'escalation' ->> 'level')::int;
  perform set_config('muntej.escalation_ok', 'on', true);
  if t.id is null or t.status in ('done', 'cancelled', 'submitted') then
    update public.decisions set status = 'expired', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'closed') where id = d.id;
    return jsonb_build_object('result', 'closed', 'status', t.status);
  end if;
  if t.owner_id is distinct from (d.details -> 'escalation' ->> 'owner_id')::uuid
     or t.due_at is distinct from (d.details -> 'escalation' ->> 'due_at')::timestamptz then
    update public.decisions set status = 'expired', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'stale') where id = d.id;
    return jsonb_build_object('result', 'stale');
  end if;

  if p_choice = 'cancel' then
    -- only whoever gave it (Level 1); cancel_task keeps every rule and remembers this card for «رجّعها»
    if lvl <> 1 then raise exception 'Not on this card'; end if;
    perform public.cancel_task(t.id);
    return jsonb_build_object('result', 'cancelled');
  end if;

  -- close: this tap is the approval; the open note's words go with it as the proof
  select * into n from public.done_evidence e where e.task_id = t.id and e.state = 'open' order by e.created_at desc limit 1 for update;
  perform set_config('muntej.close_approver', me::text, true);
  if n.id is not null then
    r := public.close_by_reply(t.id, t.owner_id, public.evidence_line(n.source, n.quote, n.said_at, false), n.quote, n.link, n.source, me, n.said_at);
  else
    r := public.close_by_reply(t.id, t.owner_id, 'late_card', null, null, null, me, null);
  end if;
  perform set_config('muntej.close_approver', '', true);
  if r not in ('done', 'submitted') then return jsonb_build_object('result', 'closed', 'status', r); end if;
  select l.id into lid from public.activity_log l where l.task_id = t.id and l.action = 'closed_by_reply' order by l.created_at desc limit 1;
  if n.id is not null then
    update public.done_evidence
       set state = case r when 'done' then 'closed' else 'review' end, decided_by = me, decided_at = now(), log_id = lid
     where id = n.id;
    update public.alerts set read_at = now() where dedupe_key like 'evidence:' || n.id || ':%' and read_at is null;
  end if;
  -- the card (already settled by the close) remembers how, so «تراجع» can bring it back (evidence_close_undone)
  update public.decisions set resolved_by = me, details = details || jsonb_build_object('answer', 'close', 'close_log', lid)
   where id = d.id;
  -- (the late-card logs are the close's own row: one line, R34)
  told := exists (select 1 from public.alerts a where a.dedupe_key = 'closed_by_reply:' || lid)
       or exists (select 1 from public.alerts a where a.dedupe_key = 'closed_by_reply:' || lid || ':giver');
  return jsonb_build_object('result', case r when 'done' then 'closed_now' else 'review' end, 'log_id', lid, 'told', told);
end;
$fn$;
revoke all on function public.answer_escalation(uuid, text, uuid) from public, anon;
grant execute on function public.answer_escalation(uuid, text, uuid) to authenticated;

-- ─── undo a close: the note follows it, the late cards come back as they were ──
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
         'closed_by_reply_undone:' || new.id || ':' || x.pid
    from public.tasks t
    cross join lateral (select t.assigner_id as pid union select t.owner_id) x
   where t.id = new.task_id and x.pid is not null
     and not public.same_login(x.pid, new.actor_id)
  on conflict (dedupe_key) do nothing;
  return new;
end;
$$;

-- ─── the report's late lines: the open note of these tasks, in evidence_where / evidence_day's own words (R75) ──
create or replace function public.open_evidence_for(p_tasks uuid[])
returns table (task_id uuid, where_en text, where_ar text, day_en text, day_ar text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (e.task_id) e.task_id,
         public.evidence_where(e.source, false), public.evidence_where(e.source, true),
         public.evidence_day(e.said_at, false), public.evidence_day(e.said_at, true)
    from public.done_evidence e
   where e.task_id = any (p_tasks) and e.state = 'open'
   order by e.task_id, e.created_at desc;
$$;
revoke all on function public.open_evidence_for(uuid[]) from public, anon, authenticated;

-- ─── Saree3 tells everyone (owner: all companies, not testers first — R69) ─────
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('late_card_close', 'all', now(), false, 'Late but looks done? Close or cancel it from the late card',
   'متأخرة بس يبان إنها خلصت؟ قفّلها أو ألغها من بطاقة التأخير',
   'When a late task looks done in an email, chat or WhatsApp, its late card shows the exact words and «✓ Done, close it». The card also has «✕ Cancel the task», and both can be undone.',
   'إذا مهمة متأخرة يبان من إيميل أو محادثة أو واتساب إنها خلصت، بطاقة التأخير توريك الكلام بنصّه وزر «✓ خلصت، قفّلها». وفي البطاقة «✕ ألغ المهمة»، وتقدر تتراجع عن الاثنين.', -40)
on conflict (key) do nothing;