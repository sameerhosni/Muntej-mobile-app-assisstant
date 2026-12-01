-- Owner, 1 Dec 2026: "why were the notifications delayed? … if a task is late I should get a notification at the
-- same time". 1) every skipped follow-up says why; 2) a tool can be read every 5 minutes (and the reader job runs every
-- 5 minutes so that choice is real).

alter table public.followups add column if not exists skip_reason text;

alter table public.connections drop constraint if exists connections_read_every_min_check;
alter table public.connections add constraint connections_read_every_min_check
  check (read_every_min = any (array[0, 5, 10, 30, 60, 180, 1440]));

select cron.alter_job((select jobid from cron.job where jobname = 'sync-sources'), schedule := '*/5 * * * *');
