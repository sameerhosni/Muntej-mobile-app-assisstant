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
  const people = [];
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
  // the same result at any hour, on Friday and in prayer times (R177)
  const [prefs] = await sql(`select quiet_hours from public.notification_prefs where profile_id = '${them.id}'`);
  await sql(`update public.notification_prefs set quiet_hours = '{"enabled": false}'::jsonb where profile_id = '${them.id}'`);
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
      // the words say when it was due, not «it's due now»
      const [f] = await sql(`select message_ar from public.followups where task_id = '${t.id}' order by created_at desc limit 1`);
      expect(/فات موعدها/.test(f?.message_ar ?? ''), `the reminder says: ${f?.message_ar}`);
      // this person has push and WhatsApp off: the giver gets ONE honest line, not «I reminded him» and «he didn't get it»
      const lines = await sql(`select body_ar from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}'`);
      expect(lines.length === 1, `the giver got ${lines.length} lines: ${lines.map((l) => l.body_ar).join(' | ')}`);
      expect(/قافل الإشعارات/.test(lines[0].body_ar), `not the real reason: ${lines[0].body_ar}`);
      return rem.summary;
    });

    await check('late', 'An invited person who never opened the app: the giver hears the late task reached nobody', async () => {
      // its own invited person (the seed has none): no app, no phone, no settings row
      const [inv] = await sql(`insert into public.profiles (account_id, full_name, role, status, manager_id) values ('${QA_ACCOUNT}', 'QA Invited Late', 'employee', 'pending', '${QA_BOSS}') returning id`);
      people.push(inv.id);
      const t = await task({ title: `QA late invited ${Date.now()}`, owner_id: inv.id, assigner_id: QA_BOSS, status: 'assigned', due_at: new Date(Date.now() - 60_000).toISOString() });
      const lines = await until(`select body_ar from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and body_ar like '%ما عنده التطبيق%'`);
      expect(lines.length === 1, 'the giver was not told it reached nobody');
      return lines[0].body_ar;
    });

    await check('late', 'A plan step held past the due time goes out saying when it was due, not «it’s due now»', async () => {
      const due = new Date(Date.now() - 2 * 86_400_000).toISOString();
      const t = await task({ title: `QA late held ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'in_progress', due_at: due, created_at: new Date(Date.now() - 4 * 86_400_000).toISOString() });
      // made with the plan before the due time, held (e.g. quiet hours) until now
      const [f] = await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message, message_ar, created_at)
        values ('${t.id}', '${them.id}', now() - interval '1 minute', 'push', 'scheduled', 'It is due now', 'الحين موعدها', '${new Date(Date.parse(due) - 3_600_000).toISOString()}') returning id`);
      await until(`select 1 from public.activity_log where task_id = '${t.id}' and action = 'late_reminder'`);
      const [row] = await sql(`select message_ar from public.followups where id = '${f.id}'`);
      expect(/فات موعدها/.test(row?.message_ar ?? ''), `it said: ${row?.message_ar}`);
      return row.message_ar;
    });

    await check('late', 'Tapping a late reminder on WhatsApp opens that task, even when the login last opened another company', async () => {
      const t = await task({ title: `QA late tap ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() - 86_400_000).toISOString() });
      const [{ user_id: bossUser, phone: hadPhone, wa: hadWa }] = await sql(`select user_id, phone, wa_last_inbound_at wa from public.profiles where id = '${QA_BOSS}'`);
      const bossPhone = '966500000010';
      // (a simulated message doesn't open the 24 h window; a real one opens it on every seat of the number)
      await sql(`update public.profiles set phone = '${bossPhone}', wa_last_inbound_at = now() where id = '${QA_BOSS}'`);
      const [session] = await sql(`select account_id, updated_at from public.account_sessions where user_id = '${bossUser}'`);
      const [twin] = await sql(`insert into public.profiles (account_id, full_name, role, status, user_id, phone) values ('c0000000-0000-4000-b000-000000000001', 'QA boss other seat late', 'manager', 'active', '${bossUser}', '${bossPhone}') returning id`);
      await sql(`insert into public.account_sessions (user_id, account_id, updated_at) values ('${bossUser}', 'c0000000-0000-4000-b000-000000000001', now()) on conflict (user_id) do update set account_id = excluded.account_id, updated_at = now()`);
      try {
        const out = await fn('whatsapp', { simulate: { from: bossPhone, tap: `lt:${t.id}` } }, null, { 'x-cron-secret': secret });
        const said = (out.sent ?? []).map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
        expect(!/خلصت أو انقفلت|done or closed|ما لقيت|couldn't find/.test(said), `answered: ${said.slice(0, 160)}`);
        expect(said.includes('QA late tap') && /فات موعدها|It was due/.test(said), `no card for the task: ${said.slice(0, 160)}`);
        return 'its card';
      } finally {
        if (session) await sql(`update public.account_sessions set account_id = '${session.account_id}', updated_at = '${session.updated_at}' where user_id = '${bossUser}'`);
        else await sql(`delete from public.account_sessions where user_id = '${bossUser}'`);
        await sql(`delete from public.profiles where id = '${twin.id}'`);
        await sql(`update public.profiles set phone = ${hadPhone ? `'${hadPhone}'` : 'null'}, wa_last_inbound_at = ${hadWa ? `'${hadWa}'` : 'null'} where id = '${QA_BOSS}'`);
      }
    });

    await check('late', '«استلمت» an hour before the due time, or a message just before it, never swallows the late reminder', async () => {
      const due = new Date(Date.now() - 60_000).toISOString();
      const t = await task({ title: `QA late answered ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'in_progress', due_at: due, created_at: new Date(Date.now() - 5 * 3_600_000).toISOString() });
      await sql(`insert into public.activity_log (actor_type, actor_id, subject_id, task_id, action, summary, created_at) values ('user', '${them.id}', '${them.id}', '${t.id}', 'update_received', 'QA got it', now() - interval '1 hour');
        insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message, message_ar, sent_at) values ('${t.id}', '${them.id}', now() - interval '11 minutes', 'push', 'sent', 'QA before', 'QA قبل', now() - interval '11 minutes')`);
      const [rem] = await until(`select summary from public.activity_log where task_id = '${t.id}' and action = 'late_reminder' limit 1`);
      expect(!!rem, 'no late reminder');
      return 'reminded';
    });

    await check('late', 'The doer’s quiet hours: the giver hears when I will remind, not «now»; a task closed meanwhile tells nothing', async () => {
      const [was] = await sql(`select quiet_hours from public.notification_prefs where profile_id = '${them.id}'`);
      await sql(`update public.notification_prefs set quiet_hours = '{"enabled": true, "after": "00:01", "prayer_times": false, "friday": false}'::jsonb where profile_id = '${them.id}'`);
      try {
        const t = await task({ title: `QA late quiet ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() - 60_000).toISOString() });
        const [line] = await until(`select body_ar from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and kind = 'task_late' and body_ar like '%وقت هدوئه%'`);
        expect(!!line && /أذكّره .*7:00/.test(line.body_ar) && !/الحين/.test(line.body_ar), `the giver reads: ${line?.body_ar}`);
        const c = await task({ title: `QA late closed ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() - 60_000).toISOString() });
        await sql(`insert into public.alerts (profile_id, kind, subject_id, task_id, title, body, dedupe_key, deliver_after) values ('${QA_BOSS}', 'task_late', '${them.id}', '${c.id}', 'QA', 'QA', 'late:${c.id}:qa', now() + interval '3 minutes');
          update public.tasks set status = 'done' where id = '${c.id}'`);
        await run();
        const [gone] = await sql(`select delivered_at, read_at from public.alerts where dedupe_key = 'late:${c.id}:qa'`);
        expect(!!gone.read_at && !!gone.delivered_at, 'a closed task still tells its giver');
        return line.body_ar;
      } finally {
        await sql(`update public.notification_prefs set quiet_hours = ${was?.quiet_hours ? `'${JSON.stringify(was.quiet_hours)}'::jsonb` : 'null'} where profile_id = '${them.id}'`);
      }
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
      return `${row.status}${row.skip_reason ? ` (${row.skip_reason})` : ''}`;
    });

    await check('late', 'Three tasks late at once go out as one message, and every skip says why', async () => {
      const due = new Date(Date.now() - 86_400_000).toISOString();
      const ts = [];
      for (let i = 1; i <= 3; i++) ts.push(await task({ title: `QA late many ${i} ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'in_progress', due_at: due, created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }));
      // in one go, and only once no task waits for its translation: the live minute job must not catch them one by one
      for (let i = 0; i < 40; i++) {
        const [{ waits }] = await sql(`select count(*) filter (where public.task_translation_pending(t.id, coalesce(p.locale, 'en')))::int waits from public.tasks t join public.profiles p on p.id = t.owner_id where t.id in (${ts.map((x) => `'${x.id}'`).join(',')})`);
        if (!waits) break;
        await new Promise((ok) => setTimeout(ok, 4000));
      }
      await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message, message_ar) values ${ts.map((t) => `('${t.id}', '${them.id}', now() - interval '1 minute', 'push', 'scheduled', 'QA late', 'QA متأخرة')`).join(', ')}`);
      const list = ts.map((t) => `'${t.id}'`).join(',');
      await until(`select 1 from public.activity_log where task_id in (${list}) and action = 'late_reminder' having count(*) >= 3`);
      const logs = await sql(`select summary from public.activity_log where task_id in (${list}) and action = 'late_reminder'`);
      expect(logs.length === 3, `${logs.length} logged`);
      const said = logs.map((l) => Number(/one message with (\d+) tasks/.exec(l.summary)?.[1] ?? 1));
      expect(said.every((n) => n >= 3 && n === said[0]), `not grouped: ${logs.map((l) => l.summary).join(' | ')}`);
      const [{ n }] = await sql(`select count(*)::int n from public.followups f join public.tasks t on t.id = f.task_id
        where f.status = 'skipped' and f.skip_reason is null and t.title like 'QA late%'`);
      expect(n === 0, `${n} skipped without a reason`);
      return 'one message, reasons kept';
    });
  } finally {
    await sql(`update public.notification_prefs set quiet_hours = ${prefs?.quiet_hours ? `'${JSON.stringify(prefs.quiet_hours)}'::jsonb` : 'null'} where profile_id = '${them.id}'`);
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list})`);
      await sql(`delete from public.tasks where id in (${list})`);
    }
    if (people.length) await sql(`delete from public.profiles where id in (${people.map((x) => `'${x}'`).join(',')})`);
  }
}
