// Owner, 2 Dec 2026 (backlog 3.00c «اللي خلص، يختفي», all 8 items approved; "build it" 8 Dec): what is finished leaves.
// A decided request's alert is read wherever it was decided (2), reviewed work too (8), a closed task's questions and
// comments too; your own reply in the same conversation closes your found request and the asker gets one in-app line
// with «↩️ رجّعها» (4, 6); someone else's «تم» keeps the 3.00n note (R191); the whole conversation is read before adding
// (5); a grouped push carries its alert ids and an alert read before it went out is never pushed (3).
// Judged in the database. Every message is dated from now (R190); every check cleans up after itself (R146).
// The QA manager (Ahmed) is a tester, so finished_leaves is on for him; for anyone else the check asks feature_on_for.
import { readFileSync } from 'node:fs';

export async function finishedLeavesCases({ check, expect, fn, sql, rpc, jwt, jwtFor, ids }) {
  const { QA_ACCOUNT, QA_BOSS } = ids;
  const FAISAL = 'a0000000-0000-4000-b000-000000000011';
  const at = (minAgo) => new Date(Date.now() - minAgo * 60_000).toISOString().slice(0, 19) + 'Z';
  const q = (s) => String(s).replace(/'/g, "''");
  const [{ boss_name: BOSS_NAME, faisal_name: FAISAL_NAME, on_boss: ON_BOSS, on_faisal: ON_FAISAL }] = await sql(
    `select (select full_name from public.profiles where id = '${QA_BOSS}') boss_name, (select full_name from public.profiles where id = '${FAISAL}') faisal_name,
            public.feature_on_for('finished_leaves', '${QA_BOSS}') on_boss, public.feature_on_for('finished_leaves', '${FAISAL}') on_faisal`,
  );
  const made = [];
  /** an open task Faisal does for Ahmed */
  const task = async (title, status = 'in_progress') => {
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at, created_at)
      values ('${q(title)}', '${FAISAL}', '${QA_BOSS}', '${status}', now() + interval '2 days', now() - interval '1 hour') returning id, title`);
    made.push(t.id);
    return t;
  };
  /** a pending decision for this manager (a plain ask: no trigger moves dates or owners on its answer) */
  const decision = async (taskId, manager = QA_BOSS) =>
    (await sql(`insert into public.decisions (task_id, manager_id, requested_by, type, status, title, title_ar)
      values ('${taskId}', '${manager}', '${manager === FAISAL ? QA_BOSS : FAISAL}', 'ambiguous_reply', 'pending', 'QA leaves', 'QA يختفي') returning id`))[0].id;
  // null = unread, a time = read, 'missing' = no such alert (never `?? 'missing'`: that turned every unread null into
  // 'missing' — 8 Dec 2026 gate dry-run)
  const isRead = (v) => typeof v === 'string' && v !== 'missing';
  const readAt = async (key) => {
    const rows = await sql(`select read_at from public.alerts where dedupe_key = '${q(key)}'`);
    return rows.length ? rows[0].read_at : 'missing';
  };

  // a temporary Google connection of the QA manager's (a chat read as from his own account)
  const [conn] = await sql(`insert into public.connections (profile_id, provider, account_label, import_on) values ('${QA_BOSS}', 'google', 'qa-manager@qa.muntej.test', false) returning id`);
  const via = (text, sender, conversation) =>
    fn('intake', { action: 'ingest', text: `${text}\n\n[qa ${Date.now()}]`, sender, subject: 'Direct message', source: 'google_chat', connection_id: conn.id, conversation }, jwt);
  // the reply-closing rule is about requests still WAITING on his list: Muntej's «add by itself» (autopilot) is off for
  // these checks, else an ask with a date («اليوم», «بكرة») is added at once and becomes a task with its 3.00n note
  // (8 Dec 2026 gate dry-run: «وقّع نموذج الإجازة/accepted»). His own setting is put back as it was in finally.
  const [prefs] = await sql(`select rules from public.autopilot_prefs where profile_id = '${QA_BOSS}'`);
  await sql(`insert into public.autopilot_prefs (profile_id, rules) values ('${QA_BOSS}', '{"incoming_auto": false}')
    on conflict (profile_id) do update set rules = public.autopilot_prefs.rules || '{"incoming_auto": false}'`);

  try {
    await check('leaves', 'Leaves: a decision answered anywhere marks its alert read; a grouped late-task alert waits for all its cards', async () => {
      expect(ON_BOSS === true, 'finished_leaves is not on for the QA manager (a tester)');
      const t = await task(`QA قرار يختفي ${Date.now() % 100000}`);
      const d1 = await decision(t.id);
      const d2 = await decision(t.id);
      expect((await readAt(`decision:${d1}`)) === null, 'the new decision has no unread alert');
      // a grouped escalation alert naming both cards
      const escKey = `escd:${QA_BOSS}:${[d1, d2].sort().join(',')}`;
      await sql(`insert into public.alerts (profile_id, kind, task_id, title, body, dedupe_key, delivered_at) values ('${QA_BOSS}', 'escalation', '${t.id}', 'QA', 'QA', '${escKey}', now())`);
      // answered as the server would (WhatsApp, the chat): no app involved
      await sql(`update public.decisions set status = 'declined', resolved_by = '${QA_BOSS}', resolved_at = now() where id = '${d1}'`);
      expect(isRead(await readAt(`decision:${d1}`)), 'the answered decision’s alert is still unread');
      expect((await readAt(`decision:${d2}`)) === null, 'the other decision’s alert was read too');
      expect((await readAt(escKey)) === null, 'the grouped alert left while one of its cards still waits');
      await sql(`update public.decisions set status = 'declined', resolved_by = '${QA_BOSS}', resolved_at = now() where id = '${d2}'`);
      expect(isRead(await readAt(escKey)), 'the grouped alert stayed after every card was answered');
      // nothing new was sent by it (R34 / R192): only read_at changed
      const [{ extra }] = await sql(`select count(*)::int extra from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and kind not in ('decision_waiting', 'escalation')`);
      expect(extra === 0, `${extra} new alert(s) to the manager`);
      // testers first (R69): someone without the feature keeps today's behaviour
      const d3 = await decision(t.id, FAISAL);
      await sql(`update public.decisions set status = 'declined', resolved_by = '${FAISAL}', resolved_at = now() where id = '${d3}'`);
      const r3 = await readAt(`decision:${d3}`);
      expect(ON_FAISAL ? isRead(r3) : r3 === null, `Faisal (feature ${ON_FAISAL ? 'on' : 'off'}): his alert is ${r3 === null ? 'unread' : 'read'}`);
      return 'read on answer; grouped one after both';
    });

    await check('leaves', 'Leaves: approved work’s «خلّص» alert is read and «يحتاجك» drops it', async () => {
      const t = await task(`QA مراجعة تختفي ${Date.now() % 100000}`);
      await sql(`update public.tasks set status = 'submitted' where id = '${t.id}'`);
      const [rv] = await sql(`insert into public.reviews (task_id, round, submitted_by, reviewer_id) values ('${t.id}', 1, '${FAISAL}', '${QA_BOSS}') returning id`);
      expect((await readAt(`review:${rv.id}`)) === null, 'no unread «خلّص» alert for the reviewer');
      const [{ w }] = await sql(`select count(*)::int w from public.needs_you_items('${QA_BOSS}') where task_id = '${t.id}'`);
      expect(w >= 1, 'the work never waited in «يحتاجك»');
      // the review screen's own writes, as the reviewer would make them
      await sql(`update public.reviews set decision = 'approved', rating = 5, reviewer_id = '${QA_BOSS}', decided_at = now() where id = '${rv.id}';
                 update public.tasks set status = 'done', closed_at = now(), progress = 100 where id = '${t.id}'`);
      expect(isRead(await readAt(`review:${rv.id}`)), 'the «خلّص» alert is still unread after the approval');
      const [{ left }] = await sql(`select count(*)::int left from public.needs_you_items('${QA_BOSS}') where task_id = '${t.id}'`);
      expect(left === 0, 'still in «يحتاجك» after the approval');
      return 'read, and off «يحتاجك»';
    });

    await check('leaves', 'Leaves: a task closed elsewhere reads its questions and comments; sent back reads its review line', async () => {
      const t = await task(`QA أسئلة تختفي ${Date.now() % 100000}`);
      const keys = ['detail_asked', 'task_comment', 'cancel_asked'].map((k) => `qa-leaves:${k}:${t.id}`);
      await sql(
        `insert into public.alerts (profile_id, kind, task_id, subject_id, title, body, dedupe_key, delivered_at) values ` +
          ['detail_asked', 'task_comment', 'cancel_asked'].map((k, i) => `('${QA_BOSS}', '${k}', '${t.id}', '${FAISAL}', 'QA', 'QA', '${keys[i]}', now())`).join(', '),
      );
      // a done-on-time cheer is news, not an ask: it stays
      await sql(`insert into public.alerts (profile_id, kind, task_id, title, body, dedupe_key, delivered_at) values ('${QA_BOSS}', 'task_done_on_time', '${t.id}', 'QA', 'QA', 'qa-leaves:cheer:${t.id}', now())`);
      await sql(`update public.tasks set status = 'cancelled' where id = '${t.id}'`);
      for (const k of keys) expect(isRead(await readAt(k)), `${k.split(':')[1]} is still unread on a cancelled task`);
      expect((await readAt(`qa-leaves:cheer:${t.id}`)) === null, 'the cheer was read by itself');
      // sent back: the task leaves «submitted», its review line is read
      const u = await task(`QA ترجع ${Date.now() % 100000}`, 'submitted');
      await sql(`insert into public.alerts (profile_id, kind, task_id, title, body, dedupe_key, delivered_at) values ('${QA_BOSS}', 'new_submission', '${u.id}', 'QA', 'QA', 'qa-leaves:sub:${u.id}', now())`);
      await sql(`update public.tasks set status = 'returned' where id = '${u.id}'`);
      expect(isRead(await readAt(`qa-leaves:sub:${u.id}`)), 'the review line is still unread after sending it back');
      return 'questions, comments, cancel ask and review line read; the cheer stays';
    });

    await check('leaves', 'Leaves: your own reply in the chat closes your found request; the asker gets one in-app line with «↩️ رجّعها»', async () => {
      const head = `Google Chat · Direct message between: ${BOSS_NAME}, ${FAISAL_NAME} (qa ${Date.now()})`;
      const space = `gchat:spaces/qa-leaves-${Date.now()}`;
      const first = await via([head, `[${at(40)}] ${FAISAL_NAME}: أحمد، تقدر ترسل لي جدول الورديات حق الأسبوع الجاي؟`].join('\n'), FAISAL_NAME, space);
      const i = (first.suggestions ?? []).findIndex((x) => x.owner_id === QA_BOSS && x.state === 'new');
      expect(i >= 0, `the ask wasn't waiting on his list: ${(first.suggestions ?? []).map((x) => `${x.title}/${x.state}/${x.owner_id === QA_BOSS ? 'his' : 'other'}`).join(' · ') || 'nothing'}`);
      // he answers it himself in the same space
      await via([head, `[${at(8)}] ${BOSS_NAME}: أرسلت لك جدول الورديات على الإيميل قبل شوي 👍`].join('\n'), BOSS_NAME, space);
      const [item] = await sql(`select suggestions from public.incoming_items where id = '${first.id}'`);
      const s = item.suggestions[i];
      expect(s.state === 'ignored' && s.closed_by_reply === true && /أرسلت/.test(s.reply_quote ?? ''), `the request: ${JSON.stringify({ state: s.state, closed: s.closed_by_reply, quote: s.reply_quote })}`);
      const [log] = await sql(`select reason from public.activity_log where action = 'closed_by_reply' and subject_id = '${QA_BOSS}' and undo_payload->>'incoming_item' = '${first.id}'`);
      expect(log && /أرسلت/.test(log.reason ?? ''), 'not logged with his words');
      // no notification to him (his own reply — R34); one in-app line to Faisal, never pushed
      const toBoss = await sql(`select id from public.alerts where profile_id = '${QA_BOSS}' and dedupe_key like 'reply_closed:${first.id}:%'`);
      expect(toBoss.length === 0, 'he was told about his own reply');
      const lines = await sql(`select id, title_ar, delivered_at, sent_push from public.alerts where kind = 'reply_closed' and dedupe_key = 'reply_closed:${first.id}:${i}:${FAISAL}'`);
      expect(lines.length === 1 && lines[0].delivered_at && !lines[0].sent_push && /رد عليك في المحادثة/.test(lines[0].title_ar), `Faisal's line: ${JSON.stringify(lines)}`);
      // «↩️ رجّعها» from Faisal: back on Ahmed's list, Ahmed sees why; an old tap says what really happened (R133)
      const fj = await jwtFor(FAISAL, QA_ACCOUNT);
      const r = await rpc('bring_back_reply_closed', { p_alert: lines[0].id }, fj);
      expect(r === 'restored', `bring back said ${JSON.stringify(r)}`);
      const [back] = await sql(`select suggestions->${i}->>'state' st, suggestions->${i}->>'closed_by_reply' cl, status from public.incoming_items where id = '${first.id}'`);
      expect(back.st === 'new' && !back.cl && back.status === 'new', `after «رجّعها»: ${JSON.stringify(back)}`);
      const [{ told }] = await sql(`select count(*)::int told from public.alerts where profile_id = '${QA_BOSS}' and dedupe_key like 'reply_back:${first.id}:${i}:%' and delivered_at is not null`);
      expect(told === 1, 'Ahmed was not told it came back');
      const again = await rpc('bring_back_reply_closed', { p_alert: lines[0].id }, fj);
      expect(again === 'moved_on', `a second tap said ${JSON.stringify(again)}`);
      // someone else can't use Faisal's line
      const other = await rpc('bring_back_reply_closed', { p_alert: lines[0].id }, jwt);
      expect(other === 'not_yours', `Ahmed used Faisal's line: ${JSON.stringify(other)}`);
      return lines[0].title_ar;
    });

    await check('leaves', 'Leaves: someone else’s «تم» keeps the note and closes nothing', async () => {
      const head = `Google Chat · Direct message between: ${BOSS_NAME}, ${FAISAL_NAME} (qa ${Date.now()})`;
      const space = `gchat:spaces/qa-leaves-other-${Date.now()}`;
      const first = await via([head, `[${at(50)}] ${FAISAL_NAME}: أحمد، ممكن توقّع لي نموذج الإجازة اليوم؟`].join('\n'), FAISAL_NAME, space);
      const i = (first.suggestions ?? []).findIndex((x) => x.owner_id === QA_BOSS && x.state === 'new');
      expect(i >= 0, `the ask wasn't waiting on his list: ${(first.suggestions ?? []).map((x) => `${x.title}/${x.state}`).join(' · ') || 'nothing'}`);
      await via([head, `[${at(6)}] ${FAISAL_NAME}: تم، مدير القسم وقّعه بداله`].join('\n'), FAISAL_NAME, space);
      const [item] = await sql(`select suggestions from public.incoming_items where id = '${first.id}'`);
      const s = item.suggestions[i];
      expect(s.state === 'new' && !s.closed_by_reply, `closed on someone else's words: ${s.state}`);
      const [{ n }] = await sql(`select count(*)::int n from public.alerts where dedupe_key like 'reply_closed:${first.id}:%'`);
      expect(n === 0, 'a «رد عليك» line went out for someone else’s words');
      return s.looks_done?.quote ? `kept with «${s.looks_done.quote}»` : 'kept';
    });

    await check('leaves', 'Leaves: an ask the asker takes back herself in the same chat is not added for you', async () => {
      const head = `Google Chat · Direct message between: ${BOSS_NAME}, ${FAISAL_NAME} (qa ${Date.now()})`;
      const item = await via(
        [
          head,
          `[${at(30)}] ${FAISAL_NAME}: أحمد، عدّل لي عنوان الشريحة الأولى في عرض المستثمرين`,
          `[${at(25)}] ${FAISAL_NAME}: انسَ الموضوع، أنا بعدّله بنفسي الحين`,
        ].join('\n'),
        FAISAL_NAME,
        `gchat:spaces/qa-leaves-self-${Date.now()}`,
      );
      const his = (item.suggestions ?? []).filter((x) => x.owner_id === QA_BOSS && ['new', 'accepted'].includes(x.state));
      expect(his.length === 0, `still added for him: ${his.map((x) => x.title).join(' · ')}`);
      // a nearby ask that is still open IS listed (R197: the rule never drops open work)
      const open = await via(
        [`Google Chat · Direct message between: ${BOSS_NAME}, ${FAISAL_NAME} (qa ${Date.now()})`, `[${at(20)}] ${FAISAL_NAME}: أحمد، ممكن تعدّل عنوان الشريحة الأولى في عرض المستثمرين؟ أحتاجه بكرة`].join('\n'),
        FAISAL_NAME,
        `gchat:spaces/qa-leaves-open-${Date.now()}`,
      );
      expect((open.suggestions ?? []).some((x) => x.owner_id === QA_BOSS && ['new', 'accepted'].includes(x.state)), `the open ask was dropped too: ${(open.suggestions ?? []).map((x) => `${x.title}/${x.state}/${x.owner_id === QA_BOSS ? 'his' : 'other'}/${x.filtered_reason ?? ''}`).join(' · ') || 'nothing'}`);
      return 'taken back: not added; still open: added';
    });

    await check('leaves', 'Leaves: a grouped push carries its alert ids, and an alert read before it went out is never pushed', async () => {
      const notify = readFileSync(new URL('../../supabase/functions/_shared/notify.ts', import.meta.url), 'utf8');
      expect(/alertIds: list\.slice\(0, 20\)\.map\(\(a\) => a\.id\)/.test(notify), 'the grouped push has no alert ids');
      expect(/whatsapp_status: 'read'[\s\S]{0,200}\.not\('read_at', 'is', null\)/.test(notify), 'read alerts are still pushed');
      // and in the database: a read, undelivered alert is dropped by the next delivery run's rule
      const app = readFileSync(new URL('../../src/features/notifications/clearFinished.ts', import.meta.url), 'utf8');
      expect(/getPresentedNotificationsAsync/.test(app) && /dismissNotificationAsync/.test(app), 'the app never clears settled notifications');
      return 'ids ride along; read ones stay off the phone';
    });
  } finally {
    await sql(
      prefs
        ? `update public.autopilot_prefs set rules = '${q(JSON.stringify(prefs.rules))}'::jsonb where profile_id = '${QA_BOSS}'`
        : `delete from public.autopilot_prefs where profile_id = '${QA_BOSS}'`,
    );
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list}) or dedupe_key like 'qa-leaves:%';
        delete from public.reviews where task_id in (${list});
        delete from public.activity_log where task_id in (${list});
        delete from public.decisions where task_id in (${list});
        delete from public.followups where task_id in (${list});
        delete from public.tasks where id in (${list})`);
    }
    await sql(`delete from public.alerts where dedupe_key like any (array(select 'reply_closed:' || id || ':%' from public.incoming_items where connection_id = '${conn.id}'))
                   or dedupe_key like any (array(select 'reply_back:' || id || ':%' from public.incoming_items where connection_id = '${conn.id}'));
               delete from public.activity_log where undo_payload->>'incoming_item' in (select id::text from public.incoming_items where connection_id = '${conn.id}');
               delete from public.activity_log where action = 'reply_close_undone' and created_at > now() - interval '1 hour' and subject_id = '${QA_BOSS}';`);
    // tasks Muntej added from these chats by itself (autopilot): gone with them
    const added = `(select (s->>'task_id')::uuid from public.incoming_items i, jsonb_array_elements(i.suggestions) s where i.connection_id = '${conn.id}' and s->>'task_id' is not null)`;
    await sql(`delete from public.alerts where task_id in ${added};
      delete from public.done_evidence where task_id in ${added};
      delete from public.activity_log where task_id in ${added};
      delete from public.followups where task_id in ${added};
      delete from public.tasks where id in ${added};`);
    await sql(`delete from public.incoming_items where connection_id = '${conn.id}'`);
    await sql(`delete from public.connections where id = '${conn.id}'`);
  }
}
