-- Owner, 2 Dec 2026: "It's messy here, I need to open new chat for new subject" (option A, consultant items 1–7).
-- One endless thread per seat becomes chats: one per subject, plus one for WhatsApp and one for the setup. Nothing is
-- deleted: the old thread is split where there was a gap of a day, always before one of the person's own messages, so a
-- card stays with its result. An app version that sends no chat id keeps working (the newest app chat).

create table public.chats (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null default 'app' check (kind in ('app', 'whatsapp', 'setup')),
  title text,
  -- 'words' = the person's first words; 'thing' = the task or objective made in it (which replaces the words once)
  title_from text check (title_from in ('words', 'thing')),
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  -- «موضوع جديد» on WhatsApp: what was said before it is no longer sent to the AI
  fresh_at timestamptz
);
create index chats_profile_idx on public.chats (profile_id, last_at desc);
-- one WhatsApp chat and one setup chat per seat
create unique index chats_one_special on public.chats (profile_id, kind) where kind <> 'app';

alter table public.chats enable row level security;
create policy chats_select on public.chats for select to authenticated using (profile_id = (select public.current_profile_id()));
-- written only by the functions below (no insert / update / delete for anyone directly)
revoke insert, update, delete on public.chats from authenticated, anon;

alter table public.chat_messages add column chat_id uuid references public.chats (id) on delete cascade;
-- «مو هذي» on a card is remembered, so a refused card doesn't come back when its chat is opened again
alter table public.chat_messages add column refused_at timestamptz;
create index chat_messages_chat_idx on public.chat_messages (chat_id, created_at desc);

