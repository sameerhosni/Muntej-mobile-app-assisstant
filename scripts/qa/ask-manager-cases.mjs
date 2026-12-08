// Owner, 8 Dec 2026 (the approved picture): «🙋 اطلبها من مديري». Arwa (manager Faisal) can't give her manager a task, so
// every «مين يسويها؟» offers to ASK him: one request linked to the SAME task, the task stays hers while it waits; his
// «آخذها» moves that task to him through the checked hand-over (he becomes its giver), «أعطيها لـ…» gives it to someone he
// may give work to, «لا، مع السبب» sends her his words and changes nothing; she can take it back while it waits. Only he
// answers, only with its own buttons (a generic approve is refused, R200), and an old tap re-reads the task (R133).
// Here: Abdullah (under Faisal) asks Faisal; Ahmed is Faisal's manager (never offered). Judged in the database; every
// date is made from now (R190); every check cleans up after itself (R146).

export async function askManagerCases({ check, expect, sql, rpc, fn, jwt, jwtFor, ids }) {
  const { QA_ACCOUNT, QA_BOSS } = ids;
  const FAISAL = 'a0000000-0000-4000-b000-000000000011';
  const ABDULLAH = 'a0000000-0000-4000-b000-000000000012';
  const SAAD = 'a0000000-0000-4000-b000-000000000015';
  const q = (s) => String(s).replace(/'/g, "''");
  const inDays = (d, h = 14) => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + d * 86_400_000 + (h - 14) * 3_600_000).toISOString();
  const made = [];
  /** Abdullah's own open task (he made it for himself), due in 3 days */
  const task = async (title) => {
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at, priority, created_at)
      values ('${q(title)}', '${ABDULLAH}', '${ABDULLAH}', 'assigned', '${inDays(3)}', 'medium', now() - interval '1 hour') returning id, title`);
    made.push(t.id);
    return t;
  };
  const row = async (id) => (await sql(`select owner_id, assigner_id, status from public.tasks where id = '${id}'`))[0];
  const asks = async (id) => sql(`select id, status, manager_id, requested_by, details from public.decisions where task_id = '${id}' and details ? 'task_ask' order by created_at`);
  // (testers first: ask_manager_picker — Abdullah is one for these checks, put back after)
  const [{ tester: hadTester }] = await sql(`select tester from public.profiles where id = '${ABDULLAH}'`);
  await sql(`update public.profiles set tester = true where id = '${ABDULLAH}'`);
  let abd = null;
  let fai = null;
  const asAbdullah = async () => (abd ??= await jwtFor(ABDULLAH, QA_ACCOUNT));
  const asFaisal = async () => (fai ??= await jwtFor(FAISAL, QA_ACCOUNT));
  const ask = async (id) => rpc('request_task_from_manager', { p_task: id, p_base_owner: ABDULLAH }, await asAbdullah());
  const answer = async (decision, choice, extra = {}, as = null) =>
    rpc('answer_manager_ask', { p_decision: decision, p_choice: choice, p_owner: extra.owner ?? null, p_reason: extra.reason ?? null }, as ?? (await asFaisal()));
  const fails = async (f) => {
    try {
      await f();
      return '';
    } catch (e) {
      return String(e.message ?? e);
    }
  };

  try {
    await check('ask', 'Ask my manager: only the direct manager is offered, never the manager’s manager', async () => {
      const offered = await rpc('my_ask_manager', {}, await asAbdullah());
      expect(offered?.id === FAISAL, `Abdullah is offered ${JSON.stringify(offered)}, not his manager Faisal`);
      // someone with no manager above (Ahmed) is offered nobody
      const top = await rpc('my_ask_manager', {}, jwt);
      expect(!top, `Ahmed is offered ${JSON.stringify(top)}`);
      return `Abdullah → ${offered.name_ar}`;
    });

    await check('ask', 'Ask my manager: one request linked to the same task, and the task stays hers', async () => {
      const t = await task(`QA اطلبها من مديري ${Date.now() % 100000}`);
      const r = await ask(t.id);
      expect(r?.result === 'sent' && r.id, `the ask said ${JSON.stringify(r)}`);
      const again = await ask(t.id);
      expect(again?.result === 'already' && again.id === r.id, `a second tap: ${JSON.stringify(again)}`);
      const list = await asks(t.id);
      expect(list.length === 1 && list[0].status === 'pending' && list[0].manager_id === FAISAL && list[0].requested_by === ABDULLAH, `requests: ${JSON.stringify(list)}`);
      const now = await row(t.id);
      expect(now.owner_id === ABDULLAH, `the task moved while waiting: ${JSON.stringify(now)}`);
      // one line to Faisal, none to Abdullah (R34)
      const told = await sql(`select profile_id, title_ar from public.alerts where task_id = '${t.id}'`);
      expect(told.length === 1 && told[0].profile_id === FAISAL && /🙋 طلب من عبدالله: تاخذ/.test(told[0].title_ar), `alerts: ${JSON.stringify(told)}`);
      const [{ n }] = await sql(`select count(*)::int n from public.activity_log where task_id = '${t.id}' and action = 'task_ask_sent'`);
      expect(n === 1, `${n} log rows for the ask`);
      return told[0].title_ar;
    });

    await check('ask', 'Ask my manager: «آخذها» moves the same task to him, he gives it, no copy, and she is told', async () => {
      const t = await task(`QA آخذها ${Date.now() % 100000}`);
      const r = await ask(t.id);
      const [{ n: before }] = await sql(`select count(*)::int n from public.tasks where title = '${q(t.title)}'`);
      const a = await answer(r.id, 'take');
      expect(a?.result === 'taken', `the answer said ${JSON.stringify(a)}`);
      const now = await row(t.id);
      expect(now.owner_id === FAISAL && now.assigner_id === FAISAL, `the task: ${JSON.stringify(now)}`);
      const [{ n: after }] = await sql(`select count(*)::int n from public.tasks where title = '${q(t.title)}'`);
      expect(before === 1 && after === 1, `tasks with that title: ${before} → ${after} (a copy was made)`);
      const [d] = await asks(t.id);
      expect(d.status === 'approved' && d.details?.answer === 'take', `the request: ${JSON.stringify(d)}`);
      const [told] = await sql(`select title_ar, body_ar from public.alerts where profile_id = '${ABDULLAH}' and dedupe_key = 'answer:${r.id}'`);
      expect(told && /✅ فيصل أخذ/.test(told.title_ar) && /يوصلك خبر/.test(told.body_ar), `Abdullah heard: ${JSON.stringify(told)}`);
      const plan = await sql(`select recipient_id from public.followups where task_id = '${t.id}' and status = 'scheduled'`);
      expect(plan.length >= 1 && plan.every((f) => f.recipient_id === FAISAL), `the plan: ${JSON.stringify(plan)}`);
      const [log] = await sql(`select undoable from public.activity_log where task_id = '${t.id}' and action = 'task_updated'`);
      expect(log?.undoable, 'the hand-over is not logged with an undo');
      // done → whoever asked hears it once
      await sql(`update public.tasks set status = 'done', closed_at = now() where id = '${t.id}'`);
      const [done] = await sql(`select title_ar from public.alerts where profile_id = '${ABDULLAH}' and dedupe_key = 'request_done:${r.id}'`);
      expect(done && /اللي طلبتها/.test(done.title_ar), 'Abdullah was not told it was done');
      return `${told.title_ar} · ${done.title_ar}`;
    });

    await check('ask', 'Ask my manager: his 5-minute undo puts back the owner AND the giver, and the ask no longer reads as taken', async () => {
      const t = await task(`QA تراجع عن آخذها ${Date.now() % 100000}`);
      const r = await ask(t.id);
      const a = await answer(r.id, 'take');
      expect(a?.result === 'taken' && a.log_id, `the answer said ${JSON.stringify(a)}`);
      await rpc('undo_task_changes', { p_log: a.log_id }, await asFaisal());
      const now = await row(t.id);
      expect(now.owner_id === ABDULLAH && now.assigner_id === ABDULLAH, `after undo: ${JSON.stringify(now)}`);
      const [d] = await asks(t.id);
      expect(d.status === 'expired' && d.details?.answer === 'undone', `the request after undo: ${JSON.stringify(d)}`);
      const [back] = await sql(`select title_ar from public.alerts where profile_id = '${ABDULLAH}' and dedupe_key = 'ask_undone:${r.id}'`);
      expect(back && /رجّع .+ لك/.test(back.title_ar), `Abdullah heard: ${JSON.stringify(back)}`);
      const [{ taken }] = await sql(`select count(*)::int taken from public.alerts where profile_id = '${ABDULLAH}' and task_id = '${t.id}'
        and (title_ar like '%أخذ%' or title_ar like '%عطاك%') and coalesce(whatsapp_status, '') <> 'withdrawn' and delivered_at is null`);
      expect(taken === 0, `${taken} «took it» line(s) still waiting to go to Abdullah`);
      // done later → no «اللي طلبتها» news, it isn't his request anymore
      await sql(`update public.tasks set status = 'done', closed_at = now() where id = '${t.id}'`);
      const [{ news }] = await sql(`select count(*)::int news from public.alerts where dedupe_key = 'request_done:${r.id}'`);
      expect(news === 0, 'the undone ask still sent «done» news');
      return back.title_ar;
    });

    // R98/R99/R100: one number, two seats. The ask goes to Ahmed (Faisal's manager); his number also holds a seat in the
    // demo company, which has a NEWER waiting row, so typing is picked for that seat. His typed reason must still reach
    // the ask he tapped «✖️ لا، مع السبب» on.
    await check('ask', 'Ask my manager on WhatsApp: the typed reason reaches the ask, even with the other seat picked for typing', async () => {
      const DEMO = 'c0000000-0000-4000-b000-000000000001';
      const OTHER = 'c0000000-0000-4000-b000-000000000011';
      const PHONE = ids.QA_PHONE;
      const [{ tester: faisalTester }] = await sql(`select tester from public.profiles where id = '${FAISAL}'`);
      const [{ phone: bossPhone }] = await sql(`select phone from public.profiles where id = '${QA_BOSS}'`);
      const [{ phone: otherPhone }] = await sql(`select phone from public.profiles where id = '${OTHER}'`);
      const newer = `qa${Date.now().toString(36)}`;
      const t = (await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at, priority, created_at)
        values ('QA سبب واتساب ${Date.now() % 100000}', '${FAISAL}', '${FAISAL}', 'assigned', '${inDays(3)}', 'medium', now() - interval '1 hour') returning id, title`))[0];
      made.push(t.id);
      // the second seat needs a login to be found on WhatsApp (R100)
      await jwtFor(OTHER, DEMO);
      await sql(`update public.profiles set tester = true where id = '${FAISAL}'`);
      await sql(`update public.profiles set phone = '${PHONE}' where id in ('${QA_BOSS}', '${OTHER}')`);
      try {
        const r = await rpc('request_task_from_manager', { p_task: t.id, p_base_owner: FAISAL }, await asFaisal());
        expect(r?.result === 'sent' && r.id, `the ask said ${JSON.stringify(r)}`);
        const [{ s: secret }] = await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'");
        const wa = async (m) => ((await fn('whatsapp', { simulate: { from: PHONE, ...m } }, null, { 'x-cron-secret': secret })).sent ?? []);
        await wa({ tap: `ma:n:${r.id}` });
        const [{ n }] = await sql(`select count(*)::int n from public.wa_pending where key = 'mano:${QA_BOSS}'`);
        expect(n === 1, 'the tap didn’t wait for the reason on the seat it went to');
        // the other seat has something newer waiting: typing goes to it (the competing state, R99)
        await sql(`insert into public.wa_pending (key, profile_id, body, created_at) values ('${newer}', '${OTHER}', '{}', now() + interval '1 second')`);
        const why = `QA مشغول بالتدقيق ${Date.now() % 1000}`;
        const said = (await wa({ text: why })).map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
        const [d] = await sql(`select status, details from public.decisions where id = '${r.id}'`);
        expect(d.status === 'declined' && d.details?.reason === why, `the ask is ${d.status} (${JSON.stringify(d.details?.reason)}): «${said.slice(0, 140)}»`);
        const [left] = await sql(`select count(*)::int n from public.wa_pending where key = 'mano:${QA_BOSS}'`);
        expect(left.n === 0, 'the waiting row was not cleared');
        expect((await row(t.id)).owner_id === FAISAL, 'the task moved');
        return said.slice(0, 80);
      } finally {
        await sql(`update public.profiles set tester = ${faisalTester ? 'true' : 'false'} where id = '${FAISAL}'`);
        await sql(`update public.profiles set phone = ${bossPhone ? `'${bossPhone}'` : 'null'} where id = '${QA_BOSS}'`);
        await sql(`update public.profiles set phone = ${otherPhone ? `'${otherPhone}'` : 'null'} where id = '${OTHER}'`);
        await sql(`delete from public.wa_pending where key in ('${newer}', 'mano:${QA_BOSS}')`);
      }
    });

    await check('ask', 'Ask my manager: «لا، مع السبب» sends her his words and the task doesn’t change', async () => {
      const t = await task(`QA لا مع السبب ${Date.now() % 100000}`);
      const r = await ask(t.id);
      const empty = await answer(r.id, 'decline', { reason: '   ' });
      expect(empty?.result === 'need_reason', `an empty reason: ${JSON.stringify(empty)}`);
      expect((await asks(t.id))[0].status === 'pending', 'an empty reason settled it');
      const why = 'خليها عندك هالأسبوع، أنا على التدقيق';
      const a = await answer(r.id, 'decline', { reason: why });
      expect(a?.result === 'declined', `the answer said ${JSON.stringify(a)}`);
      const now = await row(t.id);
      expect(now.owner_id === ABDULLAH && now.assigner_id === ABDULLAH, `the task changed: ${JSON.stringify(now)}`);
      const [told] = await sql(`select title_ar, body_ar from public.alerts where profile_id = '${ABDULLAH}' and dedupe_key = 'answer:${r.id}'`);
      expect(told && told.title_ar.includes(`«${why}»`) && /ما أخذ/.test(told.title_ar), `Abdullah heard: ${JSON.stringify(told)}`);
      const [{ n }] = await sql(`select count(*)::int n from public.alerts where profile_id = '${ABDULLAH}' and task_id = '${t.id}'`);
      expect(n === 1, `${n} alerts to Abdullah (one answer, one line)`);
      return told.title_ar;
    });

    await check('ask', 'Ask my manager: «أعطيها لـ…» goes to that person through the checked hand-over', async () => {
      const t = await task(`QA أعطيها لسعد ${Date.now() % 100000}`);
      const r = await ask(t.id);
      // someone he may not give work to (his own manager): refused, nothing moves
      const no = await answer(r.id, 'give', { owner: QA_BOSS });
      expect(no?.result === 'not_allowed' && (await row(t.id)).owner_id === ABDULLAH && (await asks(t.id))[0].status === 'pending', `giving it upward: ${JSON.stringify(no)}`);
      const a = await answer(r.id, 'give', { owner: SAAD });
      expect(a?.result === 'given' && a.owner_id === SAAD, `the answer said ${JSON.stringify(a)}`);
      const now = await row(t.id);
      expect(now.owner_id === SAAD && now.assigner_id === FAISAL && now.status === 'assigned', `the task: ${JSON.stringify(now)}`);
      const [saad] = await sql(`select title_ar from public.alerts where profile_id = '${SAAD}' and task_id = '${t.id}'`);
      expect(saad && /فيصل عطاك/.test(saad.title_ar), `Saad heard: ${JSON.stringify(saad)}`);
      const [told] = await sql(`select title_ar from public.alerts where profile_id = '${ABDULLAH}' and dedupe_key = 'answer:${r.id}'`);
      expect(told && /عطى .+ لـسعد/.test(told.title_ar), `Abdullah heard: ${JSON.stringify(told)}`);
      return `${saad.title_ar} · ${told.title_ar}`;
    });

    await check('ask', 'Ask my manager: «اسحب الطلب» closes it and nothing moves', async () => {
      const t = await task(`QA اسحب الطلب ${Date.now() % 100000}`);
      const r = await ask(t.id);
      const w = await rpc('withdraw_manager_ask', { p_decision: r.id }, await asAbdullah());
      expect(w?.result === 'withdrawn', `withdraw said ${JSON.stringify(w)}`);
      const [d] = await asks(t.id);
      expect(d.status === 'expired' && d.details?.answer === 'withdrawn', `the request: ${JSON.stringify(d)}`);
      const [card] = await sql(`select read_at from public.alerts where dedupe_key = 'decision:${r.id}'`);
      expect(card?.read_at, 'Faisal’s card is still waiting');
      // his old tap afterwards changes nothing
      const late = await answer(r.id, 'take');
      expect(late?.result === 'already' && (await row(t.id)).owner_id === ABDULLAH, `an old «آخذها»: ${JSON.stringify(late)}`);
      return d.details.answer;
    });

    await check('ask', 'Ask my manager: only he answers; a generic approve is refused (R200); an old tap re-checks the task', async () => {
      const t = await task(`QA بس هو يجاوب ${Date.now() % 100000}`);
      const r = await ask(t.id);
      // Ahmed (his manager, an admin) can't answer it
      const notHim = await fails(() => answer(r.id, 'take', {}, jwt));
      expect(/Only the person it was sent to/.test(notHim), `Ahmed answered: ${notHim || 'no error'}`);
      // the generic answers, as Faisal: the old request path and a straight update
      const old = await fails(async () => rpc('answer_task_request', { p_decision: r.id, p_ok: true, p_owner: null }, await asFaisal()));
      expect(/own buttons/.test(old), `answer_task_request: ${old || 'no error'}`);
      await asFaisal();
      const [{ uid }] = await sql(`select user_id uid from public.profiles where id = '${FAISAL}'`);
      let direct = '';
      try {
        await sql(`begin;
          set local role authenticated;
          select set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, role: 'authenticated' })}', true);
          update public.decisions set status = 'approved', resolved_by = '${FAISAL}', resolved_at = now() where id = '${r.id}';
          commit;`);
      } catch (e) {
        direct = String(e.message);
        await sql('rollback').catch(() => {});
      }
      expect(/own buttons/.test(direct), `a straight update: ${direct || 'no error'}`);
      const [{ n }] = await sql(`select count(*)::int n from public.tasks where title = '${q(t.title)}'`);
      expect(n === 1 && (await asks(t.id))[0].status === 'pending' && (await row(t.id)).owner_id === ABDULLAH, `after the generic paths: ${n} tasks, ${(await asks(t.id))[0].status}`);
      // the task moved meanwhile (Ahmed gave it to Saad): the request closes, his old «آخذها» changes nothing
      const moved = await rpc('edit_task', { p_task: t.id, patch: { owner_id: SAAD } }, jwt);
      expect(moved?.result === 'ok', `the move: ${JSON.stringify(moved)}`);
      const [d] = await asks(t.id);
      expect(d.status === 'expired' && d.details?.answer === 'stale', `the request after the move: ${JSON.stringify(d)}`);
      const late = await answer(r.id, 'take');
      expect(late?.result === 'already' && (await row(t.id)).owner_id === SAAD, `an old «آخذها»: ${JSON.stringify(late)}`);
      return `${notHim.slice(0, 40)} · ${direct.slice(0, 40)}`;
    });
  } finally {
    await sql(`update public.profiles set tester = ${hadTester ? 'true' : 'false'} where id = '${ABDULLAH}'`);
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list}); delete from public.followups where task_id in (${list});
        delete from public.decisions where task_id in (${list}); delete from public.tasks where id in (${list})`);
    }
  }
}
