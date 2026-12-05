-- Escalation matrix + snooze (backlog 3.00b, owner 1–2 Dec 2026, docs/escalation-matrix.md, pictures
-- docs/late-journey-1.png / -2.png). A late task climbs a ladder of people, never stopped by a snooze:
--   due time          the doer's reminder + the giver's line (already built: _shared/late-now.ts)
--   1 working day     reminder 2 names who will be told («لو ما رديت، بعد يومين أبلّغ سعد») and offers 🔕
--   2 working days    no reply → Level 1: a card for the GIVER (⏳ give 2 days · 🔁 move · ⬆️ escalate now)
--   3 working days    still open → Level 2: the DOER's manager (doer in the giver's team → the giver's manager);
--                     the doer and the giver are told «بلّغت سعد»
--   7 working days    Level 3: the next level up, and the company's escalation contact when one is set
--   done afterwards   everyone who was told gets one line «خالد خلّص «X» ✓» (trigger below)
-- Fri/Sat don't count; after hours the step waits for the next working morning 8:00 Riyadh (the runner,
-- supabase/functions/_shared/escalation.ts, called every minute by send-followups). Every step is one row in
-- task_escalations (unique per task, due date, doer, level and person: a run twice never sends twice) and one
-- activity_log row. Testers first (features.escalation, R69): the ladder runs for tasks whose giver is a tester; the
-- snooze for doers who are testers.
-- Company admin settings on accounts: Level 2 days (3), Level 3 days (7), max approved new dates (2), escalation
-- contact (empty). Idempotent: safe to run twice.

