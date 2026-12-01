// Owner, 1 Dec 2026: "Why were the notifications delayed? We need a notification at the same time. If I have a task
// that is already late I should receive a notification … everyone in the team … on the app or WhatsApp or both".
// Found: 23 tasks went late in 3 days and only 3 people were told. A given task not confirmed yet got one push and then
// silence ("asked once" swallowed every late reminder), never WhatsApp; the first late reminder waited for the next
// working morning; skips had no reason. Judged in the database.
export async function lateCases({ check, expect, fn, sql, ids }) {
  const { QA_BOSS, QA_ACCOUNT } = ids;
  const [them] = await sql(`select id from public.profiles where account_id = '${QA_ACCOUNT}' and id <> '${QA_BOSS}' and status = 'active' and manager_id = '${QA_BOSS}' limit 1`);
  const secret = (await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'"))[0]?.s;
  const made = [];
  const task = async (cols) => {
    const keys = Object.keys(cols);
    const [row] = await sql(
      `insert into public.tasks (${keys.join(', ')}) values (${keys.map((k) => `'${String(cols[k]).replace(/'/g, "''")}'`).join(', ')}) returning id, due_at`,
    );
    made.push(row.id);
    return row;
  };
  const run = () => fn('send-followups', {}, null, { 'x-cron-secret': secret });
  // (a new task's words may still be in translation: the run holds it a minute, as for real)
  const until = async (q) => {
    for (let i = 0; i < 30; i++) {
      await run();
      const rows = await sql(q);
      if (rows?.length) return rows;
      await new Promise((ok) => setTimeout(ok, 4000));
    }
    return [];
  };
  try {
    await check('late', 'The minute a task passes its due time, the doer is reminded and the giver told', async () => {
      const t = await task({ title: `QA late now ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'assigned', due_at: new Date(Date.now() - 60_000).toISOString() });
      const [rem] = await until(`select summary from public.activity_log where task_id = '${t.id}' and action = 'late_reminder' limit 1`);
      expect(!!rem, 'no late reminder for the doer');
      const [giver] = await sql(`select kind from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and kind = 'task_late' limit 1`);
      expect(!!giver, 'the giver was not told');
      const [mark] = await sql(`select key from public.autopilot_marks where key like 'late:${t.id}:%'`);
      expect(!!mark, 'not marked: it could be sent twice');
      await run();
      const [{ n }] = await sql(`select count(*)::int n from public.activity_log where task_id = '${t.id}' and action = 'late_now'`);
      expect(n === 1, `planned ${n} times`);
      return rem.summary;
    });

    await check('late', 'A late task not confirmed yet still gets its late reminder after the one «got it?» push', async () => {
      const t = await task({ title: `QA late unconfirmed ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'assigned', due_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), created_at: new Date(Date.now() - 4 * 86_400_000).toISOString() });
      await sql(`insert into public.activity_log (actor_type, subject_id, task_id, action, summary) values ('muntej', '${them.id}', '${t.id}', 'receipt_chased', 'QA asked once')`);
      const [f] = await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message, message_ar)
        values ('${t.id}', '${them.id}', now() - interval '1 minute', 'push', 'scheduled', 'QA late', 'QA متأخرة') returning id`);
      const [rem] = await until(`select summary from public.activity_log where task_id = '${t.id}' and action = 'late_reminder' limit 1`);
      expect(!!rem, 'swallowed: no late reminder');
      const [row] = await sql(`select status, skip_reason from public.followups where id = '${f.id}'`);
      expect(row.skip_reason !== 'receipt_asked_once', 'skipped as "asked once"');
      expect(!/WhatsApp: off/.test(rem.summary), `WhatsApp not tried: ${rem.summary}`);
      return `${row.status}${row.skip_reason ? ` (${row.skip_reason})` : ''}`;
    });

    await check('late', 'Three tasks late at once go out as one message, and every skip says why', async () => {
      const due = new Date(Date.now() - 86_400_000).toISOString();
      const ts = [];
      for (let i = 1; i <= 3; i++) ts.push(await task({ title: `QA late many ${i} ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'in_progress', due_at: due, created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }));
      for (const t of ts)
        await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message, message_ar)
          values ('${t.id}', '${them.id}', now() - interval '1 minute', 'push', 'scheduled', 'QA late', 'QA متأخرة')`);
      const list = ts.map((t) => `'${t.id}'`).join(',');
      await until(`select 1 from public.activity_log where task_id in (${list}) and action = 'late_reminder' group by true having count(*) >= 3`);
      const logs = await sql(`select summary from public.activity_log where task_id in (${list}) and action = 'late_reminder'`);
      expect(logs.length === 3, `${logs.length} logged`);
      expect(logs.every((l) => /one message with 3 tasks/.test(l.summary)), `not grouped: ${logs.map((l) => l.summary).join(' | ')}`);
      const [{ n }] = await sql(`select count(*)::int n from public.followups f join public.tasks t on t.id = f.task_id
        where f.status = 'skipped' and f.skip_reason is null and t.title like 'QA late%'`);
      expect(n === 0, `${n} skipped without a reason`);
      return 'one message, reasons kept';
    });
  } finally {
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list})`);
      await sql(`delete from public.tasks where id in (${list})`);
    }
  }
}
