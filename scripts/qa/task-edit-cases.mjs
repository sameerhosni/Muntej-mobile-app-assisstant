// Owner, 7 Dec 2026 (option A of the picture): «✏️ عدّل المهمة» on the task page. The giver (or above the doer, or an
// admin) edits title, description, date, priority, done-when, proof, owner and helper through ONE path (edit_task, the
// chat's own): the follow-ups move, the doer gets one line saying exactly what changed (before → after), the editor gets
// nothing (R34), it is logged with undo, and undo puts it back. The doer can't edit (his status, proof and «more time»
// still work); nothing changes while it waits for review or once closed. A new owner gets the task and the plan, the old
// one is told, the late-task card for the old date closes. Judged in the database; every date is made from now (R190);
// every check cleans up after itself (R146).

export async function taskEditCases({ check, expect, sql, rpc, insert, jwt, jwtFor, ids }) {
  const { QA_ACCOUNT, QA_BOSS } = ids;
  const FAISAL = 'a0000000-0000-4000-b000-000000000011';
  const SAAD = 'a0000000-0000-4000-b000-000000000015';
  const q = (s) => String(s).replace(/'/g, "''");
  const inDays = (d, h = 14) => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + d * 86_400_000 + (h - 14) * 3_600_000).toISOString();
  const made = [];
  /** an open task Faisal does for Ahmed, with one reminder planned before its date */
  const task = async (title, extra = {}) => {
    const set = { title, owner_id: FAISAL, assigner_id: QA_BOSS, status: 'in_progress', due_at: inDays(2), priority: 'medium', ...extra };
    const cols = Object.keys(set);
    const vals = cols.map((c) => (set[c] === null ? 'null' : `'${q(set[c])}'`));
    const [t] = await sql(`insert into public.tasks (${cols.join(', ')}, created_at) values (${vals.join(', ')}, now() - interval '1 hour') returning id, title, due_at`);
    made.push(t.id);
    if (set.due_at) await sql(`insert into public.followups (task_id, recipient_id, scheduled_at, channel, message, status) values ('${t.id}', '${set.owner_id ?? FAISAL}', now() + interval '1 day', 'in_app', 'QA check-in', 'scheduled')`);
    return t;
  };
  const row = async (id) => (await sql(`select title, description, due_at, priority, proof_required, owner_id, helper_id, status from public.tasks where id = '${id}'`))[0];
  const lines = async (id) => sql(`select profile_id, kind, title_ar, body_ar, dedupe_key, whatsapp_status from public.alerts where task_id = '${id}' and kind = 'changed_for_you' order by created_at`);
  let faisalJwt = null;
  const asFaisal = async () => (faisalJwt ??= await jwtFor(FAISAL, QA_ACCOUNT));
  const edit = (id, patch, as = jwt) => rpc('edit_task', { p_task: id, patch }, as);

  try {
    await check('edit', 'Edit: the giver moves the date and renames it → one line to the doer, before → after; follow-ups move; undo puts it back', async () => {
      const t = await task(`QA تقرير الربع ${Date.now() % 100000}`);
      const before = await row(t.id);
      const newTitle = `${t.title} النهائي`;
      const r = await edit(t.id, { title: newTitle, due_at: inDays(5, 12), from: 'screen', base: { title: before.title, due_at: before.due_at } });
      expect(r?.result === 'ok' && r.log_id, `edit_task said ${JSON.stringify(r)}`);
      const now = await row(t.id);
      expect(now.title === newTitle && Date.parse(now.due_at) === Date.parse(inDays(5, 12)), `the task: ${JSON.stringify(now)}`);
      // one line to the doer, naming both changes with their old and new values
      const got = await lines(t.id);
      expect(got.length === 1 && got[0].profile_id === FAISAL, `lines: ${JSON.stringify(got)}`);
      const said = `${got[0].title_ar} ${got[0].body_ar}`;
      expect(/^✏️ أحمد/.test(got[0].title_ar) && /الموعد من .+ إلى /.test(said) && said.includes(before.title) && said.includes(newTitle), `the line: «${said}»`);
      expect(!/عدّلت "/.test(said), 'still the vague «عدّلت "X"» line');
      // the reminder moved inside the new window, and the deliverable is collected on the new date
      const [{ due_step }] = await sql(`select count(*)::int due_step from public.followups where task_id = '${t.id}' and status = 'scheduled' and scheduled_at = '${now.due_at}'`);
      expect(due_step === 1, 'no follow-up on the new due date');
      // logged, undoable, with what it was
      const [log] = await sql(`select undoable, undo_payload, summary_ar from public.activity_log where id = '${r.log_id}'`);
      expect(log?.undoable && log.undo_payload?.previous?.title === before.title && log.undo_payload?.after?.title === newTitle, `the log: ${JSON.stringify(log)}`);
      // undo: back as it was; the doer's line, if still waiting, is taken back (else one line saying the way back)
      await rpc('undo_task_changes', { p_log: r.log_id }, jwt);
      const back = await row(t.id);
      expect(back.title === before.title && Date.parse(back.due_at) === Date.parse(before.due_at), `after undo: ${JSON.stringify(back)}`);
      const [{ undone }] = await sql(`select (undone_at is not null) undone from public.activity_log where id = '${r.log_id}'`);
      expect(undone, 'the edit is not marked undone');
      return said;
    });

    await check('edit', 'Edit: the editor gets no alert for his own edit', async () => {
      const t = await task(`QA بدون تنبيه لي ${Date.now() % 100000}`);
      await edit(t.id, { priority: 'high' });
      const [{ mine }] = await sql(`select count(*)::int mine from public.alerts a join public.profiles p on p.id = a.profile_id
        where a.task_id = '${t.id}' and p.user_id = (select user_id from public.profiles where id = '${QA_BOSS}')`);
      expect(mine === 0, `${mine} alert(s) to the editor`);
      const got = await lines(t.id);
      expect(got.length === 1 && /أولوية .+ من عادية إلى عالية/.test(got[0].title_ar), `the doer's line: ${JSON.stringify(got)}`);
      return got[0].title_ar;
    });

    await check('edit', 'Edit: the doer can’t change the title or the date himself; his status, proof and «more time» still work', async () => {
      const t = await task(`QA ما يعدّلها اللي يسويها ${Date.now() % 100000}`);
      const fj = await asFaisal();
      const before = await row(t.id);
      // straight to the table, as the app would (his own row-level rules, his login)
      // (his login is read first, as the server: under «authenticated» with no claims yet, row-level rules hide his
      // profile, the claims came out empty, the update matched nothing and the check saw «no error» — 8 Dec 2026)
      const [{ uid }] = await sql(`select user_id uid from public.profiles where id = '${FAISAL}'`);
      expect(uid, 'Faisal has no login');
      let refused = '';
      try {
        await sql(`begin;
          set local role authenticated;
          select set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, role: 'authenticated' })}', true);
          update public.tasks set title = 'QA hacked', due_at = '${inDays(9)}' where id = '${t.id}';
          commit;`);
      } catch (e) {
        refused = String(e.message);
        await sql('rollback').catch(() => {});
      }
      expect(/Only whoever gave/.test(refused), `the table let the doer: ${refused || 'no error'}`);
      // and through the chat's path and the edit path
      for (const fn of ['update_task_from_chat', 'edit_task']) {
        let err = '';
        try {
          await rpc(fn, { p_task: t.id, patch: { title: 'QA hacked', due_at: inDays(9) } }, fj);
        } catch (e) {
          err = String(e.message);
        }
        expect(/Only whoever gave/.test(err), `${fn} let the doer: ${err || 'no error'}`);
      }
      const after = await row(t.id);
      expect(after.title === before.title && Date.parse(after.due_at) === Date.parse(before.due_at), `the doer changed it: ${JSON.stringify(after)}`);
      // what he may still do
      const st = await rpc('set_task_status', { p_task: t.id, p_status: 'blocked', p_note: null, p_log: true }, fj);
      expect(st === 'blocked', `status: ${JSON.stringify(st)}`);
      await insert('evidence', { task_id: t.id, type: 'link', url: 'https://example.com/qa-edit', title: 'QA proof', uploaded_by: FAISAL }, fj);
      const [{ proofs }] = await sql(`select count(*)::int proofs from public.evidence where task_id = '${t.id}'`);
      expect(proofs === 1, 'his proof was not saved');
      const more = await rpc('request_more_time', { p_task: t.id, p_new_due: inDays(6), p_reason: 'QA' }, fj);
      const [{ asks }] = await sql(`select count(*)::int asks from public.decisions where task_id = '${t.id}' and status = 'pending'`);
      expect(asks === 1, `«more time» didn't reach the giver (${JSON.stringify(more)})`);
      return refused.slice(0, 80);
    });

    await check('edit', 'Edit: nothing changes while it waits for review or once it’s closed', async () => {
      const out = [];
      for (const status of ['submitted', 'done', 'cancelled']) {
        const t = await task(`QA مقفلة ${status} ${Date.now() % 100000}`, { status });
        let err = '';
        try {
          await edit(t.id, { title: 'QA changed', due_at: inDays(8) });
        } catch (e) {
          err = String(e.message);
        }
        const now = await row(t.id);
        expect(/can.t be changed now/.test(err) && now.title === t.title, `${status}: ${err || 'saved'} · «${now.title}»`);
        // and on the page: no «✏️ عدّل المهمة»
        const mine = await rpc('can_edit_task', { p_task: t.id }, jwt);
        expect(mine === false, `${status}: the page still offers the edit`);
        // «من → إلى» on the page (bulk_update_tasks, one task): refused, the owner stays, and the refusal is one the app
        // turns into its own words (FromTo: «ما تتعدّل وهي تنتظر المراجعة أو مقفلة»), never shown raw (R7)
        const moved = await rpc('bulk_update_tasks', { p_ids: [t.id], p_change: { kind: 'owner', owner_id: SAAD } }, jwt);
        expect((await row(t.id)).owner_id === FAISAL, `${status}: «من → إلى» moved it`);
        expect(/can.t be changed now/.test(moved?.failed?.[0]?.error ?? ''), `${status}: the move's refusal: ${JSON.stringify(moved?.failed)}`);
        out.push(status);
      }
      return out.join(', ');
    });

    await check('edit', 'Edit: a new owner gets the task and its plan, the old one is told, the late-task card for the old date closes', async () => {
      const t = await task(`QA عرض السعر ${Date.now() % 100000}`, { due_at: inDays(-3) });
      // the late-task card waiting for the giver, about this date and this doer
      const [card] = await sql(`insert into public.decisions (task_id, manager_id, requested_by, type, status, title, details)
        select id, '${QA_BOSS}', '${FAISAL}', 'delay_risk', 'pending', 'QA late', jsonb_build_object('escalation', jsonb_build_object('due_at', due_at, 'owner_id', owner_id, 'level', 1))
          from public.tasks where id = '${t.id}' returning id`);
      const newDue = inDays(4);
      const r = await edit(t.id, { owner_id: SAAD, due_at: newDue, from: 'screen' });
      expect(r?.result === 'ok', `edit_task said ${JSON.stringify(r)}`);
      const now = await row(t.id);
      expect(now.owner_id === SAAD && now.status === 'assigned', `owner ${now.owner_id}, status ${now.status}`);
      const plan = await sql(`select recipient_id, scheduled_at from public.followups where task_id = '${t.id}' and status = 'scheduled'`);
      expect(plan.length >= 1 && plan.every((f) => f.recipient_id === SAAD) && plan.some((f) => Date.parse(f.scheduled_at) === Date.parse(newDue)), `the plan: ${JSON.stringify(plan)}`);
      const got = await lines(t.id);
      const toSaad = got.find((a) => a.profile_id === SAAD);
      const toFaisal = got.find((a) => a.profile_id === FAISAL);
      expect(toSaad && /عطاك/.test(toSaad.title_ar), `the new owner: ${JSON.stringify(got)}`);
      expect(toFaisal && /نقل .+ لـ/.test(toFaisal.title_ar) && /ما عادت مطلوبة منك/.test(toFaisal.body_ar), `the old owner: ${JSON.stringify(got)}`);
      const [d] = await sql(`select status from public.decisions where id = '${card.id}'`);
      expect(d.status === 'expired', `the late-task card is ${d.status}`);
      return `${toSaad.title_ar} · ${toFaisal.title_ar}`;
    });

    await check('edit', 'Edit: the description and the proof are saved, and the doer’s line names them', async () => {
      const t = await task(`QA وصف وإثبات ${Date.now() % 100000}`);
      const r = await edit(t.id, { description: 'أرقام المبيعات مع المقارنة بالربع اللي قبله', proof_required: 'file', from: 'screen' });
      expect(r?.result === 'ok', `edit_task said ${JSON.stringify(r)}`);
      const now = await row(t.id);
      expect(now.description === 'أرقام المبيعات مع المقارنة بالربع اللي قبله' && now.proof_required === 'file', `the task: ${JSON.stringify(now)}`);
      const got = await lines(t.id);
      const said = `${got[0]?.title_ar} ${got[0]?.body_ar}`;
      expect(got.length === 1 && /الوصف/.test(said) && /الإثبات من ما يحتاج إلى ملف/.test(said), `the line: «${said}»`);
      // the same values again change nothing, and nobody hears about it
      const again = await edit(t.id, { description: 'أرقام المبيعات مع المقارنة بالربع اللي قبله', proof_required: 'file' });
      expect(again?.result === 'same' && (await lines(t.id)).length === 1, `again: ${JSON.stringify(again)}`);
      return said;
    });
  } finally {
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list}); delete from public.followups where task_id in (${list});
        delete from public.decisions where task_id in (${list}); delete from public.evidence where task_id in (${list});
        delete from public.tasks where id in (${list})`);
    }
  }
}
