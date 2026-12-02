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
      const asBoss = (q) => sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${user_id}","role":"authenticated"}', true); ${q}`);
      const plan = await asBoss(`explain (analyze, format text) select count(*) from public.followups where status in ('sent', 'replied');`);
      const line = (plan ?? []).map((r) => r['QUERY PLAN']).find((l) => /Execution Time/.test(l ?? '')) ?? '';
      const ms = Number(/([d.]+) ms/.exec(line)?.[1] ?? NaN);
      expect(ms < 500, `took ${line || JSON.stringify(plan).slice(0, 300)}`);
      const [seen] = await asBoss(`select count(*)::int n, count(*) filter (where not public.can_see_task(task_id))::int wrong from public.followups;`);
      const [want] = await asBoss(`select count(*)::int n from public.followups f where public.can_see_task(f.task_id);`);
      expect(seen.wrong === 0 && seen.n === want.n, `sees ${seen.n}, should ${want.n}, ${seen.wrong} not theirs`);
      const [them] = await sql(`select f.id from public.followups f join public.tasks t on t.id = f.task_id join public.profiles o on o.id = t.owner_id where o.account_id <> '${QA_ACCOUNT}' limit 1`);
      const hidden = await get(`followups?select=id&id=eq.${them.id}`, jwt);
      expect(hidden.length === 0, 'another company’s follow-up is readable');
      return `${ms} ms`;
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