-- ─── company settings ─────────────────────────────────────────────────────────
alter table public.accounts add column if not exists escalation_l2_days smallint not null default 3;
alter table public.accounts add column if not exists escalation_l3_days smallint not null default 7;
alter table public.accounts add column if not exists max_new_dates smallint not null default 2;
alter table public.accounts add column if not exists escalation_contact_id uuid references public.profiles (id) on delete set null;
do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'accounts_escalation_days_check' and conrelid = 'public.accounts'::regclass) then
    alter table public.accounts add constraint accounts_escalation_days_check
      -- Level 2 after Level 1 (the giver's card at 2 working days): 3 at least
      check (escalation_l2_days between 3 and 30 and escalation_l3_days between 2 and 60
             and escalation_l3_days > escalation_l2_days and max_new_dates between 0 and 10);
  end if;
end;
$do$;

-- ─── the ladder's steps and the snoozes ───────────────────────────────────────
create table if not exists public.task_escalations (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  -- the due date and the doer this ladder is about: a new date or a new doer starts a new ladder
  due_at timestamptz not null,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  level smallint not null check (level between 1 and 3),
  -- who this step went to (Level 1: the giver; Level 2: the doer's manager; Level 3: the next up / the contact)
  to_id uuid not null references public.profiles (id) on delete cascade,
  -- no_reply · not_closed · missed_new_date · escalate_now
  reason text not null,
  decision_id uuid references public.decisions (id) on delete set null,
  -- everyone else told about this step («بلّغت سعد»): they hear «خلّص ✓» too
  told_ids uuid[] not null default '{}',
  -- «✋ أتابعها أنا»: the next level stops
  taken_by uuid references public.profiles (id) on delete set null,
  taken_at timestamptz,
  done_told_at timestamptz,
  created_at timestamptz not null default now(),
  unique (task_id, due_at, owner_id, level, to_id)
);
create index if not exists task_escalations_task_idx on public.task_escalations (task_id, created_at desc);
create index if not exists task_escalations_to_idx on public.task_escalations (to_id, created_at desc);

create table if not exists public.task_snoozes (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  -- «ساعتين» or «بكرة 8:00» only: a later date goes through «⏳ أحتاج وقت» to the giver
  choice text not null check (choice in ('2h', 'tomorrow')),
  until timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists task_snoozes_task_idx on public.task_snoozes (task_id, created_at desc);

alter table public.task_escalations enable row level security;
alter table public.task_snoozes enable row level security;
drop policy if exists task_escalations_read on public.task_escalations;
-- whoever can see the task (the giver reads the level on the task page — R14), and the person it went to
create policy task_escalations_read on public.task_escalations for select to authenticated
  using (to_id = (select public.current_profile_id()) or public.can_see_task(task_id));
drop policy if exists task_snoozes_read on public.task_snoozes;
create policy task_snoozes_read on public.task_snoozes for select to authenticated
  using (profile_id = (select public.current_profile_id()) or public.can_see_task(task_id));
-- written only by the server functions below
revoke all on public.task_escalations from anon, authenticated;
revoke all on public.task_snoozes from anon, authenticated;
grant select on public.task_escalations to authenticated;
grant select on public.task_snoozes to authenticated;

-- ─── the alert kind ───────────────────────────────────────────────────────────
-- (built from the constraint as it is now, so another migration's kinds stay)
do $do$
declare
  def text;
begin
  select pg_get_constraintdef(c.oid) into def
    from pg_constraint c where c.conname = 'alerts_kind_check' and c.conrelid = 'public.alerts'::regclass;
  if def is null then raise exception 'alerts_kind_check is missing: patch it by hand'; end if;
  if position('''escalation''' in def) > 0 then return; end if;
  if position('ARRAY[' in def) = 0 then raise exception 'alerts_kind_check changed shape: patch it by hand'; end if;
  execute 'alter table public.alerts drop constraint alerts_kind_check';
  execute 'alter table public.alerts add constraint alerts_kind_check ' || replace(def, 'ARRAY[', 'ARRAY[''escalation''::text, ');
end;
$do$;

-- ─── Saudi working time ───────────────────────────────────────────────────────
-- 17:00 Riyadh, `p_days` working days (Sun–Thu) after p_from
create or replace function public.riyadh_working_days_ahead(p_from timestamptz, p_days int)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $fn$
declare
  d date := (p_from at time zone 'Asia/Riyadh')::date;
  n int := 0;
begin
  while n < greatest(p_days, 0) loop
    d := d + 1;
    if extract(isodow from d) not in (5, 6) then n := n + 1; end if;
  end loop;
  return (d + time '17:00') at time zone 'Asia/Riyadh';
end;
$fn$;

-- 08:00 Riyadh on the next working day after p_from («بكرة 8:00»; Thursday → Sunday)
create or replace function public.riyadh_next_morning(p_from timestamptz)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $fn$
declare
  d date := (p_from at time zone 'Asia/Riyadh')::date + 1;
begin
  while extract(isodow from d) in (5, 6) loop
    d := d + 1;
  end loop;
  return (d + time '08:00') at time zone 'Asia/Riyadh';
end;
$fn$;

-- ─── who is above whom ────────────────────────────────────────────────────────
-- the first person above p_from who is still here (active, not a console seat) and not in p_skip; a manager who left
-- is skipped and the one above him is asked (owner's spec: "Manager left → the next active person above")
create or replace function public.escalation_up(p_from uuid, p_skip uuid[] default '{}')
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  cur uuid := p_from;
  nxt uuid;
  st text;
  hid boolean;
  i int := 0;
begin
  loop
    i := i + 1;
    exit when i > 12;
    select manager_id into nxt from public.profiles where id = cur;
    exit when nxt is null or nxt = p_from;
    select status::text, coalesce(hidden, false) into st, hid from public.profiles where id = nxt;
    if st = 'active' and not hid and not (nxt = any (coalesce(p_skip, '{}'))) then
      return nxt;
    end if;
    cur := nxt;
  end loop;
  return null;
end;
$fn$;
revoke all on function public.escalation_up(uuid, uuid[]) from public, anon, authenticated;

-- nobody above: the company's escalation contact, otherwise the company's admin (never someone in p_skip)
create or replace function public.escalation_fallback(p_account uuid, p_skip uuid[] default '{}')
returns uuid
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(
    (select c.id from public.accounts a join public.profiles c on c.id = a.escalation_contact_id
      where a.id = p_account and c.status = 'active' and not coalesce(c.hidden, false) and not (c.id = any (coalesce(p_skip, '{}')))),
    (select p.id from public.profiles p
      where p.account_id = p_account and p.role = 'admin' and p.status = 'active' and not coalesce(p.hidden, false)
        and not (p.id = any (coalesce(p_skip, '{}')))
      order by p.created_at limit 1));
$fn$;
revoke all on function public.escalation_fallback(uuid, uuid[]) from public, anon, authenticated;

-- who a level goes to (owner, 2 Dec 2026):
--   Level 2  the DOER's own manager; when that is the giver (doer in the giver's team), the giver's manager. Doer in
--            another team: that team's manager. Nobody above: the escalation contact, else the admin.
--   Level 3  the next active person above Level 2, plus the escalation contact when one is set.
-- Never the doer, never the giver (he hears every step anyway).
create or replace function public.escalation_targets(p_task uuid, p_level int)
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  t public.tasks;
  acct uuid;
  giver uuid;
  l2 uuid;
  m uuid;
  contact uuid;
  result uuid[] := '{}';
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null or t.owner_id is null or p_level not in (2, 3) then
    return result;
  end if;
  giver := coalesce(t.assigner_id, t.owner_id);
  select account_id into acct from public.profiles where id = t.owner_id;
  l2 := coalesce(public.escalation_up(t.owner_id, array[t.owner_id, giver]),
                 public.escalation_fallback(acct, array[t.owner_id, giver]));
  if p_level = 2 or l2 is null then
    return case when p_level = 2 and l2 is not null then array[l2] else result end;
  end if;
  m := coalesce(public.escalation_up(l2, array[t.owner_id, giver, l2]),
                public.escalation_fallback(acct, array[t.owner_id, giver, l2]));
  if m is not null then result := result || m; end if;
  select c.id into contact
    from public.accounts a join public.profiles c on c.id = a.escalation_contact_id
   where a.id = acct and c.status = 'active' and not coalesce(c.hidden, false);
  if contact is not null and not (contact = any (result)) and contact not in (t.owner_id, giver, l2) then
    result := result || contact;
  end if;
  return result;
end;
$fn$;
revoke all on function public.escalation_targets(uuid, int) from public, anon, authenticated;

-- new dates already approved on a task (a «more time» request said yes, or «⏳ عطه يومين» on a late-task card)
create or replace function public.approved_new_dates(p_task uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $fn$
  select count(*)::int from public.decisions d
   where d.task_id = p_task and d.status = 'approved'
     and (d.type = 'extension_request' or (d.details ? 'escalation' and d.details ->> 'answer' = 'more_time'));
$fn$;
revoke all on function public.approved_new_dates(uuid) from public, anon, authenticated;

-- ─── company settings: read (everyone in the company) and change (its admin) ──
create or replace function public.escalation_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $fn$
  select jsonb_build_object(
    'l2_days', a.escalation_l2_days,
    'l3_days', a.escalation_l3_days,
    'max_new_dates', a.max_new_dates,
    'contact_id', a.escalation_contact_id,
    'can_edit', exists (select 1 from public.profiles p where p.id = public.current_profile_id() and p.role in ('admin', 'super_admin')))
    from public.accounts a where a.id = public.current_account_id();
$fn$;
revoke all on function public.escalation_settings() from public, anon;
grant execute on function public.escalation_settings() to authenticated;

create or replace function public.set_escalation_settings(p_l2 int, p_l3 int, p_max int, p_contact uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  me uuid := public.current_profile_id();
  acct uuid;
  r text;
begin
  select account_id, role::text into acct, r from public.profiles where id = me;
  if me is null or acct is null then raise exception 'Not signed in'; end if;
  if r not in ('admin', 'super_admin') then
    raise exception 'Only the company admin can change this · الإعداد هذا لمدير الشركة';
  end if;
  -- the giver's card comes at 2 working days, so the doer's manager comes after it (3 at least)
  if p_l2 is null or p_l2 < 3 or p_l2 > 30 then raise exception 'Telling their manager: 3 to 30 working days (the card to whoever gave it comes after 2)'; end if;
  if p_l3 is null or p_l3 <= p_l2 or p_l3 > 60 then raise exception 'Telling one level higher must come after telling their manager (up to 60 working days)'; end if;
  if p_max is null or p_max < 0 or p_max > 10 then raise exception 'New due dates: 0 to 10'; end if;
  if p_contact is not null and not exists (
    select 1 from public.profiles where id = p_contact and account_id = acct and status = 'active' and not coalesce(hidden, false)
  ) then
    raise exception 'Pick someone in this company';
  end if;
  update public.accounts
     set escalation_l2_days = p_l2, escalation_l3_days = p_l3, max_new_dates = p_max, escalation_contact_id = p_contact
   where id = acct;
  insert into public.activity_log (actor_type, actor_id, subject_id, action, summary, summary_ar, reason, undoable)
  values ('user', me, me, 'escalation_settings',
          -- counts with their units (R55): يوم عمل / يومين عمل / 3–10 أيام عمل / 11+ يوم عمل · مرة / مرتين / N مرات
          format('Late tasks: tell the person above after %s, one level higher after %s, and %s', p_l2::text || ' working day' || case when p_l2 = 1 then '' else 's' end, p_l3::text || ' working day' || case when p_l3 = 1 then '' else 's' end,
                 case p_max when 0 then 'never suggest more time'
                   else 'stop suggesting more time once the due date moved ' || case p_max when 1 then 'once' when 2 then 'twice' else p_max::text || ' times' end end),
          format('المهام المتأخرة: أبلّغ اللي فوقه بعد %s، والمسؤول الأعلى بعد %s، و%s', case when p_l2 = 1 then 'يوم عمل' when p_l2 = 2 then 'يومين عمل' when p_l2 <= 10 then p_l2::text || ' أيام عمل' else p_l2::text || ' يوم عمل' end, case when p_l3 = 1 then 'يوم عمل' when p_l3 = 2 then 'يومين عمل' when p_l3 <= 10 then p_l3::text || ' أيام عمل' else p_l3::text || ' يوم عمل' end,
                 case p_max when 0 then 'ما أنصح بوقت زيادة أبداً'
                   else 'أوقف أنصح بوقت زيادة بعد ما يتغيّر الموعد ' || case p_max when 1 then 'مرة' when 2 then 'مرتين' else p_max::text || ' مرات' end end),
          'Company admin settings', false);
  return public.escalation_settings();
end;
$fn$;
revoke all on function public.set_escalation_settings(int, int, int, uuid) from public, anon;
grant execute on function public.set_escalation_settings(int, int, int, uuid) to authenticated;

-- ─── snooze («🔕 ذكّرني بعدين») ────────────────────────────────────────────────
-- offered from the 2nd reminder (the first morning reminder after the due time: a `chase:` mark), one task at a
-- time, at most 2 a task a day (Riyadh), only to the person doing it
create or replace function public.snooze_state_for(p_task uuid, p_profile uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  t public.tasks;
  offered boolean;
  used int;
  active_until timestamptz;
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null then return jsonb_build_object('offered', false, 'allowed', false); end if;
  -- a given task whose ladder is on (the giver's switch, as the runner and the autopilot: R1, R69)
  offered := t.owner_id = p_profile
    and t.assigner_id is not null and t.assigner_id <> t.owner_id
    and t.status in ('assigned', 'in_progress', 'blocked', 'returned')
    and t.due_at is not null and t.due_at < now()
    and public.feature_on_for('escalation', t.assigner_id)
    and exists (select 1 from public.autopilot_marks m
                 where m.task_id = t.id and m.key like 'chase:' || t.id || ':%' and m.created_at >= t.due_at);
  select count(*)::int into used from public.task_snoozes s
   where s.task_id = t.id and (s.created_at at time zone 'Asia/Riyadh')::date = (now() at time zone 'Asia/Riyadh')::date;
  select max(s.until) into active_until from public.task_snoozes s where s.task_id = t.id and s.until > now();
  return jsonb_build_object(
    'offered', coalesce(offered, false),
    'allowed', coalesce(offered, false) and used < 2,
    'left', greatest(0, 2 - used),
    'until', active_until,
    'two_hours', now() + interval '2 hours',
    'tomorrow', public.riyadh_next_morning(now()));
end;
$fn$;
revoke all on function public.snooze_state_for(uuid, uuid) from public, anon, authenticated;

-- the app: the signed-in seat's own state on a task
create or replace function public.snooze_state(p_task uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $fn$
  select public.snooze_state_for(p_task, public.current_profile_id());
$fn$;
revoke all on function public.snooze_state(uuid) from public, anon;
grant execute on function public.snooze_state(uuid) to authenticated;

-- the snooze itself, for a given seat (the app passes the signed-in one, WhatsApp the seat whose card it was)
create or replace function public.snooze_task_core(p_actor uuid, p_task uuid, p_choice text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  t public.tasks;
  st jsonb;
  until_at timestamptz;
  used int;
begin
  if p_choice not in ('2h', 'tomorrow') then
    raise exception '«Remind me later» is in 2 hours or tomorrow 8:00. For a later due date, tap «⏳ Need more time»';
  end if;
  -- the task row is locked: two taps at once can't both pass the «2 a day» count (R76)
  select * into t from public.tasks where id = p_task for update;
  if t.id is null then raise exception 'Task not found'; end if;
  if t.owner_id is distinct from p_actor then
    raise exception 'Only the person doing the task can push its reminders to later';
  end if;
  -- an old button re-checks the task first (R133)
  if t.status not in ('assigned', 'in_progress', 'blocked', 'returned') then
    return jsonb_build_object('result', 'closed', 'status', t.status);
  end if;
  st := public.snooze_state_for(p_task, p_actor);
  if not (st ->> 'offered')::boolean then
    return jsonb_build_object('result', 'not_offered');
  end if;
  if not (st ->> 'allowed')::boolean then
    return jsonb_build_object('result', 'limit', 'left', 0);
  end if;
  until_at := case when p_choice = '2h' then now() + interval '2 hours' else public.riyadh_next_morning(now()) end;
  insert into public.task_snoozes (task_id, profile_id, choice, until) values (p_task, p_actor, p_choice, until_at);
  -- the reminders waiting before then wait; ONE reminder comes at the time picked (worded when it's sent: R171)
  update public.followups
     set status = 'skipped', skip_reason = 'snoozed'
   where task_id = p_task and recipient_id = p_actor and status = 'scheduled' and scheduled_at < until_at;
  insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message, message_ar)
  values (p_task, p_actor, until_at, 'push', 'scheduled', '⏰ Reminder you asked for', '⏰ التذكير اللي طلبته');
  select count(*)::int into used from public.task_snoozes s
   where s.task_id = p_task and (s.created_at at time zone 'Asia/Riyadh')::date = (now() at time zone 'Asia/Riyadh')::date;
  insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
  values ('user', p_actor, p_actor, p_task, 'task_snoozed',
          format('Pushed the reminder for "%s" to %s', t.title, to_char(until_at at time zone 'Asia/Riyadh', 'Dy DD Mon HH24:MI')),
          format('أجّل تذكير «%s» لين %s', t.title, to_char(until_at at time zone 'Asia/Riyadh', 'DD/MM HH24:MI')),
          'Remind me later (2 hours / tomorrow 8:00). It never stops the late-task alerts', false);
  return jsonb_build_object('result', 'snoozed', 'until', until_at, 'left', greatest(0, 2 - used));
end;
$fn$;
revoke all on function public.snooze_task_core(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.snooze_task(p_task uuid, p_choice text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  me uuid := public.current_profile_id();
begin
  if me is null then raise exception 'Not signed in'; end if;
  return public.snooze_task_core(me, p_task, p_choice);
end;
$fn$;
revoke all on function public.snooze_task(uuid, text) from public, anon;
grant execute on function public.snooze_task(uuid, text) to authenticated;

-- WhatsApp: as the seat the reminder went to (R162), server only
create or replace function public.snooze_task_as(p_actor uuid, p_task uuid, p_choice text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  return public.snooze_task_core(p_actor, p_task, p_choice);
end;
$fn$;
revoke all on function public.snooze_task_as(uuid, uuid, text) from public, anon, authenticated;

-- ─── answering a late-task card ───────────────────────────────────────────────
-- Level 1 (the giver): more_time (2 working days, 17:00) · move (to the teammate with the most free time, with a new
-- date of 2 working days) · escalate (Level 2 now). Level 2 / 3: mine («✋ أتابعها أنا»: no next level) · ask
-- («💬 اسأله عني»: its own alert to the doer, with Done / Need time / Need help) · move. Its own outcomes in
-- details.answer, status approved with no requested_by, so no other decision trigger reads it as someone's request
-- (R92); a card about a task that closed or moved on since says so and changes nothing (R133). The task is locked
-- before the card, the same order as the triggers on tasks (R179). Only this function and the two triggers below may
-- change a card's status (muntej.escalation_ok; decision_escalation_guard refuses everything else).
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
  esc jsonb;
  lvl int;
  new_due timestamptz;
  target uuid;
  me_en text;
  me_ar text;
  doer_en text;
  doer_ar text;
  to_en text;
  to_ar text;
  when_en text;
  when_ar text;
  names text;
  up_at timestamptz;
  log_id uuid;
  alert_id uuid;
  task_id_ uuid;
begin
  if me is null then raise exception 'Not signed in'; end if;
  select task_id into task_id_ from public.decisions where id = p_decision;
  -- the task first, then the card (R179)
  select * into t from public.tasks where id = task_id_ for update;
  select * into d from public.decisions where id = p_decision for update;
  if d.id is null or not (coalesce(d.details, '{}'::jsonb) ? 'escalation') then
    raise exception 'Card not found';
  end if;
  if d.manager_id is distinct from me then
    raise exception 'Only the person it went to can answer it · القرار لللي وصلته البطاقة';
  end if;
  if d.status <> 'pending' then
    return jsonb_build_object('result', 'already', 'answer', d.details ->> 'answer');
  end if;
  perform set_config('muntej.escalation_ok', 'on', true);
  esc := d.details -> 'escalation';
  lvl := (esc ->> 'level')::int;
  if t.id is null or t.status in ('done', 'cancelled', 'submitted') then
    update public.decisions set status = 'expired', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'closed') where id = d.id;
    return jsonb_build_object('result', 'closed', 'status', t.status);
  end if;
  if t.owner_id is distinct from (esc ->> 'owner_id')::uuid or t.due_at is distinct from (esc ->> 'due_at')::timestamptz then
    update public.decisions set status = 'expired', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'stale') where id = d.id;
    return jsonb_build_object('result', 'stale');
  end if;
  select split_part(full_name, ' ', 1), split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1)
    into me_en, me_ar from public.profiles where id = me;
  select split_part(full_name, ' ', 1), split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1)
    into doer_en, doer_ar from public.profiles where id = t.owner_id;

  if p_choice = 'more_time' then
    if lvl <> 1 then raise exception 'Not on this card'; end if;
    new_due := public.riyadh_working_days_ahead(now(), 2);
    when_en := to_char(new_due at time zone 'Asia/Riyadh', 'Dy DD Mon, HH12:MI AM');
    when_ar := to_char(new_due at time zone 'Asia/Riyadh', 'DD/MM HH12:MI') ||
               case when extract(hour from new_due at time zone 'Asia/Riyadh') < 12 then ' ص' else ' م' end;
    -- this card first: the date change then settles the task's other cards (escalation_cards_follow_task, R94)
    update public.decisions set status = 'approved', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'more_time', 'new_due_at', new_due) where id = d.id;
    update public.tasks set due_at = new_due, expected_close_at = new_due where id = t.id;
    -- the waiting reminders move with the date (as an approved «more time»)
    update public.followups set scheduled_at = scheduled_at + (new_due - t.due_at)
     where task_id = t.id and status = 'scheduled' and new_due > t.due_at;
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    select t.owner_id, 'escalation', me, t.id,
           left(format('⏳ %s gave you more time on "%s": the new due date is %s', me_en, t.title, when_en), 200),
           'Your reminders moved to the new date 👍',
           left(format('⏳ %s عطاك وقت زيادة في «%s»: موعدها الجديد %s', me_ar, t.title, when_ar), 200),
           'وتذكيراتك انتقلت للموعد الجديد 👍',
           'esc_answer:' || d.id || ':' || t.owner_id
     where not public.same_login(t.owner_id, me)
    on conflict (dedupe_key) do nothing;
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', me, t.owner_id, t.id, 'escalation_answered',
            format('Gave %s until %s on "%s" (late-task card)', doer_en, when_en, t.title),
            format('عطى %s وقت لين %s في «%s» (بطاقة التأخير)', doer_ar, when_ar, t.title),
            'Late-task card: ⏳ give 2 more working days', false);
    return jsonb_build_object('result', 'more_time', 'due_at', new_due);
  end if;

  if p_choice = 'move' then
    target := coalesce(p_owner, nullif(d.details ->> 'suggested_owner_id', '')::uuid);
    if target is null then raise exception 'Pick who takes it'; end if;
    if target = t.owner_id then return jsonb_build_object('result', 'same'); end if;
    -- the same rule as every other hand-over tap (set_task_owner_as, R186): someone this seat may give work to
    if target <> me and not exists (select 1 from public.assignable_for(me) a where a = target) then
      return jsonb_build_object('result', 'not_allowed');
    end if;
    -- the date shown on the card, unless it is too close by now (then 2 working days from now)
    new_due := nullif(d.details ->> 'new_due_at', '')::timestamptz;
    if new_due is null or new_due < now() + interval '4 hours' then
      new_due := public.riyadh_working_days_ahead(now(), 2);
    end if;
    select split_part(full_name, ' ', 1), split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1)
      into to_en, to_ar from public.profiles where id = target;
    when_en := to_char(new_due at time zone 'Asia/Riyadh', 'Dy DD Mon, HH12:MI AM');
    when_ar := to_char(new_due at time zone 'Asia/Riyadh', 'DD/MM HH12:MI') ||
               case when extract(hour from new_due at time zone 'Asia/Riyadh') < 12 then ' ص' else ' م' end;
    begin

      -- the chat's own hand-over (update_task_from_chat): the assign rule as this seat (tasks_check_assign), the waiting
      -- reminders go to the new doer and stretch to the new date, the due-date step, logged and undoable
      perform public.update_task_from_chat(t.id, jsonb_build_object('owner_id', target, 'due_at', new_due)
        || case when t.helper_id = target then jsonb_build_object('helper_id', null) else '{}'::jsonb end);
    exception when insufficient_privilege then
      return jsonb_build_object('result', 'not_allowed');
    end;
    -- (the owner change expired this card with the task's others; it is the one answered: approved, its holder not told)
    update public.decisions set status = 'approved', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'move', 'moved_to', target, 'new_due_at', new_due) where id = d.id;
    -- a new doer starts the task: «got it?» first
    update public.tasks set status = 'assigned' where id = t.id and status in ('in_progress', 'blocked', 'returned');
    -- the hand-over's generic line to the new doer is worded as what it is (one line, not two — R34)
    select id into log_id from public.activity_log
     where task_id = t.id and action = 'task_updated' and actor_id = me order by created_at desc limit 1;
    update public.alerts
       set kind = 'task_assigned',
           title = left(format('%s gave you "%s"', me_en, t.title), 200), body = format('Due %s.', when_en),
           title_ar = left(format('%s عطاك «%s»', me_ar, t.title), 200), body_ar = format('موعدها %s.', when_ar)
     where dedupe_key = 'change:' || log_id and delivered_at is null;
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    select x.pid, 'escalation', me, t.id, x.ten, x.ben, x.tar, x.bar, 'esc_answer:' || d.id || ':' || x.pid
      from (values
        (t.owner_id,
         left(format('%s moved "%s" to %s', me_en, t.title, to_en), 200), 'You don’t need to do it anymore.',
         left(format('%s نقل «%s» لـ%s', me_ar, t.title, to_ar), 200), 'ما عادت مطلوبة منك.'),
        (t.assigner_id,
         left(format('%s moved "%s" from %s to %s', me_en, t.title, doer_en, to_en), 200), format('New due %s.', when_en),
         left(format('%s نقل «%s» من %s إلى %s', me_ar, t.title, doer_ar, to_ar), 200), format('موعدها الجديد %s.', when_ar))
      ) as x(pid, ten, ben, tar, bar)
     where x.pid is not null and x.pid <> target and not public.same_login(x.pid, me)
    on conflict (dedupe_key) do nothing;
    -- (no new-doer line here if the generic one was already sent: the hand-over told them)
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', me, t.owner_id, t.id, 'escalation_answered',
            format('Moved "%s" from %s to %s, due %s (late-task card)', t.title, doer_en, to_en, when_en),
            format('نقل «%s» من %s إلى %s، موعدها %s (بطاقة التأخير)', t.title, doer_ar, to_ar, when_ar),
            'Late-task card: 🔁 move it to someone else', false);
    return jsonb_build_object('result', 'moved', 'to', target, 'due_at', new_due);
  end if;

  if p_choice = 'escalate' then
    if lvl <> 1 then raise exception 'Not on this card'; end if;
    -- Level 2 already went for this date and doer: say to whom and when, change nothing (R1)
    select string_agg(split_part(coalesce(nullif(pr.full_name_ar, ''), pr.full_name), ' ', 1), '، '), max(e.created_at)
      into names, up_at
      from public.task_escalations e join public.profiles pr on pr.id = e.to_id
     where e.task_id = t.id and e.due_at = t.due_at and e.owner_id = t.owner_id and e.level >= 2;
    if names is not null then
      return jsonb_build_object('result', 'already_up', 'to', names, 'at', up_at);
    end if;
    -- nobody above to tell: say so, the card stays (R1)
    select string_agg(split_part(coalesce(nullif(pr.full_name_ar, ''), pr.full_name), ' ', 1), '، ') into names
      from unnest(public.escalation_targets(t.id, 2)) x(id) join public.profiles pr on pr.id = x.id;
    if names is null then
      return jsonb_build_object('result', 'nobody_above');
    end if;
    -- the runner (send-followups, every minute) sends Level 2 now, whatever the day or hour
    update public.decisions set status = 'approved', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'escalate') where id = d.id;
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', me, t.owner_id, t.id, 'escalation_answered',
            format('Asked Muntej to tell the person above about "%s" now', t.title), format('طلب تبليغ اللي فوق عن «%s» الحين', t.title),
            'Late-task card: ⬆️ tell the person above now', false);
    return jsonb_build_object('result', 'escalate', 'to', names);
  end if;

  if p_choice = 'mine' then
    if lvl < 2 then raise exception 'Not on this card'; end if;
    update public.task_escalations set taken_by = me, taken_at = now()
     where task_id = t.id and due_at = t.due_at and owner_id = t.owner_id and level = lvl and to_id = me;
    update public.decisions set status = 'approved', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'mine') where id = d.id;
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    select x.pid, 'escalation', me, t.id,
           left(format('✋ %s is following up "%s" personally', me_en, t.title), 200), 'It is late, so they are following it up directly.',
           left(format('✋ %s يتابع «%s» بنفسه', me_ar, t.title), 200), 'لأنها متأخرة، يتابعها بنفسه مباشرة.',
           'esc_answer:' || d.id || ':' || x.pid
      from (select distinct unnest(array[t.owner_id, t.assigner_id]) as pid) x
     where x.pid is not null and not public.same_login(x.pid, me)
    on conflict (dedupe_key) do nothing;
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', me, t.owner_id, t.id, 'escalation_answered',
            format('Is following up "%s" personally, so nobody higher is told', t.title),
            format('يتابع «%s» بنفسه، فما ينبلّغ أحد أعلى', t.title),
            'Late-task card: ✋ I''ll follow it up', false);
    return jsonb_build_object('result', 'mine');
  end if;

  if p_choice = 'ask' then
    if lvl < 2 then raise exception 'Not on this card'; end if;
    if public.same_login(t.owner_id, me) then return jsonb_build_object('result', 'same'); end if;
    -- its own alert to the doer (notify.ts sends it with ✅ / ⏳ / 🆘), never a reminder a snooze or «answered
    -- recently» could swallow (R176); the reply says what really went (R1)
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (t.owner_id, 'escalation', me, t.id,
            left(format('💬 %s asks where "%s" is', me_en, t.title), 200),
            format('It was due %s. Is it done, do you need more time, or do you need help?',
                   to_char(t.due_at at time zone 'Asia/Riyadh', 'Dy DD Mon, HH12:MI AM')),
            left(format('💬 %s يسأل وين وصلت «%s»', me_ar, t.title), 200),
            format('موعدها كان %s. خلصت؟ تحتاج وقت زيادة؟ ولا تحتاج مساعدة؟',
                   to_char(t.due_at at time zone 'Asia/Riyadh', 'DD/MM HH12:MI') ||
                   case when extract(hour from t.due_at at time zone 'Asia/Riyadh') < 12 then ' ص' else ' م' end),
            'esc_ask:' || d.id || ':' || t.owner_id)
    on conflict (dedupe_key) do nothing
    returning id into alert_id;
    update public.decisions set status = 'approved', resolved_by = me, resolved_at = now(),
           details = details || jsonb_build_object('answer', 'ask') where id = d.id;
    insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, summary_ar, reason, undoable)
    values ('user', me, t.owner_id, t.id, 'escalation_answered',
            format('Asked %s about "%s" through Saree3', doer_en, t.title),
            format('سأل %s عن «%s» عن طريق سريع', doer_ar, t.title),
            'Late-task card: 💬 ask them where it is', false);
    return jsonb_build_object('result', 'asked', 'alert_id', alert_id, 'to', doer_ar);
  end if;

  raise exception 'Unknown answer %', p_choice;
