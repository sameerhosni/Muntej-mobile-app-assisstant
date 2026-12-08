-- Backlog 3.00c «اللي خلص، يختفي» (owner approved all 8 items 2 Dec 2026, "build it" 8 Dec): what is finished leaves.
--   2 / 8  an alert is marked read the moment its request is decided, from anywhere (app, WhatsApp, chat, server):
--          a decision leaves «pending», a review gets its decision, a task leaves «submitted», a task is done / cancelled
--   4 / 6  your own reply in the same conversation closes your found request (intake-core); the person who asked, when
--          they are a Muntej teammate, gets one in-app line (kind reply_closed, never pushed) with «↩️ رجّعها»
--          (bring_back_reply_closed, below)
--   7      the old ones: unread alerts on decided requests, reviewed work and closed tasks are marked read (only read_at:
--          nothing is deleted, no decision's status changes)
-- Testers first (features.finished_leaves, R69): each trigger asks feature_on_for() for the alert's own reader.
-- Only read_at changes: no new alert comes from these triggers (R34, R192). Idempotent: safe to run twice.

-- ─── the feature row (Saree3 tells people about it) ──────────────────────────
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('finished_leaves', 'manager', now(), true, 'What is finished leaves',
   'اللي خلص، يختفي',
   'Once you answer something it leaves «Needs you» at once, its alert is marked read wherever you answered it (app or WhatsApp), and its phone notification goes away. Your own reply in a conversation closes the request too.',
   'أول ما تجاوب على شي يطلع من «يحتاجك» على طول، وتنبيهه ينقرأ وين ما جاوبت (التطبيق أو الواتساب)، وإشعاره يختفي من الجوال. وردّك في المحادثة يقفل الطلب بعد.', -40)
on conflict (key) do nothing;

-- ─── a new alert kind: «أحمد رد عليك في المحادثة» (in the app only) ───────────
do $do$
declare
  def text;
begin
  select pg_get_constraintdef(c.oid) into def
    from pg_constraint c where c.conname = 'alerts_kind_check' and c.conrelid = 'public.alerts'::regclass;
  if def is null then raise exception 'alerts_kind_check is missing: patch it by hand'; end if;
  if position('''reply_closed''' in def) > 0 then return; end if;
  if position('ARRAY[' in def) = 0 then raise exception 'alerts_kind_check changed shape: patch it by hand'; end if;
  execute 'alter table public.alerts drop constraint alerts_kind_check';
  execute 'alter table public.alerts add constraint alerts_kind_check ' || replace(def, 'ARRAY[', 'ARRAY[''reply_closed''::text, ');
end;
$do$;

-- ─── 2. a decision leaves «pending»: its alert, and a grouped escalation alert once every card in it is decided ───
create or replace function public.leaves_on_decision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if old.status is distinct from 'pending' or new.status = 'pending' then
    return new;
  end if;
  update public.alerts a set read_at = now()
   where a.read_at is null
     and a.dedupe_key = 'decision:' || new.id
     and public.feature_on_for('finished_leaves', a.profile_id);
  -- «escd:<to>:<id,id>»: one alert can name several late-task cards; it is read when none of them still waits
  update public.alerts a set read_at = now()
   where a.read_at is null
     and a.dedupe_key like 'escd:%' || new.id || '%'
     and public.feature_on_for('finished_leaves', a.profile_id)
     and not exists (select 1 from public.decisions d
                      where d.status = 'pending' and d.id <> new.id
                        and d.id::text = any (string_to_array(split_part(a.dedupe_key, ':', 3), ',')));
  return new;
end;
$fn$;
revoke all on function public.leaves_on_decision() from public, anon, authenticated;
drop trigger if exists decisions_leave on public.decisions;
create trigger decisions_leave after update of status on public.decisions
  for each row execute function public.leaves_on_decision();

-- ─── 2 / 8. a review gets its decision (approved / sent back): its «خلّص: …» alert ───
create or replace function public.leaves_on_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if old.decision is not null or new.decision is null then
    return new;
  end if;
  update public.alerts a set read_at = now()
   where a.read_at is null
     and a.dedupe_key = 'review:' || new.id
     and public.feature_on_for('finished_leaves', a.profile_id);
  return new;
end;
$fn$;
revoke all on function public.leaves_on_review() from public, anon, authenticated;
drop trigger if exists reviews_leave on public.reviews;
create trigger reviews_leave after update of decision on public.reviews
  for each row execute function public.leaves_on_review();

-- ─── 2. a task leaves «submitted», or is done / cancelled ───────────────────────
create or replace function public.leaves_on_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if old.status is not distinct from new.status then
    return new;
  end if;
  if old.status = 'submitted' then
    update public.alerts a set read_at = now()
     where a.read_at is null and a.task_id = new.id and a.kind = 'new_submission'
       and public.feature_on_for('finished_leaves', a.profile_id);
  end if;
  if new.status in ('done', 'cancelled') then
    update public.alerts a set read_at = now()
     where a.read_at is null and a.task_id = new.id
       and a.kind in ('detail_asked', 'cancel_asked', 'task_comment', 'decision_waiting', 'new_submission', 'task_late')
       and public.feature_on_for('finished_leaves', a.profile_id);
  end if;
  return new;
end;
$fn$;
revoke all on function public.leaves_on_task() from public, anon, authenticated;
drop trigger if exists tasks_leave on public.tasks;
create trigger tasks_leave after update of status on public.tasks
  for each row execute function public.leaves_on_task();

-- ─── 6. «↩️ رجّعها» for the person who asked ────────────────────────────────────
-- Their alert's key is «reply_closed:<incoming item>:<index>:<asker>»: the request their reply closed goes back on the
-- user's list, only while it is still closed by that reply (an old tap says what really happened, R133). The user is
-- told in the app (never pushed), and it is logged (R72).
create or replace function public.bring_back_reply_closed(p_alert uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  me uuid := public.current_profile_id();
  a public.alerts%rowtype;
  item_id uuid;
  idx int;
  it public.incoming_items%rowtype;
  s jsonb;
  who text;
  who_ar text;
begin
  if me is null then raise exception 'Not signed in'; end if;
  select * into a from public.alerts where id = p_alert;
  -- the alert is this login's (any of its seats)
  if a.id is null or a.kind <> 'reply_closed' or a.dedupe_key not like 'reply_closed:%'
     or not exists (select 1 from public.profiles p join public.profiles q on q.user_id = p.user_id
                    where p.id = me and q.id = a.profile_id) then
    return 'not_yours';
  end if;
  item_id := split_part(a.dedupe_key, ':', 2)::uuid;
  idx := split_part(a.dedupe_key, ':', 3)::int;
  select * into it from public.incoming_items where id = item_id for update;
  s := it.suggestions -> idx;
  update public.alerts set read_at = coalesce(read_at, now()) where id = a.id;
  if it.id is null or s is null then return 'gone'; end if;
  if s ->> 'state' <> 'ignored' or coalesce((s ->> 'closed_by_reply')::boolean, false) is false then
    -- already back on the list, added, or decided another way
    return 'moved_on';
  end if;
  s := (s - 'closed_by_reply' - 'reply_quote') || jsonb_build_object('state', 'new');
  update public.incoming_items set suggestions = jsonb_set(suggestions, array[idx::text], s), status = 'new' where id = it.id;
  select split_part(full_name, ' ', 1), split_part(coalesce(full_name_ar, full_name), ' ', 1) into who, who_ar
    from public.profiles where id = a.profile_id;
  insert into public.activity_log (actor_type, actor_id, subject_id, action, summary, summary_ar, reason, undoable)
  values ('user', a.profile_id, it.owner_id, 'reply_close_undone',
          left(format('%s brought "%s" back to your list: it isn''t finished', coalesce(who, 'Someone'), s ->> 'title'), 300),
          left(format('%s رجّع «%s» لقائمتك: ما انتهت', coalesce(who_ar, who, 'أحد'), s ->> 'title'), 300),
          null, false);
  -- the user sees why it came back (in the app only: delivered_at set, so it is never pushed)
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key, delivered_at)
  values (it.owner_id, 'reply_closed', a.profile_id, null,
          left(format('%s brought back: %s', coalesce(who, 'Someone'), s ->> 'title'), 200),
          'They say it isn''t finished. It is back on your list from your tools.',
          left(format('%s رجّع: %s', coalesce(who_ar, who, 'أحد'), s ->> 'title'), 200),
          'يقول إنها ما انتهت. رجعت لقائمتك من أدواتك.',
          'reply_back:' || it.id || ':' || idx || ':' || extract(epoch from now())::bigint, now())
  on conflict (dedupe_key) do nothing;
  return 'restored';
end;
$fn$;
revoke all on function public.bring_back_reply_closed(uuid) from public, anon;
grant execute on function public.bring_back_reply_closed(uuid) to authenticated;

-- ─── 7. the old ones (owner, 2 Dec 2026): only marked read, nothing deleted, no decision's status changed ───
update public.alerts a set read_at = now()
  from public.decisions d
 where a.read_at is null and a.dedupe_key = 'decision:' || d.id and d.status <> 'pending';
update public.alerts a set read_at = now()
 where a.read_at is null and a.dedupe_key like 'escd:%'
   and not exists (select 1 from public.decisions d where d.status = 'pending'
                     and d.id::text = any (string_to_array(split_part(a.dedupe_key, ':', 3), ',')));
update public.alerts a set read_at = now()
  from public.reviews v
 where a.read_at is null and a.dedupe_key = 'review:' || v.id and v.decision is not null;
update public.alerts a set read_at = now()
  from public.tasks t
 where a.read_at is null and t.id = a.task_id
   and (   (t.status in ('done', 'cancelled')
            and a.kind in ('detail_asked', 'cancel_asked', 'task_comment', 'decision_waiting', 'new_submission', 'task_late'))
        or (t.status <> 'submitted' and a.kind = 'new_submission'));
