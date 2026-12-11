// Escalation matrix + snooze (backlog 3.00b; owner 1–2 Dec 2026, docs/escalation-matrix.md, pictures
// docs/late-journey-*.png): a late task climbs from the doer's reminders to a card for the giver (2 working days, no
// reply), the doer's own manager (3), the next level up and the escalation contact (7); Fri/Sat don't count, after hours
// waits for 8:00; a task you gave yourself gets reminders only; «🔕 ذكّرني بعدين» is 2 hours or the next morning, twice a
// day at most, and never stops it; several steps for one person go out as one message; done afterwards → one line to
// everyone told. Judged in the database.
//
// Every moment is made from now (R190): the run is told the moment to judge at (`escalate.at`): now when it is working
// hours in Riyadh, else the next working day 10:00, so the result is the same at any hour (R177). A due date «k working
// mornings before» is the k-th working day before that moment at 16:00.
const R = 3 * 3_600_000;
const D = 86_400_000;
const workDay = (t) => ![5, 6].includes(new Date(t + R).getUTCDay());
/** the same Riyadh day as t, at h:m */
const riyadhAt = (t, h, m = 0) => {
  const l = new Date(t + R);
  l.setUTCHours(h, m, 0, 0);
  return l.getTime() - R;
};
const inHours = (t) => {
  const h = new Date(t + R).getUTCHours();
  return workDay(t) && h >= 8 && h < 17;
};
/** now in working hours, else the next working day 10:00 */
const judgeAt = () => {
  const now = Date.now();
  if (inHours(now)) return now;
  let m = riyadhAt(now, 10);
  if (m <= now) m += D;
  while (!workDay(m)) m += D;
  return m;
};
/** k working mornings (08:00 Sun–Thu) between the due time and `at` */
const dueBefore = (at, k) => {
  let m = riyadhAt(at, 16);
  for (let n = 0; n < k; ) {
    m -= D;
    if (workDay(m)) n++;
  }
  return new Date(m).toISOString();
};
/** 17:00 Riyadh, 2 working days after now (as riyadh_working_days_ahead) */
const twoWorkingDays = () => {
  let m = riyadhAt(Date.now(), 17);
  for (let n = 0; n < 2; ) {
    m += D;
    if (workDay(m)) n++;
  }
  return m;
};

