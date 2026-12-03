// Owner, 30 Nov 2026: "it takes time loading". Home's activity read (`activity_log` newest-first, 300 rows) took 2 s for
// a busy manager and 23 s for a quiet one (the database then cut it off: a 500), because the read rules ran per row over
// every company's rows. Judged in the database: the read stays fast, a row is filed under its company by the database
// (never by the caller), and another company's rows stay out of sight.
export async function activityCases({ check, expect, sql, jwt, get, ids }) {
  const { QA_BOSS, QA_ACCOUNT } = ids;
  const DEMO = 'c0000000-0000-4000-b000-000000000001'; // the seed demo company, never a customer's
  const made = [];
  try {
    await check('activity', 'Home’s activity list (300 newest) answers in under half a second in the database', async () => {
      const [{ user_id }] = await sql(`select user_id from public.profiles where id = '${QA_BOSS}'`);
      const plan = await sql(`begin; set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${user_id}","role":"authenticated"}', true);
        explain (analyze, format text) select * from public.activity_log order by created_at desc limit 300;`);
      const line = (plan ?? []).map((r) => r['QUERY PLAN']).find((l) => /Execution Time/.test(l ?? '')) ?? '';
      const ms = Number(/([\d.]+) ms/.exec(line)?.[1] ?? NaN);
      expect(ms < 500, `took ${line || JSON.stringify(plan).slice(0, 300)}`);
      // and the app's own read works (no 500)
      const rows = await get('activity_log?select=id&order=created_at.desc&limit=300', jwt);
      expect(Array.isArray(rows), `the app's read returned ${JSON.stringify(rows).slice(0, 200)}`);
      return `${ms} ms, ${rows.length} rows`;
    });

    // 2 Dec 2026: Home counts follow-ups; the read rule ran per row over all of them (0.6-1.2 s, up to 8 s)
    await check('activity', 'Home’s follow-ups count answers in under half a second, and shows exactly the tasks you can see', async () => {
      const [{ user_id }] = await sql(`select user_id from public.profiles where id = '${QA_BOSS}'`);
      const claims = `select set_config('request.jwt.claims', '{"sub":"${user_id}","role":"authenticated"}', true);`;
      const asBoss = (q) => sql(`begin; set local role authenticated; ${claims} ${q}`);
      const plan = (await asBoss(`explain (analyze, verbose, format text) select count(*) from public.followups where status in ('sent', 'replied');`)).map((r) => r['QUERY PLAN'] ?? '');
      const line = plan.find((l) => /Execution Time/.test(l)) ?? '';
      const ms = Number(/([\d.]+) ms/.exec(line)?.[1] ?? NaN);
      expect(ms < 500, `took ${line || plan.join(' ').slice(0, 300)}`);
      // security definer, so never inlined: the old rule's filter names them
      expect(!plan.some((l) => /can_see_task|is_manager_of/.test(l)), 'the read rule runs a heavy check per row again');
      // (the reset company has none: one made here, cancelled so the job never picks it up)
      const [own] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA own follow-up', '${QA_BOSS}', '${QA_BOSS}', 'cancelled') returning id`);
      await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, message, status) values ('${own.id}', '${QA_BOSS}', now(), 'QA', 'cancelled')`);
      try {
      // what he should see, counted WITHOUT the rule under test (claims set, role not authenticated — R178), once per task
      const [want] = await sql(`begin; ${claims} with v as materialized (select t.id from public.tasks t where exists (select 1 from public.followups f where f.task_id = t.id) and public.can_see_task(t.id))
        select count(*)::int n from public.followups f join v on v.id = f.task_id;`);
      const [seen] = await asBoss('select count(*)::int n from public.followups;');
      expect(want.n > 0 && seen.n === want.n, `sees ${seen.n}, should ${want.n}`);
      // another company's, made here (cancelled: the job never picks it up)
      const [them] = await sql(`select id from public.profiles where account_id = '${DEMO}' and status <> 'deleted' limit 1`);
      const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA other company', '${them.id}', '${them.id}', 'cancelled') returning id`);
      try {
        const [f] = await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, message, status) values ('${t.id}', '${them.id}', now(), 'QA', 'cancelled') returning id`);
        expect((await get(`followups?select=id&id=eq.${f.id}`, jwt)).length === 0, 'another company’s follow-up is readable');
      } finally {
        await sql(`delete from public.tasks where id = '${t.id}'`);
      }
      return `${ms} ms, ${seen.n} follow-ups`;
      } finally {
        await sql(`delete from public.tasks where id = '${own.id}'`);
      }
    });

    // 2 Dec 2026, the owner's screenshot: the super admin's dashboard said it couldn't get the numbers (23 s, cut off at 8)
    await check('activity', 'The super admin’s dashboard numbers come back in time, and the jobs count is the last day’s', async () => {
      const [{ user_id }] = await sql("select user_id from public.profiles where role = 'super_admin' and user_id is not null and status <> 'deleted' order by created_at limit 1");
      const [row] = await sql(`begin; set local role authenticated; set local statement_timeout = '8s';
        select set_config('request.jwt.claims', '{"sub":"${user_id}","role":"authenticated"}', true);
        with t as materialized (select clock_timestamp() as t0), o as materialized (select public.system_overview() as v from t)
        select o.v -> 'health' ->> 'jobs_run' as jobs, o.v -> 'totals' ->> 'companies' as companies, o.v -> 'totals' ->> 'active' as active, o.v -> 'totals' ->> 'invited' as invited, o.v -> 'totals' ->> 'open' as open, o.v -> 'totals' ->> 'tasks_7d' as tasks_7d, o.v -> 'totals' ->> 'tasks_prev_7d' as tasks_prev, (select sum((d ->> 'n')::int) from jsonb_array_elements(o.v -> 'per_day') d) as chart, o.v -> 'health' ->> 'alerts' as alerts, o.v -> 'companies' as list, (extract(epoch from clock_timestamp() - t.t0) * 1000)::int as ms from t, o;`);
      expect(row.ms < 4000, `took ${row.ms} ms`);
      const [h] = await sql("select count(*)::int n from (select start_time from cron.job_run_details order by runid desc limit 20000) x where start_time > now() - interval '24 hours'");
      expect(Number(row.companies) > 0 && Math.abs(Number(row.jobs) - h.n) <= 30, `jobs ${row.jobs}, should be about ${h.n}`);
      // the owner, 2 Dec 2026: our test company and the Super account stay out of the numbers (counted apart from the function)
      const [{ ids }] = await sql("select array_agg(distinct account_id) as ids from public.profiles where role = 'super_admin' and not hidden and status <> 'deleted'");
      const left = [...ids, QA_ACCOUNT];
      const ours = left.map((x) => `'${x}'`).join(', ');
      expect(ids.length === 1 && !row.list.some((c) => left.includes(c.id)), `super accounts: ${ids.length}; our own company in the list: ${row.list.filter((c) => left.includes(c.id)).map((c) => c.name).join(', ')}`);
      const [w] = await sql(`select (select count(*) from public.profiles where not hidden and role <> 'super_admin' and status = 'active' and account_id not in (${ours}))::int active,
        (select count(*) from public.profiles where not hidden and role <> 'super_admin' and status = 'pending' and account_id not in (${ours}))::int invited,
        (select count(*) from public.tasks t left join public.profiles p on p.id = coalesce(t.assigner_id, t.owner_id) where t.status <> 'cancelled' and t.created_at > now() - interval '14 days' and t.created_at <= now() - interval '7 days' and (p.account_id is null or p.account_id not in (${ours})))::int prev,
        (select count(*) from public.tasks t left join public.profiles p on p.id = coalesce(t.assigner_id, t.owner_id) where t.status <> 'cancelled' and (t.created_at at time zone 'Asia/Riyadh')::date > (now() at time zone 'Asia/Riyadh')::date - 7 and (p.account_id is null or p.account_id not in (${ours})))::int chart,
        (select count(*) from public.tasks t join public.profiles p on p.id = coalesce(t.assigner_id, t.owner_id) where t.status in ('assigned', 'in_progress', 'blocked', 'returned', 'submitted') and p.account_id not in (${ours}) and exists (select 1 from public.profiles s where s.account_id = p.account_id and not s.hidden and s.role <> 'super_admin' and s.status in ('active', 'pending')))::int open,
        (select count(*) from public.tasks t left join public.profiles p on p.id = coalesce(t.assigner_id, t.owner_id) where t.status <> 'cancelled' and t.created_at > now() - interval '7 days' and (p.account_id is null or p.account_id not in (${ours})))::int tasks,
        (select count(*) from public.alerts a join public.profiles p on p.id = a.profile_id where a.delivered_at > now() - interval '24 hours' and p.account_id not in (${ours}))::int alerts,
        (select count(*) from public.profiles p join public.alerts a on a.profile_id = p.id where a.delivered_at > now() - interval '24 hours' and p.account_id in (${ours}))::int our_alerts`);
      expect(Number(row.invited) === w.invited && Number(row.open) === w.open && Number(row.tasks_prev) === w.prev && Number(row.chart) === w.chart, `invited ${row.invited} / ${w.invited}, open ${row.open} / ${w.open}, week before ${row.tasks_prev} / ${w.prev}, chart ${row.chart} / ${w.chart}`);
      expect(Number(row.active) === w.active && Number(row.tasks_7d) === w.tasks, `people ${row.active} / ${w.active}, tasks ${row.tasks_7d} / ${w.tasks}`);
      expect(Math.abs(Number(row.alerts) - w.alerts) <= 3, `alerts ${row.alerts}, should be ${w.alerts} (ours: ${w.our_alerts})`);
      return `${row.ms} ms, ${row.jobs} jobs`;
    });

    await check('activity', 'A new activity row is filed under its company by the database, whatever the caller sends', async () => {
      const other = { id: DEMO };
      const [row] = await sql(`insert into public.activity_log (actor_type, subject_id, action, summary, account_id)
        values ('muntej', '${QA_BOSS}', 'qa_probe', 'QA company probe', '${other.id}') returning id, account_id`);
      made.push(row.id);
      expect(row.account_id === QA_ACCOUNT, `filed under ${row.account_id}`);
      const [moved] = await sql(`update public.activity_log set account_id = '${other.id}' where id = '${row.id}' returning account_id`);
      expect(moved.account_id === QA_ACCOUNT, `an update moved it to ${moved.account_id}`);
      return 'filed by the database';
    });

    await check('activity', 'Another company’s activity stays out of sight', async () => {
      const [them] = await sql(`select id from public.profiles where account_id = '${DEMO}' and status <> 'deleted' limit 1`);
      const [row] = await sql(`insert into public.activity_log (actor_type, subject_id, action, summary)
        values ('muntej', '${them.id}', 'qa_probe', 'QA other company probe') returning id`);
      made.push(row.id);
      const seen = await get(`activity_log?select=id&id=eq.${row.id}`, jwt);
      expect(seen.length === 0, 'the QA manager can read another company’s row');
      return 'hidden';
    });
  } finally {
    if (made.length) await sql(`delete from public.activity_log where id in (${made.map((x) => `'${x}'`).join(',')})`);
  }
}