end;
$fn$;
revoke all on function public.answer_escalation(uuid, text, uuid) from public, anon;
grant execute on function public.answer_escalation(uuid, text, uuid) to authenticated;

-- WhatsApp: as the seat the card went to (R162: never the company the login last opened in the app), server only
create or replace function public.answer_escalation_as(p_actor uuid, p_decision uuid, p_choice text, p_owner uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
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
  return public.answer_escalation(p_decision, p_choice, p_owner);
end;
$fn$;
revoke all on function public.answer_escalation_as(uuid, uuid, text, uuid) from public, anon, authenticated;

-- ─── the cards' own alerts come grouped from the runner, not one per card (R192) ─
create or replace function public.notify_decision_waiting()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if new.status <> 'pending' then
    return new;
  end if;
  -- a late-task card: the escalation runner sends one grouped message per person (owner's spec: «خالد عنده ٣ مهام»)
  if coalesce(new.details, '{}'::jsonb) ? 'escalation' then
    return new;
  end if;
  insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
  values (
    new.manager_id, 'decision_waiting', new.requested_by, new.task_id,
    left(format('Decision needed: %s', new.title), 200),
    coalesce(new.recommendation, 'Open Decisions to answer it.'),
    left(format('قرار ينتظرك: %s', coalesce(new.title_ar, new.title)), 200),
    coalesce(new.recommendation_ar, new.recommendation, 'افتح القرارات وجاوب.'),
    'decision:' || new.id
  )
  on conflict (dedupe_key) do nothing;
  return new;
end;
$fn$;

-- ─── the 3rd «more time» (2 already approved): marked, and not recommended ────
create or replace function public.decision_extension_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  n int;
  lim int;
  ord_en text;
  ord_ar text;
begin
  if new.type <> 'extension_request' or new.task_id is null then
    return new;
  end if;
  if not public.feature_on_for('escalation', new.manager_id) then
    return new;
  end if;
  n := public.approved_new_dates(new.task_id);
  select a.max_new_dates into lim
    from public.tasks t join public.profiles p on p.id = coalesce(t.assigner_id, t.owner_id) join public.accounts a on a.id = p.account_id
   where t.id = new.task_id;
  if n < coalesce(lim, 2) then
    return new;
  end if;
  ord_en := case n + 1 when 1 then '1st' when 2 then '2nd' when 3 then '3rd' else (n + 1)::text || 'th' end;
  ord_ar := case n + 1 when 1 then 'أول تأجيل' when 2 then 'ثاني تأجيل' when 3 then 'ثالث تأجيل' when 4 then 'رابع تأجيل'
                       when 5 then 'خامس تأجيل' when 6 then 'سادس تأجيل' when 7 then 'سابع تأجيل' when 8 then 'ثامن تأجيل'
                       when 9 then 'تاسع تأجيل' when 10 then 'عاشر تأجيل' else 'تأجيل رقم ' || (n + 1)::text end;
  new.details := coalesce(new.details, '{}'::jsonb) || jsonb_build_object('extension_no', n + 1, 'over_limit', true);
  new.title := left(format('%s request for more time · %s', ord_en, new.title), 200);
  new.title_ar := left(format('%s · %s', ord_ar, coalesce(new.title_ar, new.title)), 200);
  new.recommendation := format('I don’t suggest saying yes: its due date already moved %s. Move the task to someone else, or help them finish it',
                               case n when 1 then 'once' when 2 then 'twice' else n::text || ' times' end);
  new.recommendation_ar := format('ما أنصح توافق: موعدها تغيّر %s قبل. انقلها لشخص ثاني أو ساعده يخلصها',
                                  case n when 1 then 'مرة' when 2 then 'مرتين' else n::text || ' مرات' end);
  return new;
end;
$fn$;
drop trigger if exists decision_extension_count on public.decisions;
create trigger decision_extension_count before insert on public.decisions
  for each row execute function public.decision_extension_count();

-- ─── done after escalating: one line to everyone who was told ─────────────────
create or replace function public.tell_escalated_when_done()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := public.current_profile_id();
  doer_en text;
  doer_ar text;
  r record;
begin
  if new.status = old.status or new.status not in ('done', 'submitted', 'cancelled') then
    return new;
  end if;
  if not exists (select 1 from public.task_escalations where task_id = new.id and done_told_at is null) then
    return new;
  end if;
  if new.status <> 'cancelled' then
    select split_part(full_name, ' ', 1), split_part(coalesce(nullif(full_name_ar, ''), full_name), ' ', 1)
      into doer_en, doer_ar from public.profiles where id = new.owner_id;
    for r in
      select distinct x.pid from (
        select e.to_id as pid from public.task_escalations e where e.task_id = new.id and e.done_told_at is null
        union
        select unnest(e.told_ids) from public.task_escalations e where e.task_id = new.id and e.done_told_at is null
      ) x
    loop
      -- never the doer (it's his own work, R34), never whoever did it; the giver of work sent for review gets the
      -- review card instead (one alert per action)
      continue when r.pid is null or public.same_login(r.pid, new.owner_id) or public.same_login(r.pid, actor);
      continue when new.status = 'submitted' and r.pid = new.assigner_id;
      insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
      values (r.pid, 'escalation', new.owner_id, new.id,
              left(format('%s finished "%s" ✓', coalesce(doer_en, 'They'), new.title), 200), 'The late task is done. Nothing more is needed from you.',
              left(format('%s خلّص «%s» ✓', coalesce(doer_ar, 'المسؤول'), new.title), 200), 'المهمة المتأخرة خلصت، وما يحتاج منك شي.',
              'esc_done:' || new.id || ':' || r.pid || ':' || to_char(now(), 'YYYYMMDDHH24MI'))
      on conflict (dedupe_key) do nothing;
    end loop;
  end if;
  update public.task_escalations set done_told_at = now() where task_id = new.id and done_told_at is null;
  -- the late-task cards still waiting about it have nothing left to decide (R94)
  perform set_config('muntej.escalation_ok', 'on', true);
  update public.decisions set status = 'expired', resolved_at = now(),
         details = details || jsonb_build_object('answer', 'closed')
   where task_id = new.id and status = 'pending' and details ? 'escalation';
  return new;
end;
$fn$;
drop trigger if exists tell_escalated_when_done on public.tasks;
create trigger tell_escalated_when_done after update of status on public.tasks
  for each row execute function public.tell_escalated_when_done();

-- ─── a new date or a new doer settles the task's other late-task cards (R94, R164) ─
-- an approved «more time», «⏳ عطه يومين», a move, an edit in the chat or the app: a card about the old date or the old
-- doer has nothing left to decide. It leaves every list and count at once, and whoever held it hears it once (never the
-- person who made the change — R34)
create or replace function public.escalation_cards_follow_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  actor uuid := public.current_profile_id();
  c record;
begin
  if new.due_at is not distinct from old.due_at and new.owner_id is not distinct from old.owner_id then
    return new;
  end if;
  for c in
    select d.id, d.manager_id from public.decisions d
     where d.task_id = new.id and d.status = 'pending' and d.details ? 'escalation'
       and ((d.details -> 'escalation' ->> 'due_at')::timestamptz is distinct from new.due_at
            or (d.details -> 'escalation' ->> 'owner_id')::uuid is distinct from new.owner_id)
  loop
    perform set_config('muntej.escalation_ok', 'on', true);
    update public.decisions set status = 'expired', resolved_at = now(),
           details = details || jsonb_build_object('answer', 'stale') where id = c.id;
    continue when public.same_login(c.manager_id, actor);
    insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key)
    values (c.manager_id, 'escalation', new.owner_id, new.id,
            left(format('"%s" changed, so the late-task card about it is closed', new.title), 200),
            case when new.due_at is distinct from old.due_at then 'It has a new due date now. Nothing for you to do.' else 'Someone else is doing it now. Nothing for you to do.' end,
            left(format('«%s» تغيّرت، فبطاقة التأخير عنها انقفلت', new.title), 200),
            case when new.due_at is distinct from old.due_at then 'صار لها موعد جديد. ما يحتاج منك شي.' else 'صارت عند شخص ثاني. ما يحتاج منك شي.' end,
            'esc_stale:' || c.id)
    on conflict (dedupe_key) do nothing;
  end loop;
  return new;
end;
$fn$;
drop trigger if exists escalation_cards_follow_task on public.tasks;
create trigger escalation_cards_follow_task after update of due_at, owner_id on public.tasks
  for each row execute function public.escalation_cards_follow_task();

-- ─── only the card's own answers change a late-task card (R92) ────────────────
-- a generic «وافق» (Home, the Decisions screen, WhatsApp «d:») would move its date or owner the wrong way: refused here
-- for every path; answer_escalation and the triggers above set muntej.escalation_ok for their own transaction
create or replace function public.decision_escalation_guard()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  -- (settling a card as its task closes, is cancelled or comes back — expired / finished / pending — stays open to the
  -- existing close paths: settle_cancelled_task, close_by_reply, reopen_restored_decisions…)
  if coalesce(old.details, '{}'::jsonb) ? 'escalation' and new.status is distinct from old.status
     and new.status in ('approved', 'declined')
     and coalesce(current_setting('muntej.escalation_ok', true), '') <> 'on' then
    raise exception 'Answer a late-task card with its own buttons · جاوب بطاقة التأخير بأزرارها'
      using errcode = '42501';
  end if;
  return new;
end;
$fn$;
drop trigger if exists decision_escalation_guard on public.decisions;
create trigger decision_escalation_guard before update of status on public.decisions
  for each row execute function public.decision_escalation_guard();

-- the card answers and snoozes send their own, clearer lines: the generic "changed for you" skips them (R34)
do $do$
declare
  def text := pg_get_functiondef('public.notify_subject_of_change'::regproc);
  anchor text := $q$'closed_by_reply', 'evidence_rejected')$q$;
begin
  if position('escalation_answered' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'notify_subject_of_change changed shape: patch it by hand'; end if;
  execute replace(def, anchor, $q$'closed_by_reply', 'evidence_rejected', 'escalation_answered', 'task_snoozed', 'escalation_settings')$q$);
end;
$do$;

-- ─── Saree3 tells testers about it (R69) ───────────────────────────────────────
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('escalation', 'all', now(), true, 'Late work reaches the right person',
   'المتأخر يوصل للشخص الصح',
   'A late task climbs by itself: reminders first (with "remind me later"), then a card for whoever gave it, then the doer''s manager after 3 working days and the next level after 7. Fridays and Saturdays don''t count. Admins set the days in Settings.',
   'المهمة المتأخرة تصعد لحالها: تذكير أول (مع «ذكّرني بعدين»)، بعدها بطاقة للي عطاها، وبعد 3 أيام عمل لمدير اللي يسويها، وبعد 7 للمستوى اللي فوقه. الجمعة والسبت ما تنحسب. مدير الشركة يحدد الأيام من الإعدادات.', -39)
on conflict (key) do nothing;
