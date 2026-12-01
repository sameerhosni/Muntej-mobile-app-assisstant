-- Home's activity list was slow (owner, 30 Nov 2026: "it takes time loading"). `select * from activity_log order by
-- created_at desc limit 300` walked the whole table newest-first and ran the read policy's checks (current_profile_id,
-- is_manager_of, can_see_task — security-definer, so ~3 ms a row) on every company's rows: 2 s for a busy manager,
-- 23 s for a quiet one, so the database cut it off with a 500.
--
-- Fix: every row knows its company (account_id, worked out by the database from the person it is about, else who did
-- it, else the task's owner — never taken from the caller), and the policy reads only your company's rows through an
-- index, with the per-person values worked out once per query instead of once per row. Who can see what is unchanged:
-- a row with no company had no person or task, so nobody could see it before either.

alter table public.activity_log add column if not exists account_id uuid;

create or replace function public.activity_log_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- always recomputed, so a caller can't place a row in another company
  new.account_id := coalesce(
    (select p.account_id from public.profiles p where p.id = new.subject_id),
    (select p.account_id from public.profiles p where p.id = new.actor_id),
    (select p.account_id from public.tasks t join public.profiles p on p.id = t.owner_id where t.id = new.task_id)
  );
  return new;
end;
$$;

drop trigger if exists activity_log_account on public.activity_log;
create trigger activity_log_account
  before insert or update of subject_id, actor_id, task_id, account_id on public.activity_log
  for each row execute function public.activity_log_account();

-- backfill (the trigger fills it)
update public.activity_log set account_id = null where account_id is null;

create index if not exists activity_account_created_idx on public.activity_log (account_id, created_at desc);

drop policy if exists activity_select on public.activity_log;
create policy activity_select on public.activity_log
  for select to authenticated
  using (
    account_id = (select public.current_account_id())
    and (
      actor_id = (select public.current_profile_id())
      or subject_id = (select public.current_profile_id())
      -- an admin manages everyone in the company (is_manager_of's admin case, without the per-row call)
      or ((select public.is_admin()) and subject_id is not null)
      or public.is_manager_of(subject_id)
      or (task_id is not null and public.can_see_task(task_id))
    )
  );