-- the chat to use: by id (made on the first message, always this seat's) or by kind. Never another seat's (R126)
create or replace function public.chat_for(p_id uuid, p_kind text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_profile_id();
  c public.chats;
  k text := coalesce(p_kind, 'app');
begin
  if me is null then
    raise exception 'Not signed in';
  end if;
  if p_id is not null then
    insert into public.chats (id, profile_id) values (p_id, me) on conflict (id) do nothing;
    select * into c from public.chats where id = p_id;
    if c.profile_id is distinct from me then
      raise exception 'This chat is not yours';
    end if;
    return c.id;
  end if;
  -- WhatsApp's own chat: testers first (R69); everyone else keeps sharing with the app
  if k = 'whatsapp' and not public.feature_on('new_chat') then
    k := 'app';
  end if;
  if k = 'app' then
    select * into c from public.chats where profile_id = me and kind = 'app' order by last_at desc limit 1;
    if not found then
      insert into public.chats (profile_id) values (me) returning * into c;
    end if;
    return c.id;
  end if;
  insert into public.chats (profile_id, kind) values (me, k) on conflict (profile_id, kind) where kind <> 'app' do nothing;
  select * into c from public.chats where profile_id = me and kind = k;
  return c.id;
end;
$$;
revoke all on function public.chat_for(uuid, text) from public, anon;
grant execute on function public.chat_for(uuid, text) to authenticated, service_role;

-- every message lands in a chat of its own seat; the chat's title and time follow
create or replace function public.chat_message_chat()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.chats;
  thing text;
begin
  if new.chat_id is null then
    select * into c from public.chats where profile_id = new.profile_id and kind = 'app' order by last_at desc limit 1;
    if not found then
      insert into public.chats (profile_id) values (new.profile_id) returning * into c;
    end if;
    new.chat_id := c.id;
  else
    select * into c from public.chats where id = new.chat_id;
    if c.profile_id is distinct from new.profile_id then
      raise exception 'This chat is not yours';
    end if;
  end if;
  thing := case
    when new.role = 'assistant' and new.action = 'created' then new.payload ->> 'title'
    when new.role = 'assistant' and new.payload ? 'objective_done' then new.payload -> 'objective_done' ->> 'title'
  end;
  update public.chats set
    last_at = greatest(last_at, new.created_at),
    title = case
      when kind <> 'app' then title
      when thing is not null and title_from is distinct from 'thing' then left(thing, 80)
      when title is null and new.role = 'user' then left(regexp_replace(new.content, '\s+', ' ', 'g'), 80)
      else title end,
    title_from = case
      when kind <> 'app' then title_from
      when thing is not null then 'thing'
      when title is null and new.role = 'user' then 'words'
      else title_from end
  where id = new.chat_id;
  return new;
end;
$$;
create trigger chat_message_chat before insert on public.chat_messages
  for each row execute function public.chat_message_chat();

-- the list «محادثاتي»: newest first, only chats that hold something; waiting = its last reply is a card not answered yet
-- (a card is good for 24 hours, as on WhatsApp)
create or replace function public.my_chats()
returns table (id uuid, kind text, title text, last_at timestamptz, waiting boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.id, c.kind, c.title, m.created_at,
         coalesce(m.role = 'assistant' and m.refused_at is null and m.created_at > now() - interval '24 hours'
           and (m.payload ?| array['confirm_update', 'org_proposal', 'objective_proposal', 'bulk_proposal', 'recurring_proposal', 'people_choice', 'duplicate']
             -- confirmed on its own screen (or on WhatsApp), with no message here
             or exists (select 1 from public.team_drafts d where d.id::text = m.payload -> 'team_draft' ->> 'id' and d.status = 'draft')
             or (m.payload ? 'confirm_delete' and exists (select 1 from public.tasks t where t.id::text = m.payload ->> 'id' and t.status not in ('done', 'cancelled')))), false)
    from public.chats c
    join lateral (select x.role, x.payload, x.created_at, x.refused_at from public.chat_messages x
                   where x.chat_id = c.id order by x.created_at desc limit 1) m on true
   where c.profile_id = (select public.current_profile_id())
   order by m.created_at desc
   limit 100;
$$;
revoke all on function public.my_chats() from public, anon;
grant execute on function public.my_chats() to authenticated;

-- «مو هذي»
create or replace function public.refuse_card(p_message uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.chat_messages set refused_at = now()
   where id = p_message and profile_id = public.current_profile_id() and role = 'assistant' and refused_at is null;
$$;
revoke all on function public.refuse_card(uuid) from public, anon;
grant execute on function public.refuse_card(uuid) to authenticated;

-- «موضوع جديد» on WhatsApp: a clean start in the same thread, and answers it was waiting for are dropped
create or replace function public.chat_fresh(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.chats (profile_id, kind, fresh_at) values (p_profile, 'whatsapp', now())
    on conflict (profile_id, kind) where kind <> 'app' do update set fresh_at = now();
  delete from public.wa_pending
   where profile_id = p_profile and key in ('da:' || p_profile, 'cm:' || p_profile, 'tn:' || p_profile, 'tv:' || p_profile, 'note:' || p_profile, 'obfix:' || p_profile);
end;
$$;
revoke all on function public.chat_fresh(uuid) from public, anon, authenticated;
grant execute on function public.chat_fresh(uuid) to service_role;

-- (before the split: it decides whose WhatsApp messages move)
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('new_chat', 'all', now(), true, 'A new chat for every subject',
   'محادثة جديدة لكل موضوع',
   'Tap the title at the top of the chat: start a new one for a new subject, or open an older one.',
   'اضغط العنوان فوق في المحادثة: ابدأ محادثة جديدة لموضوع جديد، أو افتح محادثة قديمة.', -36)
on conflict (key) do nothing;

-- ── the thread people already have: split, nothing deleted ──
do $$
declare
  m record;
  seat uuid;
  app_chat uuid;
  wa_chat uuid;
  prev_at timestamptz;
  prev_wa boolean;
  own_wa boolean;
  is_wa boolean;
  target uuid;
begin
  for m in select id, profile_id, role, content, action, payload, created_at from public.chat_messages order by profile_id, created_at, id loop
    if m.profile_id is distinct from seat then
      seat := m.profile_id; app_chat := null; wa_chat := null; prev_at := null; prev_wa := false;
      -- WhatsApp has its own chat for testers only (R69): everyone else's next WhatsApp turn reads the app thread, so theirs stays
      own_wa := public.feature_on_for('new_chat', seat);
    end if;
    -- a WhatsApp tap's result was saved without its tag: it follows a WhatsApp message within 10 minutes
    is_wa := own_wa and (coalesce(m.payload ->> 'channel' = 'whatsapp', false)
      or (m.role = 'assistant' and prev_wa and m.created_at - prev_at < interval '10 minutes'
          and m.payload ?| array['org_done', 'objective_done', 'bulk_done', 'recurring_done', 'undo_done']));
    if is_wa then
      if wa_chat is null then
        insert into public.chats (profile_id, kind, created_at, last_at) values (seat, 'whatsapp', m.created_at, m.created_at) returning id into wa_chat;
      end if;
      target := wa_chat;
    else
      if app_chat is null or (m.role = 'user' and m.created_at - (select last_at from public.chats where id = app_chat) > interval '1 day') then
        insert into public.chats (profile_id, created_at, last_at) values (seat, m.created_at, m.created_at) returning id into app_chat;
      end if;
      target := app_chat;
    end if;
    update public.chat_messages set chat_id = target where id = m.id;
    update public.chats set
      last_at = m.created_at,
      title = case
        when kind <> 'app' then null
        when m.role = 'assistant' and m.action = 'created' and m.payload ->> 'title' is not null and title_from is distinct from 'thing' then left(m.payload ->> 'title', 80)
        when title is null and m.role = 'user' then left(regexp_replace(m.content, '\s+', ' ', 'g'), 80)
        else title end,
      title_from = case
        when kind <> 'app' then null
        when m.role = 'assistant' and m.action = 'created' and m.payload ->> 'title' is not null then 'thing'
        when title is null and m.role = 'user' then 'words'
        else title_from end
    where id = target;
    prev_at := m.created_at;
    prev_wa := is_wa;
  end loop;
end;
$$;

alter publication supabase_realtime add table public.chats;
