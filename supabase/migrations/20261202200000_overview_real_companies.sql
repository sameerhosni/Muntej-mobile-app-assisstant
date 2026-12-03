-- Owner, 2 Dec 2026: "leave our test company and the Super account out of the dashboard numbers: yes". Every number about
-- companies, people, tasks, alerts and reports leaves those two out (the store demo company still counts). The scheduled jobs count is the server's, so
-- it stays whole. Nothing else changed from 20261202180000.
create or replace function public.system_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  day0 timestamptz := date_trunc('day', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh';
  jobs_failed int := 0;
  jobs_run int := 0;
  run record;
  -- the Super account and Muntej's own QA company
  ours constant uuid[] := array['00000000-0000-4000-a000-000000000001', 'a0000000-0000-4000-b000-000000000001']::uuid[];
begin
  if not public.is_super_admin() then
    raise exception 'Super admin only';
  end if;
  -- pg_cron's run log (may be missing on a project without pg_cron: then 0)
  begin
    for run in execute 'select status, start_time from cron.job_run_details order by runid desc' loop
      continue when run.start_time is null;
      exit when run.start_time <= now() - interval '24 hours';
      jobs_run := jobs_run + 1;
      if run.status = 'failed' then jobs_failed := jobs_failed + 1; end if;
    end loop;
  exception when others then
    jobs_failed := 0; jobs_run := 0;
  end;

  return (
    with al as (
      select count(*) as n,
             count(*) filter (where sent_push) as pushed,
             count(*) filter (where whatsapp_status = 'sent') as wa_sent,
             count(*) filter (where whatsapp_status = 'error') as wa_failed
        from public.alerts x where x.delivered_at > now() - interval '24 hours'
         and not exists (select 1 from public.profiles p where p.id = x.profile_id and p.account_id = any (ours))
    ),
    seat as (
      select p.id, p.account_id, p.status from public.profiles p
       where not p.hidden and p.role <> 'super_admin' and p.status in ('active', 'pending') and p.account_id <> all (ours)
    ),
    task as (
      select * from (
      select t.id, t.status, t.due_at, t.created_at, t.updated_at,
             (select p.account_id from public.profiles p where p.id = coalesce(t.assigner_id, t.owner_id)) as account_id
        from public.tasks t
       where t.status <> 'cancelled'
      ) q where q.account_id is null or q.account_id <> all (ours)
    ),
    per_acc as (
      select a.id, a.name, a.created_at,
             (select count(*) from seat s where s.account_id = a.id and s.status = 'active') as active,
             (select count(*) from seat s where s.account_id = a.id and s.status = 'pending') as invited,
             (select count(*) from task t where t.account_id = a.id and t.created_at > now() - interval '7 days') as tasks_7d,
             (select count(*) from task t where t.account_id = a.id and t.status in ('assigned', 'in_progress', 'blocked', 'returned', 'submitted')) as open,
             (select count(*) from task t where t.account_id = a.id and t.status in ('assigned', 'in_progress', 'blocked', 'returned') and t.due_at < now()) as late,
             (select max(t.updated_at) from task t where t.account_id = a.id) as last_active
        from public.accounts a
       where exists (select 1 from seat s where s.account_id = a.id)
    )
    select jsonb_build_object(
      'at', now(),
      'totals', jsonb_build_object(
        'companies', (select count(*) from per_acc where active > 0),
        'new_companies_7d', (select count(*) from per_acc where created_at > now() - interval '7 days'),
        'idle_companies_7d', (select count(*) from per_acc where active > 0 and tasks_7d = 0),
        'active', (select count(*) from seat where status = 'active'),
        'invited', (select count(*) from seat where status = 'pending'),
        'tasks_7d', (select count(*) from task where created_at > now() - interval '7 days'),
        'tasks_prev_7d', (select count(*) from task where created_at > now() - interval '14 days' and created_at <= now() - interval '7 days'),
        'open', (select coalesce(sum(open), 0) from per_acc),
        'late', (select coalesce(sum(late), 0) from per_acc)
      ),
      'per_day', (
        select jsonb_agg(jsonb_build_object('day', to_char(d at time zone 'Asia/Riyadh', 'YYYY-MM-DD'), 'n',
                 (select count(*) from task t where t.created_at >= d and t.created_at < d + interval '1 day')) order by d)
          from generate_series(day0 - interval '6 days', day0, interval '1 day') d
      ),
      'companies', coalesce((
        select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'active', active, 'invited', invited, 'tasks_7d', tasks_7d,
                                            'open', open, 'late', late, 'last_active', last_active)
                         order by tasks_7d desc, active desc, name)
          from per_acc
      ), '[]'::jsonb),
      'health', jsonb_build_object(
        'alerts', (select n from al),
        'pushed', (select pushed from al),
        'wa_sent', (select wa_sent from al),
        'wa_failed', (select wa_failed from al),
        'reports', (select count(*) from public.daily_summaries s where s.day = (now() at time zone 'Asia/Riyadh')::date and cardinality(s.channels) > 0
                     and not exists (select 1 from public.profiles p where p.id = s.profile_id and p.account_id = any (ours))),
        'jobs_run', jobs_run,
        'jobs_failed', jobs_failed
      )
    )
  );
end;
$$;
revoke all on function public.system_overview() from public, anon;
grant execute on function public.system_overview() to authenticated;
