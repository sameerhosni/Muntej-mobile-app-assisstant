-- Google Calendar both ways (backlog 3.00f, owner-approved 4 Dec 2026, picture «الخيار أ»):
--   meetings        a meeting asked for in the chat / voice / WhatsApp («حط اجتماع مع نورة الأحد 5»): a card first,
--                   nothing reaches Google before the person taps «أرسل الدعوة». Cancel keeps the row (R71).
--   oauth_states    + purpose / connection_id / meeting_id: the one-time "send invites" permission (calendar.events)
--                   asked only on the first send (incremental Google sign-in), and the meeting it was asked for
--   incoming_items  Microsoft's calendar reads as 'outlook_calendar' (it was 'calendar', so the Google tile showed it)
--   features        calendar_meetings, testers first (R69)
-- Idempotent; apply as UTF-8 (R74).

create table if not exists public.meetings (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references public.accounts (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  connection_id uuid references public.connections (id) on delete set null,
  -- the "make a meeting" task it closes once the invite is sent (close_by_reply, R105)
  task_id uuid references public.tasks (id) on delete set null,
  chat_id uuid references public.chats (id) on delete set null,
  card_msg_id uuid,
  title text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  tz text not null default 'Asia/Riyadh',
  -- [{profile_id?, name, email, kind: team|outside, seen: free|busy|unknown}]
  attendees jsonb not null default '[]'::jsonb,
  -- the person's own meetings at that time ([{starts_at, ends_at}]) and 3 free times (ISO) for «غيّر الوقت»
  clash jsonb not null default '[]'::jsonb,
  free_slots jsonb not null default '[]'::jsonb,
  google_event_id text,
  html_link text,
  meet_link text,
  status text not null default 'proposed'
    check (status in ('proposed', 'awaiting_permission', 'sending', 'sent', 'dismissed', 'cancelled', 'failed')),
  last_error text,
  sent_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, google_event_id)
);
create index if not exists meetings_profile_idx on public.meetings (profile_id, created_at desc);

alter table public.meetings enable row level security;
drop policy if exists meetings_select on public.meetings;
create policy meetings_select on public.meetings for select to authenticated using (profile_id = (select public.current_profile_id()));
-- written only by the edge functions (service role) after they check the caller
revoke insert, update, delete on public.meetings from authenticated, anon;

alter table public.oauth_states add column if not exists purpose text;
alter table public.oauth_states add column if not exists connection_id uuid;
alter table public.oauth_states add column if not exists meeting_id uuid;

-- Microsoft's calendar has its own source (the Google Calendar tile showed Outlook meetings)
alter table public.incoming_items drop constraint if exists incoming_items_source_check;
alter table public.incoming_items add constraint incoming_items_source_check
  check (source in ('paste', 'share', 'meeting', 'email', 'whatsapp', 'teams', 'slack', 'jira', 'outlook', 'calendar',
                    'outlook_calendar', 'google_chat', 'meet', 'gmail', 'clickup', 'trello', 'notion', 'azure_devops', 'api'));
-- existing Microsoft calendar items: Google's always start with «cal:», Microsoft's are Graph ids. Moved, never deleted;
-- the one person who has the same external id twice keeps the older row where it was.
update public.incoming_items i
   set source = 'outlook_calendar'
 where i.source = 'calendar'
   and i.external_id is not null
   and i.external_id not like 'cal%:%'
   and not exists (select 1 from public.incoming_items o
                    where o.owner_id = i.owner_id and o.source = 'outlook_calendar' and o.external_id = i.external_id);

insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('calendar_meetings', 'all', now(), true, 'Meetings in your Google Calendar',
   'اجتماعاتك في تقويم قوقل',
   'Say «put a meeting with Noura Sunday 5»: I show the invite, its clashes and free times, and send it only when you tap Send. Invites waiting for your answer and prep before meetings come to you too.',
   'قل «حط اجتماع مع نورة الأحد 5»: أوريك الدعوة وتعارضاتها وأوقات فاضية، وما أرسلها إلا لما تضغط «أرسل الدعوة». والدعوات اللي تنتظر ردك والتجهيز قبل الاجتماعات توصلك بعد.', -38)
on conflict (key) do nothing;
