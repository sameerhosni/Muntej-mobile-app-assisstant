// The owner, 30 Nov 2026 (screenshot of his task page): «كان موعدها الخميس 26 نوفمبر، وأجّلتها للاثنين 30 نوفمبر» and
// then again to Tuesday, with no reminder and nobody's OK ("you changed the deadline without any approval from the
// owner"). The task came from Google Chat, so it looked self-given and the autopilot moved it instead of chasing.
// Judged in the database: Saree3 never moves a date by himself, he reminds; an objective's new dates tell each person;
// an old move can be put back with one tap; your own task's date can be set by you.
export async function dateCases({ check, expect, fn, sql, jwt, jwtFor, ids, rpc }) {
  const { QA_BOSS } = ids;
  const [them] = await sql(`select id from public.profiles where account_id = '${ids.QA_ACCOUNT}' and id <> '${QA_BOSS}' and status = 'active' and manager_id = '${QA_BOSS}' limit 1`);
  const made = [];
  const task = async (cols) => {
    const keys = Object.keys(cols);
    const [row] = await sql(
      `insert into public.tasks (${keys.join(', ')}) values (${keys.map((k) => (cols[k] === null ? 'null' : `'${String(cols[k]).replace(/'/g, "''")}'`)).join(', ')}) returning id, due_at`,
    );
    made.push(row.id);
    return row;
  };
  let objective = null;
  try {
    await check('dates', 'A late task you gave yourself (from Google Chat) is reminded, never moved', async () => {
      const due = new Date(Date.now() - 3 * 86_400_000).toISOString();
      const t = await task({ title: `QA self late ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', priority: 'high', due_at: due, external_from: 'محمد' });
      const r = await fn('autopilot', { dry: true }, jwt);
      const mine = (r?.actions ?? []).filter((a) => a.key?.includes(t.id));
      expect(!mine.some((a) => a.kind === 'self_move'), `Saree3 would still move it: ${JSON.stringify(mine)}`);
      expect(mine.some((a) => a.kind === 'self_chase'), `no reminder planned for it: ${JSON.stringify(mine)}`);
      const [now] = await sql(`select due_at from public.tasks where id = '${t.id}'`);
      expect(Date.parse(now.due_at) === Date.parse(due), `the date changed to ${now.due_at}`);
      return 'reminded, date kept';
    });

    // The owner, 9 Dec 2026 (screenshot of «أكد الحضور لاجتماع 9 ديسمبر» pushes): "I received this message for the same
    // task many times today, more than 10 or 11 times". The autopilot read only the first 1000 "already sent" marks; past
    // 1000 it missed this task's and sent the same reminder every 10 minutes (178 times). R205.
    await check('late', 'A late task already reminded twice gets no third reminder, past 1000 marks', async () => {
      const [{ n }] = await sql(`select count(*)::int as n from public.autopilot_marks where created_at > now() - interval '60 days'`);
      // the case only means something past one page of 1000
      const filler = Math.max(0, 1001 - n);
      if (filler) await sql(`insert into public.autopilot_marks (key) select 'qa_filler:' || g || ':' || ${Date.now()} from generate_series(1, ${filler}) g`);
      try {
        const due = new Date(Date.now() - 3 * 86_400_000).toISOString();
        const t = await task({ title: `QA reminded twice ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', priority: 'high', due_at: due });
        // both reminders went yesterday (with more than 1000 marks, a read of one page alone can miss them)
        // (the key in PostgREST's ISO form, as the autopilot writes it: sql() returns timestamps in Postgres text form)
        await sql(`insert into public.autopilot_marks (key, task_id, profile_id, created_at)
          select 'chase:' || id || ':' || (to_jsonb(due_at) #>> '{}') || ':' || i, id, '${QA_BOSS}', now() - interval '1 day'
          from public.tasks, generate_series(1, 2) i where id = '${t.id}'`);
        const r = await fn('autopilot', { dry: true }, jwt);
        const mine = (r?.actions ?? []).filter((a) => a.key?.includes(t.id));
        expect(!mine.length, `Saree3 would remind again: ${JSON.stringify(mine)}`);
        // "maximum 1 or 2 times": the due-time reminder + one morning one is all; the task page says so (late_reminders)
        const t2 = await task({ title: `QA due-time + 1 ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', priority: 'high', due_at: due });
        await sql(`insert into public.autopilot_marks (key, task_id, profile_id, created_at)
          select k || id || ':' || (to_jsonb(due_at) #>> '{}') || s, id, '${QA_BOSS}', now() - interval '1 day'
          from public.tasks, (values ('late:', ''), ('chase:', ':1')) v(k, s) where id = '${t2.id}'`);
        const r2 = await fn('autopilot', { dry: true }, jwt);
        const more = (r2?.actions ?? []).filter((a) => a.key?.includes(t2.id));
        expect(!more.length, `a 3rd reminder after the due-time one and a morning one: ${JSON.stringify(more)}`);
        const said = await rpc('late_reminders', { p_task: t2.id }, jwt);
        expect(said?.sent === 2, `the task page would still promise one: ${JSON.stringify(said)}`);
        return `no 3rd reminder (${Math.max(n, 1001)} marks), due-time one counted`;
      } finally {
        if (filler) await sql(`delete from public.autopilot_marks where key like 'qa_filler:%'`);
      }
    });

    await check('dates', 'A date Saree3 moved before goes back to the first one with one tap', async () => {
      const first = new Date(Date.now() - 4 * 86_400_000).toISOString();
      const t = await task({ title: `QA moved ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() + 86_400_000).toISOString() });
      await sql(`insert into public.activity_log (actor_type, subject_id, task_id, action, summary, reason, undoable)
        values ('muntej', '${QA_BOSS}', '${t.id}', 'due_moved', 'QA moved it', 'Your own task passed its date; moved instead of chasing you (was ${first})', false)`);
      const seen = await rpc('original_due', { p_task: t.id }, jwt);
      expect(seen && Date.parse(seen) === Date.parse(first), `original_due said ${seen}`);
      await rpc('restore_original_due', { p_task: t.id }, jwt);
      const [now] = await sql(`select due_at from public.tasks where id = '${t.id}'`);
      expect(Date.parse(now.due_at) === Date.parse(first), `the date is ${now.due_at}`);
      expect((await rpc('original_due', { p_task: t.id }, jwt)) === null, 'the button would still show');
      const logged = await sql(`select id from public.activity_log where task_id = '${t.id}' and action = 'due_restored' and actor_type = 'user'`);
      expect(logged.length === 1, `logged ${logged.length} times`);
      return 'put back, logged';
    });

    await check('dates', 'Spreading an objective’s tasks tells the person doing each one its new date', async () => {
      const start = new Date(Date.now() - 86_400_000).toISOString();
      const end = new Date(Date.now() + 20 * 86_400_000).toISOString();
      objective = await rpc('upsert_objective', { p: { title: `QA objective ${Date.now()}`, start_at: start, due_at: end } }, jwt);
      const t = await task({ title: `QA objective task ${Date.now()}`, owner_id: them.id, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() + 40 * 86_400_000).toISOString(), objective_id: objective });
      await rpc('distribute_tasks', { p_objective: objective }, jwt);
      const told = await sql(`select profile_id from public.alerts where task_id = '${t.id}' and kind = 'changed_for_you' and profile_id = '${them.id}'`);
      expect(told.length >= 1, 'the person doing it was not told');
      return 'told';
    });

    // (every task has a giver: your own task is one you gave yourself)
    await check('dates', 'You can set your own task’s new date, as WhatsApp «📅 موعد جديد» does', async () => {
      const t = await task({ title: `QA own date ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() - 86_400_000).toISOString() });
      const want = new Date(Date.now() + 2 * 86_400_000).toISOString();
      await rpc('answer_task_detail', { p_task: t.id, p_what: 'due', p_due: want }, jwt);
      const [now] = await sql(`select due_at from public.tasks where id = '${t.id}'`);
      expect(Date.parse(now.due_at) === Date.parse(want), `the date is ${now.due_at}`);
      return 'set';
    });
    // the complaint itself: "I didn't receive any notification" — a late reminder goes out on every channel, logged
    const secret = (await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'"))[0]?.s;
    await check('dates', 'A late reminder goes out on push AND WhatsApp, and each channel is logged', async () => {
      await sql(`update public.profiles set phone = '${ids.QA_PHONE}' where id = '${QA_BOSS}'`);
      // the QA manager keeps push and WhatsApp off and quiet hours on: on for this check (as a real person has
      // them), back as they were after
      const [was] = await sql(`select channels, quiet_hours from public.notification_prefs where profile_id = '${QA_BOSS}'`);
      await sql(`update public.notification_prefs set channels = coalesce(channels, '{}'::jsonb) || '{"push": true, "whatsapp": true}'::jsonb,
        quiet_hours = coalesce(quiet_hours, '{}'::jsonb) || '{"enabled": false}'::jsonb where profile_id = '${QA_BOSS}'`);
      try {
      const t = await task({ title: `QA late reminder ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() - 2 * 86_400_000).toISOString() });
      await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message, message_ar)
        values ('${t.id}', '${QA_BOSS}', now() - interval '1 minute', 'push', 'scheduled', 'QA late', 'QA متأخرة')`);
      // (a new task's words may still be in translation: the run holds it a minute, as for real)
      let row = null;
      for (let i = 0; i < 30 && !row; i++) {
        await fn('send-followups', {}, null, { 'x-cron-secret': secret });
        [row] = await sql(`select summary from public.activity_log where task_id = '${t.id}' and action = 'late_reminder' limit 1`);
        if (!row) await new Promise((ok) => setTimeout(ok, 4000));
      }
      expect(!!row, 'no late reminder was logged');
      expect(/WhatsApp: (sent|error|outside_window|not_connected|not_configured|console)/.test(row.summary), `WhatsApp not tried: ${row.summary}`);
      expect(!/WhatsApp: off/.test(row.summary), 'WhatsApp was skipped');
      return row.summary;
      } finally {
        if (was)
          await sql(`update public.notification_prefs set channels = ${was.channels ? `'${JSON.stringify(was.channels)}'::jsonb` : 'null'},
            quiet_hours = ${was.quiet_hours ? `'${JSON.stringify(was.quiet_hours)}'::jsonb` : 'null'} where profile_id = '${QA_BOSS}'`);
      }
    });

    await check('dates', 'WhatsApp «📅 موعد جديد» asks the date, and a quick pick sets it as you', async () => {
      const t = await task({ title: `QA wa new date ${Date.now()}`, owner_id: QA_BOSS, assigner_id: QA_BOSS, status: 'in_progress', due_at: new Date(Date.now() - 86_400_000).toISOString() });
      const tap = async (id) => (await fn('whatsapp', { simulate: { from: ids.QA_PHONE, tap: id } }, null, { 'x-cron-secret': secret })).sent ?? [];
      const said = (msgs) => msgs.map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
      const asked = await tap(`nd:${t.id}`);
      expect(/متى الموعد|When is it due/.test(said(asked)), `asked: ${said(asked)}`);
      const when = Math.floor((Date.now() + 3 * 86_400_000) / 1000);
      const done = await tap(`dd:${t.id}:${when}`);
      expect(/موعدها|it's due/.test(said(done)), `answered: ${said(done)}`);
      const [now] = await sql(`select due_at from public.tasks where id = '${t.id}'`);
      expect(Math.abs(Date.parse(now.due_at) - when * 1000) < 2000, `the date is ${now.due_at}`);
      const [log] = await sql(`select actor_id from public.activity_log where task_id = '${t.id}' and action = 'detail_answered' limit 1`);
      expect(log?.actor_id === QA_BOSS, `logged as ${log?.actor_id}`);
      return 'asked, set as you';
    });
    // Owner, 30 Nov 2026: "no need for human interaction" — a task given to someone Muntej can't reach (no push on any
    // seat of their login, no WhatsApp) tells its giver on the task, and in the morning report; nobody else sees it
    const [ghost] = await sql(`insert into public.profiles (account_id, full_name, role, status, manager_id)
      values ('${ids.QA_ACCOUNT}', 'QA Unreachable', 'employee', 'pending', '${QA_BOSS}') returning id`);
    try {
      const t = await task({ title: `QA not reached ${Date.now()}`, owner_id: ghost.id, assigner_id: QA_BOSS, status: 'assigned', due_at: new Date(Date.now() + 3 * 86_400_000).toISOString() });
      await sql(`update public.tasks set created_at = now() - interval '2 days', seen_at = null where id = '${t.id}'`);
      await check('dates', 'The giver sees a task reached nobody; the doer and others get nothing', async () => {
        const r = await rpc('task_reach', { p_task: t.id }, jwt);
        expect(r && r.push === false && r.whatsapp === false && r.seen === false, `the giver got ${JSON.stringify(r)}`);
        const other = await jwtFor('a0000000-0000-4000-b000-000000000014', ids.QA_ACCOUNT);
        const theirs = await rpc('task_reach', { p_task: t.id }, other);
        expect(theirs === null, `an unrelated teammate got ${JSON.stringify(theirs)}`);
        return 'giver only';
      });
      await check('dates', 'The morning report tells the giver how many tasks reached nobody', async () => {
        const r = await fn('daily-summary', { test: true, kind: 'daily', dry: true }, jwt);
        const text = String(r?.preview ?? '');
        expect(/ما وصلت لأصحابها|haven’t reached their person/.test(text), `the report: ${text.slice(0, 400)}`);
        return 'in the report';
      });
    } finally {
      await sql(`delete from public.tasks where owner_id = '${ghost.id}'`);
      await sql(`delete from public.profiles where id = '${ghost.id}'`);
    }
  } finally {
    if (made.length) await sql(`delete from public.tasks where id in (${made.map((x) => `'${x}'`).join(',')})`);
    if (objective) await sql(`delete from public.objectives where id = '${objective}'`);
  }
}