export async function escalationCases({ check, expect, fn, sql, rpc, jwtFor, ids }) {
  const { QA_BOSS, QA_ACCOUNT } = ids;
  // the QA company (scripts/qa/seed.sql): Ahmed (boss, admin, the only tester) · Faisal (manager) → Abdullah ·
  // Noura (manager) → Khalid · Saad → Ahmed
  const P = Object.fromEntries(
    (await sql(`select id, full_name from public.profiles where account_id = '${QA_ACCOUNT}' and status = 'active'`)).map((p) => [p.full_name.split(' ')[0].toLowerCase(), p.id]),
  );
  const { faisal: FAISAL, abdullah: ABDULLAH, noura: NOURA, khalid: KHALID, saad: SAAD } = P;
  const secret = (await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'"))[0]?.s;
  const started = new Date().toISOString();
  const made = [];
  const [acct] = await sql(`select escalation_l2_days l2, escalation_l3_days l3, max_new_dates mx, escalation_contact_id c from public.accounts where id = '${QA_ACCOUNT}'`);
  const testers = await sql(`select id, tester from public.profiles where account_id = '${QA_ACCOUNT}'`);
  const task = async (title, owner, giver, due, status = 'in_progress') => {
    const [row] = await sql(
      `insert into public.tasks (title, owner_id, assigner_id, status, due_at, created_at) values ('${title.replace(/'/g, "''")} ${Date.now() % 100000}', '${owner}', '${giver}', '${status}', '${due}', '${new Date(Date.parse(due) - 3 * D).toISOString()}') returning id, title, due_at`,
    );
    made.push(row.id);
    return row;
  };
  /** the ladder alone, for these tasks, judged at `at` */
  const climb = (taskIds, at) => fn('send-followups', { escalate: { at: new Date(at).toISOString(), task_ids: taskIds } }, null, { 'x-cron-secret': secret });
  const steps = (taskId) => sql(`select level, to_id, reason, decision_id, told_ids, taken_by from public.task_escalations where task_id = '${taskId}' order by level, created_at`);
  const cardsOf = (taskId) => sql(`select id, manager_id, status, title_ar, details from public.decisions where task_id = '${taskId}' and details ? 'escalation' order by created_at`);
  const alertsTo = (pid, like) => sql(`select title_ar, body_ar, dedupe_key, task_id from public.alerts where profile_id = '${pid}' and kind = 'escalation' and created_at >= '${started}' and dedupe_key like '${like}'`);
  const setTester = (pid, on) => sql(`update public.profiles set tester = ${on} where id = '${pid}'`);
  try {
    await check('escalation', 'Escalation: 2 working days without a reply → a card for the giver, never for the doer’s manager', async () => {
      const at = judgeAt();
      // never confirmed: the card says so («وما أكّد إنه استلم المهمة أصلاً»)
      const t = await task('QA تصعيد يومين', KHALID, QA_BOSS, dueBefore(at, 2), 'assigned');
      const out = await climb([t.id], at);
      const s = await steps(t.id);
      expect(s.length === 1 && s[0].level === 1 && s[0].to_id === QA_BOSS, `steps: ${JSON.stringify(s)} · ${JSON.stringify(out?.escalation ?? out).slice(0, 200)}`);
      const [card] = await cardsOf(t.id);
      expect(card?.manager_id === QA_BOSS && card.status === 'pending', `card: ${JSON.stringify(card)}`);
      expect(/ما أكّد إنه استلم المهمة أصلاً/.test(card.details?.reason_ar ?? ''), `the card says: ${card.details?.reason_ar}`);
      expect(/ولا تذكير وصله/.test(card.details?.reason_ar ?? ''), `it claims reminders that never went: ${card.details?.reason_ar}`);
      // one alert, the ladder's own (the decisions trigger stays quiet — R192)
      const mine = await alertsTo(QA_BOSS, `escd:${QA_BOSS}:%`);
      expect(mine.some((a) => a.dedupe_key.includes(card.id)), 'the giver got no message about the card');
      const [{ n }] = await sql(`select count(*)::int n from public.alerts where dedupe_key = 'decision:${card.id}'`);
      expect(n === 0, 'two alerts for one card (R192)');
      const [{ l }] = await sql(`select count(*)::int l from public.activity_log where task_id = '${t.id}' and action = 'escalated'`);
      expect(l === 1, `logged ${l} times (R72)`);
      return card.title_ar;
    });

    await check('escalation', 'Escalation: 3 working days → the doer’s own manager (another team), and the doer and the giver hear «بلّغت»', async () => {
      const at = judgeAt();
      const t = await task('QA تصعيد ثلاث', KHALID, QA_BOSS, dueBefore(at, 3));
      await climb([t.id], at);
      const s = (await steps(t.id)).filter((x) => x.level === 2);
      // Khalid is in Noura's team, not Ahmed's: Level 2 is Noura (owner, 2 Dec 2026), never Ahmed's manager
      expect(s.length === 1 && s[0].to_id === NOURA, `level 2 went to: ${JSON.stringify(s)}`);
      const [doer] = await alertsTo(KHALID, `escl:${KHALID}:%`);
      const [giver] = await alertsTo(QA_BOSS, `escl:${QA_BOSS}:%`);
      expect(/بلّغت مديرك نورة/.test(doer?.title_ar ?? '') && /بلّغت مديره نورة/.test(giver?.title_ar ?? ''), `doer: ${doer?.title_ar} · giver: ${giver?.title_ar}`);
      const [card] = (await cardsOf(t.id)).filter((c) => c.manager_id === NOURA);
      expect(/خالد متأخر 3 أيام عمل/.test(card?.title_ar ?? ''), `Noura reads: ${card?.title_ar}`);
      return card.title_ar;
    });

    await check('escalation', 'Escalation: doer in the giver’s team → the giver’s manager; nobody above → the escalation contact, else nobody', async () => {
      const at = judgeAt();
      // Noura gives Khalid (her own team): Level 2 is her manager, Ahmed
      await setTester(NOURA, true);
      const a = await task('QA تصعيد فريقه', KHALID, NOURA, dueBefore(at, 3));
      await climb([a.id], at);
      const sa = (await steps(a.id)).filter((x) => x.level === 2);
      expect(sa.length === 1 && sa[0].to_id === QA_BOSS, `went to: ${JSON.stringify(sa)}`);
      // Ahmed gives Saad (his team) and nobody is above Ahmed: no contact → nobody (Ahmed, the only admin, gave it)
      await sql(`update public.accounts set escalation_contact_id = null where id = '${QA_ACCOUNT}'`);
      const b = await task('QA تصعيد ما فوقه أحد', SAAD, QA_BOSS, dueBefore(at, 3));
      await climb([b.id], at);
      expect(!(await steps(b.id)).some((x) => x.level === 2), 'it went to someone though nobody is above');
      const [{ k }] = await sql(`select count(*)::int k from public.activity_log where task_id = '${b.id}' and action = 'escalated' and summary_ar like '%ما فيه أحد فوق%'`);
      expect(k === 1, 'not logged once (R72)');
      // with Faisal as the escalation contact: he gets it
      await sql(`update public.accounts set escalation_contact_id = '${FAISAL}' where id = '${QA_ACCOUNT}'`);
      const c = await task('QA تصعيد للشخص المحدد', SAAD, QA_BOSS, dueBefore(at, 3));
      await climb([c.id], at);
      const sc = (await steps(c.id)).filter((x) => x.level === 2);
      expect(sc.length === 1 && sc[0].to_id === FAISAL, `went to: ${JSON.stringify(sc)}`);
      return 'giver’s manager · nobody · the contact';
    });

    await check('escalation', 'Escalation: a task you gave yourself gets reminders only', async () => {
      const at = judgeAt();
      const t = await task('QA تصعيد لنفسي', QA_BOSS, QA_BOSS, dueBefore(at, 8));
      await climb([t.id], at);
      const s = await steps(t.id);
      expect(s.length === 0, `escalated: ${JSON.stringify(s)}`);
      expect((await cardsOf(t.id)).length === 0, 'a card for your own task');
      return 'no step';
    });

    await check('escalation', 'Escalation: a cron run twice (or two at once) never sends twice', async () => {
      const at = judgeAt();
      const t = await task('QA تصعيد مرتين', KHALID, QA_BOSS, dueBefore(at, 3));
      await Promise.all([climb([t.id], at), climb([t.id], at)]);
      await climb([t.id], at);
      const s = (await steps(t.id)).filter((x) => x.level === 2);
      expect(s.length === 1, `${s.length} level 2 steps`);
      const cards = (await cardsOf(t.id)).filter((c) => c.manager_id === NOURA);
      expect(cards.length === 1, `${cards.length} cards for Noura`);
      const lines = (await alertsTo(KHALID, `escl:${KHALID}:%`)).filter((a) => a.task_id === t.id);
      expect(lines.length === 1, `the doer got ${lines.length} lines`);
      return 'one step, one card, one line';
    });

    await check('escalation', 'Escalation: Friday and Saturday don’t count, and after hours waits for 8:00', async () => {
      // the next Sunday 10:00 (from now); due the Wednesday before at 16:00: 4½ calendar days, 2 working mornings
      let sun = riyadhAt(Date.now(), 10);
      while (new Date(sun + R).getUTCDay() !== 0 || sun < Date.now()) sun += D;
      const wed = new Date(riyadhAt(sun - 4 * D, 16)).toISOString();
      const t = await task('QA تصعيد الويكند', KHALID, QA_BOSS, wed);
      const sat = await climb([t.id], sun - D);
      expect(sat?.escalation?.held === true && (await steps(t.id)).length === 0, `Saturday did something: ${JSON.stringify(sat?.escalation)}`);
      await climb([t.id], riyadhAt(sun, 7, 30));
      expect((await steps(t.id)).length === 0, 'it went before 8:00');
      await climb([t.id], riyadhAt(sun, 8, 5));
      const s = await steps(t.id);
      // Thursday and Sunday: Level 1 only (counting Fri/Sat would make it 4 days: Level 2)
      expect(s.length === 1 && s[0].level === 1, `steps: ${JSON.stringify(s)}`);
      return 'Thu + Sun = 2 working days → Level 1';
    });

    await check('escalation', 'Escalation: several steps for one person in one run come as one message', async () => {
      const at = judgeAt();
      const a = await task('QA تصعيد مجمع أ', KHALID, QA_BOSS, dueBefore(at, 3));
      const b = await task('QA تصعيد مجمع ب', KHALID, QA_BOSS, dueBefore(at, 4));
      await climb([a.id, b.id], at);
      const [ca] = (await cardsOf(a.id)).filter((c) => c.manager_id === NOURA);
      const [cb] = (await cardsOf(b.id)).filter((c) => c.manager_id === NOURA);
      expect(ca && cb, 'a card is missing');
      const msgs = (await alertsTo(NOURA, `escd:${NOURA}:%`)).filter((x) => x.dedupe_key.includes(ca.id) || x.dedupe_key.includes(cb.id));
      expect(msgs.length === 1 && msgs[0].dedupe_key.includes(ca.id) && msgs[0].dedupe_key.includes(cb.id), `Noura got ${msgs.length} messages`);
      expect(/خالد عنده مهمتين متأخرتين/.test(msgs[0].title_ar), `it says: ${msgs[0].title_ar}`);
      return msgs[0].title_ar;
    });

    await check('escalation', 'Escalation: 7 working days → the next level up and the contact; «✋ أتابعها أنا» stops it', async () => {
      const at = judgeAt();
      await sql(`update public.accounts set escalation_contact_id = '${SAAD}' where id = '${QA_ACCOUNT}'`);
      // Abdullah → Faisal (Level 2) → above Faisal is Ahmed, who gave it: skipped → nobody → the contact, Saad
      const t = await task('QA تصعيد سبع', ABDULLAH, QA_BOSS, dueBefore(at, 8));
      await climb([t.id], at);
      const l2 = (await steps(t.id)).filter((x) => x.level === 2);
      expect(l2.length === 1 && l2[0].to_id === FAISAL, `level 2: ${JSON.stringify(l2)}`);
      // Level 2 went a few working days ago
      await sql(`update public.task_escalations set created_at = created_at - interval '3 days' where task_id = '${t.id}'`);
      await climb([t.id], at);
      const l3 = (await steps(t.id)).filter((x) => x.level === 3);
      expect(l3.length === 1 && l3[0].to_id === SAAD, `level 3: ${JSON.stringify(l3)}`);
      expect([ABDULLAH, QA_BOSS, FAISAL].every((x) => (l3[0].told_ids ?? []).includes(x)), `told: ${JSON.stringify(l3[0].told_ids)}`);
      // «✋ أتابعها أنا» on Level 2: no Level 3 (Noura, Khalid's manager, answers as herself)
      const u = await task('QA تصعيد أتابعها', KHALID, QA_BOSS, dueBefore(at, 8));
      await climb([u.id], at);
      const [card] = (await cardsOf(u.id)).filter((c) => c.manager_id === NOURA);
      const jwt = await jwtFor(NOURA, QA_ACCOUNT);
      const r = await rpc('answer_escalation', { p_decision: card.id, p_choice: 'mine' }, jwt);
      expect(r?.result === 'mine', `answered: ${JSON.stringify(r)}`);
      await sql(`update public.task_escalations set created_at = created_at - interval '3 days' where task_id = '${u.id}'`);
      await climb([u.id], at);
      expect(!(await steps(u.id)).some((x) => x.level === 3), 'it climbed after «✋ أتابعها أنا»');
      const told = await sql(`select title_ar from public.alerts where task_id = '${u.id}' and profile_id = '${QA_BOSS}' and dedupe_key like 'esc_answer:%'`);
      expect(told.some((x) => /نورة يتابع/.test(x.title_ar)), 'the giver wasn’t told');
      return 'Saad at level 3 · stopped by ✋';
    });

    // reviewer (R1): «⬆️ صعّدها الحين» after Level 2 already went must say so (to whom, when) and change nothing
    await check('escalation', 'Escalation: «⬆️» after Level 2 already went says to whom and when, and changes nothing', async () => {
      const at = judgeAt();
      const t = await task('QA تصعيد سبق', KHALID, QA_BOSS, dueBefore(at, 3));
      // the giver's Level 1 card, still waiting, and Level 2 (Noura) already sent
      await sql(`insert into public.task_escalations (task_id, due_at, owner_id, level, to_id, reason) values ('${t.id}', '${t.due_at}', '${KHALID}', 2, '${NOURA}', 'not_closed')`);
      const [card] = await sql(`insert into public.decisions (task_id, manager_id, type, title, details) values ('${t.id}', '${QA_BOSS}', 'delay_risk', 'QA L1',
        jsonb_build_object('escalation', jsonb_build_object('level', 1, 'due_at', '${t.due_at}', 'owner_id', '${KHALID}'))) returning id`);
      const r = await rpc('answer_escalation', { p_decision: card.id, p_choice: 'escalate' }, await jwtFor(QA_BOSS, QA_ACCOUNT));
      expect(r?.result === 'already_up' && /نورة/.test(r.to ?? '') && !!r.at, `answered: ${JSON.stringify(r)}`);
      const [d] = await sql(`select status, details->>'answer' a from public.decisions where id = '${card.id}'`);
      expect(d.status === 'pending' && !d.a, `the card changed: ${JSON.stringify(d)}`);
      await climb([t.id], at);
      const s = await steps(t.id);
      expect(s.filter((x) => x.level === 2).length === 1, `steps: ${JSON.stringify(s)}`);
      const src = (await import('node:fs')).readFileSync(new URL('../../supabase/functions/whatsapp/index.ts', import.meta.url), 'utf8');
      expect(/r\.result === 'already_up'/.test(src), 'WhatsApp would still say «أبلّغ …»');
      return `already told ${r.to}`;
    });

    // reviewer, 5 Dec 2026 (R25, R92, R117, R186, R1): each answer of a card, as the app calls it, and who may not
    await check('escalation', 'Escalation cards in the app: ⏳ / 🔁 / 💬 / ⬆️ do what they say; another seat, a non-doer and a generic yes are refused', async () => {
      const at = judgeAt();
      const boss = await jwtFor(QA_BOSS, QA_ACCOUNT);
      const khalid = await jwtFor(KHALID, QA_ACCOUNT);
      const card = async (taskRow, manager, level, extra = {}) =>
        (await sql(`insert into public.decisions (task_id, manager_id, type, title, details) values ('${taskRow.id}', '${manager}', 'delay_risk', 'QA card',
          jsonb_build_object('escalation', jsonb_build_object('level', ${level}, 'due_at', '${taskRow.due_at}', 'owner_id', '${taskRow.owner_id ?? KHALID}')) || '${JSON.stringify(extra)}'::jsonb) returning id`))[0].id;
      const refused = async (work) => {
        try {
          await work();
          return false;
        } catch {
          return true;
        }
      };
      // ⏳ in the app: the date moves to 2 working days 17:00, the task's other card is settled (R94)
      const a = { ...(await task('QA بطاقة وقت', KHALID, QA_BOSS, dueBefore(at, 2))), owner_id: KHALID };
      const c1 = await card(a, QA_BOSS, 1);
      const other = await card(a, NOURA, 2);
      // a seat the card didn't go to, and a generic «وافق» on it (R92 guard in the database)
      expect(await refused(() => rpc('answer_escalation', { p_decision: c1, p_choice: 'more_time' }, khalid)), 'Khalid answered Ahmed’s card (R25)');
      expect(await refused(() => sql(`update public.decisions set status = 'approved' where id = '${c1}'`)), 'a generic approve changed a late-task card (R92)');
      const r1 = await rpc('answer_escalation', { p_decision: c1, p_choice: 'more_time' }, boss);
      const [ta] = await sql(`select due_at from public.tasks where id = '${a.id}'`);
      expect(r1?.result === 'more_time' && Math.abs(Date.parse(ta.due_at) - twoWorkingDays()) < 60_000, `⏳: ${JSON.stringify(r1)} · due ${ta.due_at}`);
      const [o] = await sql(`select status from public.decisions where id = '${other}'`);
      expect(o.status === 'expired', `the other card still waits: ${o.status}`);
      // 🔁 move: through the chat's hand-over, the new doer gets the waiting reminders and a due-date step
      const b = { ...(await task('QA بطاقة نقل', KHALID, QA_BOSS, dueBefore(at, 2))), owner_id: KHALID };
      await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, channel, status, message) values ('${b.id}', '${KHALID}', now() + interval '1 hour', 'push', 'scheduled', 'QA step')`);
      const c2 = await card(b, QA_BOSS, 1, { suggested_owner_id: SAAD });
      const r2 = await rpc('answer_escalation', { p_decision: c2, p_choice: 'move' }, boss);
      const [tb] = await sql(`select owner_id, status from public.tasks where id = '${b.id}'`);
      const plan = await sql(`select recipient_id from public.followups where task_id = '${b.id}' and status = 'scheduled'`);
      expect(r2?.result === 'moved' && tb.owner_id === SAAD && tb.status === 'assigned', `🔁: ${JSON.stringify(r2)} · ${JSON.stringify(tb)}`);
      expect(plan.length >= 1 && plan.every((p) => p.recipient_id === SAAD), `the plan: ${JSON.stringify(plan)}`);
      const lines = await sql(`select kind from public.alerts where task_id = '${b.id}' and profile_id = '${SAAD}' and created_at >= '${started}'`);
      expect(lines.length === 1 && lines[0].kind === 'task_assigned', `the new doer got: ${JSON.stringify(lines)} (R34)`);
      // 💬 ask: its own alert to the doer, and the minute job really delivers it (R1, R176)
      const c3 = await card({ ...b, owner_id: SAAD, due_at: (await sql(`select due_at from public.tasks where id = '${b.id}'`))[0].due_at }, QA_BOSS, 2);
      const r3 = await rpc('answer_escalation', { p_decision: c3, p_choice: 'ask' }, boss);
      expect(r3?.result === 'asked' && !!r3.alert_id, `💬: ${JSON.stringify(r3)}`);
      const deliver = async () => {
        let got = null;
        for (let i = 0; i < 15 && !got; i++) {
          await fn('send-followups', {}, null, { 'x-cron-secret': secret });
          [got] = await sql(`select delivered_at, whatsapp_status from public.alerts where id = '${r3.alert_id}' and delivered_at is not null`);
          if (!got) await new Promise((ok) => setTimeout(ok, 2000));
        }
        return got;
      };
      let delivered = await deliver();
      if (!delivered) {
        // at night it waits for Saad's quiet hours to end (R177: the same result at any hour): the hold must be a real,
        // near time, and once it comes the minute job sends it
        const [held] = await sql(`select deliver_after from public.alerts where id = '${r3.alert_id}' and delivered_at is null`);
        const until = held?.deliver_after ? Date.parse(held.deliver_after) : NaN;
        expect(until > Date.now() && until < Date.now() + 14 * 3_600_000, `the question never went out and isn’t held for quiet hours: ${JSON.stringify(held)}`);
        // then, with Saad's quiet hours off for a moment (put back as they were), the minute job really sends it
        const [prefs] = await sql(`select quiet_hours from public.notification_prefs where profile_id = '${SAAD}'`);
        try {
          await sql(
            prefs
              ? `update public.notification_prefs set quiet_hours = coalesce(quiet_hours, '{}'::jsonb) || '{"enabled": false}'::jsonb where profile_id = '${SAAD}'`
              : `insert into public.notification_prefs (profile_id, quiet_hours) values ('${SAAD}', '{"enabled": false}'::jsonb)`,
          );
          await sql(`update public.alerts set deliver_after = null where id = '${r3.alert_id}'`);
          delivered = await deliver();
        } finally {
          await sql(
            prefs
              ? `update public.notification_prefs set quiet_hours = ${prefs.quiet_hours ? `'${JSON.stringify(prefs.quiet_hours).replace(/'/g, "''")}'::jsonb` : 'null'} where profile_id = '${SAAD}'`
              : `delete from public.notification_prefs where profile_id = '${SAAD}'`,
          );
        }
      }
      const [askRow] = delivered ? [null] : await sql(`select delivered_at, deliver_after, sent_push, sent_whatsapp, whatsapp_status, profile_id from public.alerts where id = '${r3.alert_id}'`);
      expect(!!delivered, `the question never went out: ${JSON.stringify(askRow)}`);
      // ⬆️ with nobody above (Ahmed gave Saad, no contact): says so, the card stays
      await sql(`update public.accounts set escalation_contact_id = null where id = '${QA_ACCOUNT}'`);
      const n = { ...(await task('QA بطاقة ما فوقه', SAAD, QA_BOSS, dueBefore(at, 2))), owner_id: SAAD };
      const c4 = await card(n, QA_BOSS, 1);
      const r4 = await rpc('answer_escalation', { p_decision: c4, p_choice: 'escalate' }, boss);
      const [d4] = await sql(`select status from public.decisions where id = '${c4}'`);
      expect(r4?.result === 'nobody_above' && d4.status === 'pending', `⬆️: ${JSON.stringify(r4)} · ${d4.status}`);
      // the snooze is the doer's only (R25)
      await sql(`insert into public.autopilot_marks (key, task_id, profile_id) values ('chase:${n.id}:${n.due_at}:1', '${n.id}', '${SAAD}')`);
      expect(await refused(() => rpc('snooze_task', { p_task: n.id, p_choice: '2h' }, boss)), 'someone not doing it snoozed its reminders');
      return 'more time · move · ask · nobody above · refused';
    });

    await check('escalation', 'Escalation: done after escalating → one line to everyone told, never the doer', async () => {
      const at = judgeAt();
      const t = await task('QA تصعيد خلصت', KHALID, QA_BOSS, dueBefore(at, 3));
      await climb([t.id], at);
      expect((await steps(t.id)).some((x) => x.level === 2), 'not escalated');
      await sql(`update public.tasks set status = 'done', closed_at = now() where id = '${t.id}'`);
      const lines = await sql(`select profile_id, title_ar from public.alerts where task_id = '${t.id}' and dedupe_key like 'esc_done:%'`);
      const to = new Set(lines.map((l) => l.profile_id));
      expect(to.has(NOURA) && to.has(QA_BOSS) && !to.has(KHALID) && lines.length === 2, `lines: ${JSON.stringify(lines)}`);
      expect(lines.every((l) => /خالد خلّص/.test(l.title_ar)), `it says: ${lines[0]?.title_ar}`);
      const open = (await cardsOf(t.id)).filter((c) => c.status === 'pending');
      expect(open.length === 0, 'a card still waits on a done task (R94)');
      return lines[0].title_ar;
    });

    await check('escalation', 'Escalation: a missed new date goes to Level 2 the morning after', async () => {
      const at = judgeAt();
      const due = dueBefore(at, 1);
      const t = await task('QA تصعيد موعد جديد', KHALID, QA_BOSS, due);
      await sql(`insert into public.decisions (task_id, manager_id, requested_by, type, title, status, details, resolved_at)
        values ('${t.id}', '${QA_BOSS}', '${KHALID}', 'extension_request', 'QA more time', 'approved', jsonb_build_object('new_due_at', '${due}'), now() - interval '2 days')`);
      await climb([t.id], at);
      const s = await steps(t.id);
      expect(s.length === 1 && s[0].level === 2 && s[0].reason === 'missed_new_date' && s[0].to_id === NOURA, `steps: ${JSON.stringify(s)}`);
      return 'level 2 · missed_new_date';
    });

    await check('escalation', 'Escalation: the 3rd «more time» is marked «ثالث تأجيل» and not recommended', async () => {
      const at = judgeAt();
      const t = await task('QA تصعيد ثالث تأجيل', KHALID, QA_BOSS, dueBefore(at, 1));
      await sql(`insert into public.decisions (task_id, manager_id, requested_by, type, title, status, details) values
        ('${t.id}', '${QA_BOSS}', '${KHALID}', 'extension_request', 'QA 1', 'approved', '{}'),
        ('${t.id}', '${QA_BOSS}', '${KHALID}', 'extension_request', 'QA 2', 'approved', '{}')`);
      const [d] = await sql(`insert into public.decisions (task_id, manager_id, requested_by, type, title, title_ar, details)
        values ('${t.id}', '${QA_BOSS}', '${KHALID}', 'extension_request', 'Khalid asks for more time', 'خالد يطلب وقت زيادة', '{}') returning title_ar, recommendation_ar, details`);
      expect(/^ثالث تأجيل/.test(d.title_ar) && /ما أنصح/.test(d.recommendation_ar ?? '') && d.details?.over_limit === true, `it reads: ${d.title_ar} / ${d.recommendation_ar}`);
      return d.title_ar;
    });

    await check('escalation', 'Snooze: 2 hours or the next morning 8:00, twice a day at most, and the escalation still climbs', async () => {
      const at = judgeAt();
      await setTester(KHALID, true);
      const fresh = await task('QA تأجيل قبل التذكير', KHALID, QA_BOSS, dueBefore(at, 1));
      const t = await task('QA تأجيل التذكير', KHALID, QA_BOSS, dueBefore(at, 2));
      // the 2nd reminder went (the autopilot's first morning one)
      await sql(`insert into public.autopilot_marks (key, task_id, profile_id) values ('chase:${t.id}:${t.due_at}:1', '${t.id}', '${KHALID}')`);
      const jwt = await jwtFor(KHALID, QA_ACCOUNT);
      const early = await rpc('snooze_task', { p_task: fresh.id, p_choice: '2h' }, jwt);
      expect(early?.result === 'not_offered', `before the 2nd reminder: ${JSON.stringify(early)}`);
      const one = await rpc('snooze_task', { p_task: t.id, p_choice: '2h' }, jwt);
      expect(one?.result === 'snoozed' && Math.abs(Date.parse(one.until) - Date.now() - 2 * 3_600_000) < 5 * 60_000, `2 hours: ${JSON.stringify(one)}`);
      const two = await rpc('snooze_task', { p_task: t.id, p_choice: 'tomorrow' }, jwt);
      const u = new Date(Date.parse(two?.until) + R);
      expect(two?.result === 'snoozed' && u.getUTCHours() === 8 && u.getUTCMinutes() === 0 && workDay(Date.parse(two.until)), `the next morning: ${JSON.stringify(two)}`);
      const three = await rpc('snooze_task', { p_task: t.id, p_choice: '2h' }, jwt);
      expect(three?.result === 'limit', `a 3rd snooze today: ${JSON.stringify(three)}`);
      // only one reminder waits, at the time picked
      const waiting = await sql(`select scheduled_at from public.followups where task_id = '${t.id}' and recipient_id = '${KHALID}' and status = 'scheduled'`);
      expect(waiting.length === 1 && Math.abs(Date.parse(waiting[0].scheduled_at) - Date.parse(two.until)) < 1000, `waiting: ${JSON.stringify(waiting)}`);
      // the giver sees it on the task page (RLS read as the giver)
      const [{ k }] = await sql(`select count(*)::int k from public.task_snoozes where task_id = '${t.id}'`);
      expect(k === 2, `${k} snoozes kept`);
      // a snooze is not a reply: Level 1 still comes
      await climb([t.id], at);
      expect((await steps(t.id)).some((x) => x.level === 1), 'the snooze stopped the escalation');
      return `${new Date(two.until).toISOString()} · limit after 2`;
    });

    await check('escalation', 'WhatsApp: the late card offers 🔕 as its own rows, a card’s buttons never share an id, and a tap acts as that seat', async () => {
      const at = judgeAt();
      await setTester(KHALID, true);
      const khalidPhone = '966500000014';
      const bossPhone = '966500000010';
      const [{ phone: hadK, wa: waK }] = await sql(`select phone, wa_last_inbound_at wa from public.profiles where id = '${KHALID}'`);
      const [{ phone: hadB, wa: waB }] = await sql(`select phone, wa_last_inbound_at wa from public.profiles where id = '${QA_BOSS}'`);
      await jwtFor(KHALID, QA_ACCOUNT);
      await sql(`update public.profiles set phone = '${khalidPhone}', wa_last_inbound_at = now() where id = '${KHALID}';
        update public.profiles set phone = '${bossPhone}', wa_last_inbound_at = now() where id = '${QA_BOSS}'`);
      const tap = async (from, id_) => (await fn('whatsapp', { simulate: { from, tap: id_ } }, null, { 'x-cron-secret': secret })).sent ?? [];
      const textOf = (sent) => sent.map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
      const idsOf = (sent) => sent.flatMap((m) => [...(m.interactive?.action?.buttons ?? []).map((b) => b.reply?.id), ...(m.interactive?.action?.sections ?? []).flatMap((s) => s.rows.map((r) => r.id))]).filter(Boolean);
      try {
        const t = await task('QA تصعيد واتساب', KHALID, QA_BOSS, dueBefore(at, 2));
        await sql(`insert into public.autopilot_marks (key, task_id, profile_id) values ('chase:${t.id}:${t.due_at}:1', '${t.id}', '${KHALID}')`);
        // the doer's late card: done · need time · need help · 🔕 2 hours · 🔕 the next morning, each its own id (R123)
        const card = await tap(khalidPhone, `lt:${t.id}`);
        const rows = idsOf(card);
        expect(rows.includes(`sz:2h:${t.id}`) && rows.includes(`sz:tm:${t.id}`) && rows.includes(`h:done:${t.id}`), `rows: ${rows.join(', ')} · ${textOf(card).slice(0, 120)}`);
        expect(new Set(rows).size === rows.length, `repeated ids: ${rows.join(', ')}`);
        const snoozed = textOf(await tap(khalidPhone, `sz:2h:${t.id}`));
        expect(/أذكّرك/.test(snoozed) && /ما يوقف التبليغ عن التأخير/.test(snoozed), `reply: ${snoozed.slice(0, 160)}`);
        const [{ k }] = await sql(`select count(*)::int k from public.task_snoozes where task_id = '${t.id}' and profile_id = '${KHALID}'`);
        expect(k === 1, 'no snooze saved');
        // the giver's Level 1 card: ⏳ / 🔁 / ⬆️ with their own ids; «⏳ أعطه يومين زيادة» moves the date as him
        await climb([t.id], at);
        const [dec] = await cardsOf(t.id);
        const opened = await tap(bossPhone, `ec:${dec.id}`);
        const btns = idsOf(opened);
        expect(btns.length >= 2 && btns.every((x) => x.startsWith('es:')) && new Set(btns).size === btns.length, `buttons: ${btns.join(', ')}`);
        const said = textOf(await tap(bossPhone, `es:mt:${dec.id}`));
        const [row] = await sql(`select due_at from public.tasks where id = '${t.id}'`);
        expect(Math.abs(Date.parse(row.due_at) - twoWorkingDays()) < 60_000, `due now ${row.due_at} · reply: ${said.slice(0, 120)}`);
        const [d2] = await sql(`select status, details->>'answer' a from public.decisions where id = '${dec.id}'`);
        expect(d2.status === 'approved' && d2.a === 'more_time', `card: ${JSON.stringify(d2)}`);
        // an old tap on the same card: says it's decided, changes nothing (R133)
        const again = textOf(await tap(bossPhone, `es:mt:${dec.id}`));
        expect(/انجاوبت من قبل|already answered/.test(again), `second tap: ${again.slice(0, 120)}`);
        const [told] = await sql(`select title_ar from public.alerts where task_id = '${t.id}' and profile_id = '${KHALID}' and dedupe_key like 'esc_answer:%'`);
        expect(/عطاك وقت/.test(told?.title_ar ?? ''), `the doer wasn’t told: ${told?.title_ar}`);
        return said.slice(0, 80);
      } finally {
        await sql(`delete from public.wa_pending where profile_id in ('${KHALID}', '${QA_BOSS}');
          update public.profiles set phone = ${hadK ? `'${hadK}'` : 'null'}, wa_last_inbound_at = ${waK ? `'${waK}'` : 'null'} where id = '${KHALID}';
          update public.profiles set phone = ${hadB ? `'${hadB}'` : 'null'}, wa_last_inbound_at = ${waB ? `'${waB}'` : 'null'} where id = '${QA_BOSS}'`);
      }
    });

    // owner, 10 Dec 2026 (all 8 ✓, option A, the exact words): the proof Muntej found rides on the late card; «✓ خلصت،
    // قفّلها» is the giver's approval and «تراجع» brings the card back at the same level
    await check('escalation', 'A late card shows the proof it looks done; «✓ خلصت، قفّلها» closes it, tells the doer by name, and «تراجع» brings the card back', async () => {
      const at = judgeAt();
      const boss = await jwtFor(QA_BOSS, QA_ACCOUNT);
      const t = await task('QA متأخرة وخلصت', KHALID, QA_BOSS, dueBefore(at, 2));
      await sql(`insert into public.autopilot_marks (key, task_id, profile_id) values ('chase:${t.id}:${t.due_at}:1', '${t.id}', '${KHALID}')`);
      await climb([t.id], at);
      const [dec] = await cardsOf(t.id);
      expect(dec && dec.manager_id === QA_BOSS && dec.status === 'pending', `no Level 1 card: ${JSON.stringify(dec)}`);
      // found in the doer's own email: the giver hears it with the words, and the card carries them
      const [{ id: noteId }] = await sql(`select public.raise_done_evidence('${t.id}', '${KHALID}', 'gmail', 'أرسلته لهم أمس العصر', 'Khalid', now() - interval '20 minutes', null, 'qa:${t.id}') id`);
      expect(noteId, 'no note raised');
      const [card] = await sql(`select details->'evidence'->>'quote' q, details->'evidence'->>'id' nid from public.decisions where id = '${dec.id}'`);
      expect(card.q === 'أرسلته لهم أمس العصر' && card.nid === noteId, `the card has no proof: ${JSON.stringify(card)}`);
      const [{ g }] = await sql(`select count(*)::int g from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and kind = 'done_evidence' and body_ar like '%أرسلته لهم أمس العصر%'`);
      expect(g === 1, 'the giver was not told the words');
      // one item per task in «يحتاجك» (the card), never the card and the note (R106)
      const items = await sql(`select kind from public.needs_you_items('${QA_BOSS}') where task_id = '${t.id}'`);
      expect(items.length === 1 && items[0].kind === 'request', `«يحتاجك»: ${JSON.stringify(items)}`);
      // only the card's holder answers it (R25): the doer's own tap is refused and changes nothing
      let refused = false;
      try {
        await rpc('answer_escalation', { p_decision: dec.id, p_choice: 'close' }, await jwtFor(KHALID, QA_ACCOUNT));
      } catch {
        refused = true;
      }
      const [{ status: st0 }] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(refused && st0 === 'in_progress', `the doer closed the giver's card: refused ${refused}, task ${st0}`);
      const r = await rpc('answer_escalation', { p_decision: dec.id, p_choice: 'close' }, boss);
      expect(r?.result === 'closed_now' && r?.told === true && r?.log_id, `result ${JSON.stringify(r)}`);
      const [{ status: st }] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(st === 'done', `task ${st}`);
      const [{ state }] = await sql(`select state from public.done_evidence where id = '${noteId}'`);
      expect(state === 'closed', `note ${state}`);
      const [told] = await sql(`select title_ar, body_ar from public.alerts where task_id = '${t.id}' and profile_id = '${KHALID}' and dedupe_key = 'closed_by_reply:${r.log_id}'`);
      // he can't undo someone else's close, so he is pointed at whoever closed it (R1)
      expect(told && /قفّل/.test(told.title_ar) && /أرسلته لهم أمس العصر/.test(told.body_ar) && /قل لـ/.test(told.body_ar) && !/افتحها وتراجع/.test(told.body_ar), `the doer's line: ${JSON.stringify(told)}`);
      const [{ left: left1 }] = await sql(`select count(*)::int "left" from public.needs_you_items('${QA_BOSS}') where task_id = '${t.id}'`);
      expect(left1 === 0, 'still in «يحتاجك» after closing');
      // «تراجع»: open again, the card waits again at Level 1, the ladder was not restarted
      await rpc('undo_task_changes', { p_log: r.log_id }, boss);
      const [{ status: st2 }] = await sql(`select status from public.tasks where id = '${t.id}'`);
      const [d2] = await sql(`select status, details->'escalation'->>'level' lvl from public.decisions where id = '${dec.id}'`);
      expect(st2 === 'in_progress' && d2.status === 'pending' && d2.lvl === '1', `after undo: task ${st2}, card ${JSON.stringify(d2)}`);
      const [{ n: steps1 }] = await sql(`select count(*)::int n from public.task_escalations where task_id = '${t.id}'`);
      expect(steps1 === 1, `${steps1} ladder steps after undo`);
      const [back] = await sql(`select title_ar from public.alerts where task_id = '${t.id}' and profile_id = '${KHALID}' and dedupe_key like 'closed_by_reply_undone:%'`);
      expect(/رجعت مفتوحة/.test(back?.title_ar ?? ''), 'the doer was not told it is open again');
      // the note was undone: the card that came back no longer claims it looks done
      const [{ ev: evBack }] = await sql(`select details ? 'evidence' ev from public.decisions where id = '${dec.id}'`);
      const [{ state: st3 }] = await sql(`select state from public.done_evidence where id = '${noteId}'`);
      expect(st3 === 'undone' && evBack === false, `after undo: note ${st3}, card still shows the proof: ${evBack}`);
      return `${told.title_ar} · undone`;
    });

    // request item 8: above the giver the card shows the proof and «قفّلها» only; the late alert and the report say it
    await check('escalation', 'Level 2 card: the proof shows, the alert says «يبان إنها خلصت», «قفّلها» works there and cancel is refused', async () => {
      const at = judgeAt();
      // testers first (features.late_card_close): Khalid's manager Noura (who gets Level 2) tests it for this check, from
      // before the ladder climbs, so her alert is written with the proof
      const [{ tester: wasTester }] = await sql(`select tester from public.profiles where id = '${NOURA}'`);
      await setTester(NOURA, true);
      try {
      const t = await task('QA متأخرة مستوى ثاني', KHALID, QA_BOSS, dueBefore(at, 3));
      await sql(`insert into public.autopilot_marks (key, task_id, profile_id) values ('chase:${t.id}:${t.due_at}:1', '${t.id}', '${KHALID}')`);
      // found before the ladder climbs: the cards are born with it, and their alerts say so
      await sql(`select public.raise_done_evidence('${t.id}', '${KHALID}', 'gmail', 'سلمتها للعميل الظهر', 'Khalid', now() - interval '30 minutes', null, 'qa:l2:${t.id}')`);
      await climb([t.id], at);
      const cards = await cardsOf(t.id);
      const l2 = cards.find((c) => Number(c.details?.escalation?.level) === 2);
      expect(l2 && l2.details?.evidence?.quote === 'سلمتها للعميل الظهر', `no Level 2 card with the proof: ${JSON.stringify(cards.map((c) => ({ m: c.manager_id, l: c.details?.escalation?.level, ev: !!c.details?.evidence })))}`);
      const [al] = await sql(`select body_ar, title_ar from public.alerts where profile_id = '${l2.manager_id}' and kind = 'escalation' and dedupe_key like 'escd:%${l2.id}%'`);
      expect(/يبان إنها خلصت/.test(`${al?.body_ar ?? ''} ${al?.title_ar ?? ''}`) && /نقفّلها|يبان/.test(al?.body_ar ?? ''), `the late alert: ${JSON.stringify(al)}`);
      const holder = await jwtFor(l2.manager_id, QA_ACCOUNT);
      let refused = false;
      try {
        await rpc('answer_escalation', { p_decision: l2.id, p_choice: 'cancel' }, holder);
      } catch {
        refused = true;
      }
      const [{ status: st0 }] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(refused && st0 === 'in_progress', `cancel from Level 2: refused ${refused}, task ${st0}`);
      // the report's late line reads the same words (open_evidence_for: evidence_where / evidence_day)
      const [w] = await sql(`select where_ar from public.open_evidence_for(array['${t.id}']::uuid[])`);
      expect(w?.where_ar === 'الإيميل', `the report's words: ${JSON.stringify(w)}`);
      const r = await rpc('answer_escalation', { p_decision: l2.id, p_choice: 'close' }, holder);
      expect(r?.result === 'closed_now', `Level 2 close: ${JSON.stringify(r)}`);
      const [{ status: st1 }] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(st1 === 'done', `task ${st1}`);
      // the morning report: a late task older than every other late one in the company (the report shows the oldest
      // first), with an open note → its line says «يبان إنها خلصت»
      const [{ oldest }] = await sql(`select coalesce(min(due_at), now()) - interval '1 day' oldest from public.tasks t join public.profiles p on p.id = t.owner_id where p.account_id = '${QA_ACCOUNT}' and t.status in ('assigned','in_progress','blocked','returned') and t.due_at < now()`);
      const old = await task('QA تقرير يبان خلصت', KHALID, QA_BOSS, new Date(oldest).toISOString());
      await sql(`select public.raise_done_evidence('${old.id}', '${KHALID}', 'gmail', 'رفعتها أمس', 'Khalid', now() - interval '1 hour', null, 'qa:rep:${old.id}')`);
      const pre = await fn('daily-summary', { test: true, kind: 'daily', dry: true }, await jwtFor(QA_BOSS, QA_ACCOUNT));
      const text = String(pre?.plain ?? '') // (the push / email text: WhatsApp's short one has no late lines);
      const at0 = text.indexOf(old.title);
      expect(at0 >= 0 && /يبان إنها خلصت/.test(text.slice(at0, at0 + 200).split('\n')[0]), `the report's late line: ${at0 >= 0 ? text.slice(at0, at0 + 200) : text.slice(0, 300)}`);
      return `${al.body_ar.slice(0, 80)} · closed by Level 2 · ${text.slice(at0, at0 + 90)}`;
      } finally {
        await setTester(NOURA, !!wasTester);
      }
    });

    await check('escalation', 'WhatsApp late card: with proof «✓ خلصت، قفّلها» leads, «📋 المزيد…» holds the rest, and «✕ ألغ المهمة» asks first, cancels and «رجّعها» brings it back', async () => {
      const at = judgeAt();
      const bossPhone = '966500000010';
      const [{ phone: hadB, wa: waB }] = await sql(`select phone, wa_last_inbound_at wa from public.profiles where id = '${QA_BOSS}'`);
      await sql(`update public.profiles set phone = '${bossPhone}', wa_last_inbound_at = now() where id = '${QA_BOSS}'`);
      const tap = async (id_) => (await fn('whatsapp', { simulate: { from: bossPhone, tap: id_ } }, null, { 'x-cron-secret': secret })).sent ?? [];
      const textOf = (sent) => sent.map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
      const idsOf = (sent) => sent.flatMap((m) => [...(m.interactive?.action?.buttons ?? []).map((b) => b.reply?.id), ...(m.interactive?.action?.sections ?? []).flatMap((s) => s.rows.map((r) => r.id))]).filter(Boolean);
      try {
        const t = await task('QA متأخرة نلغيها', KHALID, QA_BOSS, dueBefore(at, 2));
        await sql(`insert into public.autopilot_marks (key, task_id, profile_id) values ('chase:${t.id}:${t.due_at}:1', '${t.id}', '${KHALID}')`);
        await climb([t.id], at);
        const [dec] = await cardsOf(t.id);
        // no proof yet: today's two answers, and «✓ خلصت» / «✕ ألغ المهمة» wait in «📋 المزيد…»
        const plain = idsOf(await tap(`ec:${dec.id}`));
        expect(plain.length === 3 && plain[0] === `es:mt:${dec.id}` && plain[2] === `es:mo:${dec.id}`, `buttons without proof: ${plain.join(', ')}`);
        const plainMore = idsOf(await tap(`es:mo:${dec.id}`));
        expect(plainMore.includes(`es:cl:${dec.id}`) && plainMore.includes(`es:cn:${dec.id}`), `more without proof: ${plainMore.join(', ')}`);
        await sql(`select public.raise_done_evidence('${t.id}', '${KHALID}', 'whatsapp', 'خلصتها وسلمتها', 'Khalid', now() - interval '10 minutes', null, 'qa:wa:${t.id}')`);
        const opened = await tap(`ec:${dec.id}`);
        const btns = idsOf(opened);
        expect(btns.length === 3 && btns[0] === `es:cl:${dec.id}` && btns[2] === `es:mo:${dec.id}`, `buttons: ${btns.join(', ')}`);
        expect(/يبان إنها خلصت/.test(textOf(opened)) && /خلصتها وسلمتها/.test(textOf(opened)), `card: ${textOf(opened).slice(0, 200)}`);
        const more = idsOf(await tap(`es:mo:${dec.id}`));
        expect(more.includes(`es:cn:${dec.id}`) && more.includes(`es:up:${dec.id}`), `more: ${more.join(', ')}`);
        const ask = await tap(`es:cn:${dec.id}`);
        expect(idsOf(ask).includes(`es:cy:${dec.id}`) && /تلغي/.test(textOf(ask)), `ask: ${textOf(ask).slice(0, 120)}`);
        const [{ status: still }] = await sql(`select status from public.tasks where id = '${t.id}'`);
        expect(still === 'in_progress', 'asking cancelled it');
        const done = await tap(`es:cy:${dec.id}`);
        const [{ status: st }] = await sql(`select status from public.tasks where id = '${t.id}'`);
        expect(st === 'cancelled' && /ألغيت/.test(textOf(done)) && t.title.split(' ').slice(0, 3).every((w) => textOf(done).includes(w)), `task ${st} · ${textOf(done).slice(0, 160)}`);
        const [told] = await sql(`select title_ar from public.alerts where task_id = '${t.id}' and profile_id = '${KHALID}' and kind = 'changed_for_you' and title_ar like '%ألغى%'`);
        expect(told, 'the doer was not told it was cancelled');
        // «↩️ رجّعها»: back, with the late card waiting again
        const backId = idsOf(done).find((x) => x.startsWith('c:'));
        expect(backId, `no «رجّعها»: ${idsOf(done).join(', ')}`);
        await tap(backId);
        const [{ status: st2 }] = await sql(`select status from public.tasks where id = '${t.id}'`);
        const [d2] = await sql(`select status from public.decisions where id = '${dec.id}'`);
        expect(st2 === 'in_progress' && d2.status === 'pending', `after «رجّعها»: task ${st2}, card ${d2.status}`);
        return textOf(done).slice(0, 80);
      } finally {
        await sql(`delete from public.wa_pending where profile_id = '${QA_BOSS}';
          update public.profiles set phone = ${hadB ? `'${hadB}'` : 'null'}, wa_last_inbound_at = ${waB ? `'${waB}'` : 'null'} where id = '${QA_BOSS}'`);
      }
    });

    // R209 (reviewer, 10 Dec 2026): until the live release, a seat the feature is off for keeps the note in every list,
    // because its old late card doesn't show the proof
    await check('escalation', 'Late card proof off (not a tester yet): the note stays in «يحتاجك», on WhatsApp and in the report', async () => {
      const at = judgeAt();
      const bossPhone = '966500000010';
      const [{ tester: wasTester, phone: hadB, wa: waB }] = await sql(`select tester, phone, wa_last_inbound_at wa from public.profiles where id = '${QA_BOSS}'`);
      // live for everyone since 11 Dec: back in testing for this check only, put back exactly as it was (8 Nov lesson)
      const [{ testing: wasTesting }] = await sql(`select testing from public.features where key = 'late_card_close'`);
      await sql(`update public.features set testing = true where key = 'late_card_close'`);
      try {
      const t = await task('QA الإثبات لغير المختبر', KHALID, QA_BOSS, dueBefore(at, 2));
      await sql(`insert into public.autopilot_marks (key, task_id, profile_id) values ('chase:${t.id}:${t.due_at}:1', '${t.id}', '${KHALID}')`);
      await climb([t.id], at);
      // found in the giver's own mailbox: his note, and his late card about the same task
      const [{ id: noteId }] = await sql(`select public.raise_done_evidence('${t.id}', '${QA_BOSS}', 'gmail', 'وصلني منه التقرير', 'Khalid', now() - interval '5 minutes', null, 'qa:off:${t.id}') id`);
      await sql(`update public.profiles set tester = false, phone = '${bossPhone}', wa_last_inbound_at = now() where id = '${QA_BOSS}'`);
      try {
        const kinds = (await sql(`select kind from public.needs_you_items('${QA_BOSS}') where task_id = '${t.id}'`)).map((r) => r.kind).sort();
        expect(kinds.join(',') === 'evidence,request', `«يحتاجك» for a non-tester: ${kinds.join(',')}`);
        const sent = (await fn('whatsapp', { simulate: { from: bossPhone, tap: 'act:' } }, null, { 'x-cron-secret': secret })).sent ?? [];
        const ids = sent.flatMap((m) => (m.interactive?.action?.buttons ?? []).map((b) => b.reply?.id)).filter(Boolean);
        const text = sent.map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
        // (WhatsApp sends 3 cards, then a line for the rest: the note's card must be there unless it was cut off)
        expect(ids.some((x) => x.endsWith(noteId)) || /غيرها في منتج/.test(text), `WhatsApp «يحتاجك» lost the note: ${ids.join(', ')}`);
        expect(!ids.some((x) => x.startsWith('es:cl:') || x.startsWith('es:mo:')), `a non-tester got the new late-card buttons: ${ids.join(', ')}`);
        const pre = await fn('daily-summary', { test: true, kind: 'daily', dry: true }, await jwtFor(QA_BOSS, QA_ACCOUNT));
        const plain = String(pre?.plain ?? '');
        expect(/يبان إنها خلصت/.test(plain), `the report has no «يبان إنها خلصت» part: ${plain.slice(0, 300)}`);
        return `«يحتاجك» ${kinds.join('+')} · WhatsApp ${ids.length} buttons`;
      } finally {
        await sql(`delete from public.wa_pending where profile_id = '${QA_BOSS}';
          update public.profiles set tester = ${wasTester ? 'true' : 'false'}, phone = ${hadB ? `'${hadB}'` : 'null'}, wa_last_inbound_at = ${waB ? `'${waB}'` : 'null'} where id = '${QA_BOSS}'`);
      }
      } finally {
        await sql(`update public.features set testing = ${wasTesting === true} where key = 'late_card_close'`);
      }
    });

    await check('escalation', 'Escalation settings: the company admin sets the days; anyone else is refused', async () => {
      const boss = await jwtFor(QA_BOSS, QA_ACCOUNT);
      const s = await rpc('set_escalation_settings', { p_l2: 4, p_l3: 9, p_max: 3, p_contact: null }, boss);
      expect(s?.l2_days === 4 && s?.l3_days === 9 && s?.max_new_dates === 3, `saved: ${JSON.stringify(s)}`);
      let refused = false;
      try {
        await rpc('set_escalation_settings', { p_l2: 1, p_l3: 2, p_max: 0, p_contact: null }, await jwtFor(KHALID, QA_ACCOUNT));
      } catch {
        refused = true;
      }
      expect(refused, 'an employee changed the company settings (R25)');
      let bad = false;
      try {
        await rpc('set_escalation_settings', { p_l2: 5, p_l3: 5, p_max: 2, p_contact: null }, boss);
      } catch {
        bad = true;
      }
      expect(bad, 'Level 3 before Level 2 was accepted');
      return 'admin only';
    });
  } finally {
    await sql(`update public.accounts set escalation_l2_days = ${acct?.l2 ?? 3}, escalation_l3_days = ${acct?.l3 ?? 7}, max_new_dates = ${acct?.mx ?? 2},
      escalation_contact_id = ${acct?.c ? `'${acct.c}'` : 'null'} where id = '${QA_ACCOUNT}'`);
    for (const p of testers) await sql(`update public.profiles set tester = ${p.tester ? 'true' : 'false'} where id = '${p.id}'`);
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list});
        delete from public.activity_log where task_id in (${list});
        delete from public.followups where task_id in (${list});
        delete from public.autopilot_marks where task_id in (${list});
        delete from public.tasks where id in (${list})`);
    }
    // the grouped messages name no single task
    await sql(`delete from public.alerts where kind = 'escalation' and task_id is null and created_at >= '${started}'
      and profile_id in (select id from public.profiles where account_id = '${QA_ACCOUNT}')`);
  }
}
