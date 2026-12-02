-- Checked before applying (R169): 12 logins (admin, manager, employee, super admin), task by task: 0 lost, 0 gained;
-- 0 follow-ups without a task. The new rule has a company filter the old one had not: over all 462 tasks and every seat,
-- 0 whose owner, giver, helper or mentioned person is in another company, 0 managers across companies, 0 tasks of nobody.
-- A short wait for the lock, or it fails cleanly and is tried again (a running count can hold the table for seconds).
set local lock_timeout = '3s';
-- Owner, 2 Dec 2026 ("Yes, fix it next"): Home counts follow-ups and the read rule ran can_see_task on each of 25,506
-- rows (mean 579-1215 ms, up to 8 s, then cut off), and followups_write is FOR ALL, so its EXISTS + is_manager_of ran on
-- every read as well. R169: the tasks you can see are worked out once per query. Same rows as before: followups_write's
-- condition (you gave it, or you manage its owner) is part of can_see_task, so it never added a row to a read.
drop policy if exists followups_select on public.followups;
create policy followups_select on public.followups for select to authenticated
  using (task_id = any ((select public.my_visible_task_ids())::uuid[]));

-- the same condition as before, for writing only
drop policy if exists followups_write on public.followups;
create policy followups_insert on public.followups for insert to authenticated
  with check (exists (select 1 from public.tasks t where t.id = followups.task_id
    and (t.assigner_id = public.current_profile_id() or public.is_manager_of(t.owner_id))));
create policy followups_update on public.followups for update to authenticated
  using (exists (select 1 from public.tasks t where t.id = followups.task_id
    and (t.assigner_id = public.current_profile_id() or public.is_manager_of(t.owner_id))))
  with check (exists (select 1 from public.tasks t where t.id = followups.task_id
    and (t.assigner_id = public.current_profile_id() or public.is_manager_of(t.owner_id))));
create policy followups_delete on public.followups for delete to authenticated
  using (exists (select 1 from public.tasks t where t.id = followups.task_id
    and (t.assigner_id = public.current_profile_id() or public.is_manager_of(t.owner_id))));

create index if not exists followups_status_sent_idx on public.followups (status, sent_at);
