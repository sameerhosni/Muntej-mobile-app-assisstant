// Owner, 4 Dec 2026 (backlog 3.00n, option B): «✓ يبان إنها خلصت». A later message that shows a task finished never
// closes it on a guess: one note on the task with the words (who, where, when) asks «قفّلها ✓» / «لا، باقية»; a task that
// needs proof goes for review with the message attached; the giver hears it; «لا، باقية» never comes back; the same-thread
// «تم» raises a note instead of closing; an already-done find is shown (not hidden) with «سجّلها خلصت ✓».
// Judged in the database. Every message is dated from now (R190); every check cleans up after itself (R146).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

export async function doneEvidenceCases({ check, expect, fn, sql, rpc, get, jwt, jwtFor, ids }) {
  const { QA_ACCOUNT, QA_BOSS } = ids;
  const FAISAL = 'a0000000-0000-4000-b000-000000000011';
  const NOURA = 'a0000000-0000-4000-b000-000000000013';
  const at = (minAgo) => new Date(Date.now() - minAgo * 60_000).toISOString().slice(0, 19) + 'Z';
  const q = (s) => String(s).replace(/'/g, "''");
  const [{ boss_name: BOSS_NAME, faisal_name: FAISAL_NAME }] = await sql(
    `select (select full_name from public.profiles where id = '${QA_BOSS}') boss_name, (select full_name from public.profiles where id = '${FAISAL}') faisal_name`,
  );
  const made = [];
  /** an open task Faisal does for Ahmed (created an hour ago, before any message about it) */
  const task = async (title, extra = {}) => {
    const set = { title, owner_id: FAISAL, assigner_id: QA_BOSS, status: 'in_progress', ...extra };
    const cols = Object.keys(set);
    const vals = cols.map((c) => (typeof set[c] === 'boolean' ? String(set[c]) : `'${q(set[c])}'`));
    const [t] = await sql(`insert into public.tasks (${cols.join(', ')}, created_at) values (${vals.join(', ')}, now() - interval '1 hour') returning id, title`);
    made.push(t.id);
    return t;
  };
  /** a note as the giver's mailbox finds it (the giver is a tester; the doer may not be) */
  const raise = async (taskId, quote, key = randomUUID(), source = 'gmail') =>
    (await sql(`select public.raise_done_evidence('${taskId}', '${QA_BOSS}', '${source}', '${q(quote)}', '${q(FAISAL_NAME)}', now() - interval '20 minutes', null, 'qa:${key}') id`))[0].id;
  const note = async (taskId) => (await sql(`select * from public.done_evidence where task_id = '${taskId}' order by created_at desc limit 1`))[0];
  const status = async (taskId) => (await sql(`select status from public.tasks where id = '${taskId}'`))[0]?.status;
  let faisalJwt = null;
  const asFaisal = async () => (faisalJwt ??= await jwtFor(FAISAL, QA_ACCOUNT));

  // a temporary Google connection of the QA manager's (mail read as from his own mailbox)
  const [conn] = await sql(`insert into public.connections (profile_id, provider, account_label, import_on) values ('${QA_BOSS}', 'google', 'qa-manager@qa.muntej.test', false) returning id`);
  const via = async (text, sender, subject, source, conversation = null, received_at = undefined) =>
    fn('intake', { action: 'ingest', text: `${text}\n\n[qa ${Date.now()}]`, sender, subject, source, connection_id: conn.id, conversation, received_at }, jwt);

  try {
    await check('evidence', 'A later email «أرسلته» raises one note on the task, and its alert names the task', async () => {
      const t = await task(`QA إرسال عرض السعر لشركة الراجحي ${Date.now() % 100000}`);
      const mail = [
        `From: ${FAISAL_NAME} <qa-faisal@qa.muntej.test>`,
        `To: ${BOSS_NAME} <qa-manager@qa.muntej.test>`,
        `Date: ${at(5)}`,
        '',
        'هلا أحمد، عرض السعر لشركة الراجحي أرسلته لهم اليوم الصبح.',
      ].join('\n');
      await via(mail, FAISAL_NAME, 'عرض السعر - الراجحي', 'gmail');
      const notes = await sql(`select id, state, quote, source from public.done_evidence where task_id = '${t.id}'`);
      expect(notes.length === 1 && notes[0].state === 'open', `notes: ${JSON.stringify(notes)}`);
      expect(/أرسلته/.test(notes[0].quote), `the quote is not the reply's words: «${notes[0].quote}»`);
      expect((await status(t.id)) === 'in_progress', 'the task changed by itself');
      const alerts = await sql(`select profile_id, title_ar, body_ar from public.alerts where task_id = '${t.id}' and kind = 'done_evidence'`);
      const toDoer = alerts.find((a) => a.profile_id === FAISAL);
      expect(toDoer && toDoer.title_ar.includes(t.title) && /نقفّلها/.test(toDoer.body_ar), `the doer's alert: ${JSON.stringify(alerts)}`);
      // another message about it while the note is open: still one note
      await via(mail.replace('اليوم الصبح', 'قبل شوي، وأكدوا الاستلام'), FAISAL_NAME, 'Re: عرض السعر - الراجحي', 'gmail');
      const [{ n }] = await sql(`select count(*)::int n from public.done_evidence where task_id = '${t.id}' and state = 'open'`);
      expect(n === 1, `${n} open notes on one task`);
      // it waits in «يحتاجك» for the doer (one list, one number — R139)
      const [{ w }] = await sql(`select count(*)::int w from public.needs_you_items('${FAISAL}') where kind = 'evidence' and task_id = '${t.id}'`);
      expect(w === 1, 'not in «يحتاجك»');
      return `«${notes[0].quote}» · ${toDoer.title_ar}`;
    });

    await check('evidence', '«قفّلها» on a task Faisal does for Ahmed goes to Ahmed’s review with the words', async () => {
      const t = await task(`QA تجهيز عقد الصيانة ${Date.now() % 100000}`);
      const id = await raise(t.id, 'العقد جاهز وأرسلته لهم');
      expect(id, 'no note raised');
      const r = await rpc('answer_done_evidence', { p_note: id, p_answer: 'close' }, await asFaisal());
      expect(r?.result === 'submitted', `result ${JSON.stringify(r)}`);
      expect((await status(t.id)) === 'submitted', `task ${await status(t.id)}`);
      const [rv] = await sql(`select reviewer_id, submission_note from public.reviews where task_id = '${t.id}' and decision is null`);
      expect(rv?.reviewer_id === QA_BOSS && /العقد جاهز وأرسلته لهم/.test(rv.submission_note ?? ''), `review: ${JSON.stringify(rv)}`);
      // one review line for Ahmed, carrying the words (reviews_notify's own; never a second one — R34)
      const subs = await sql(`select title_ar, body_ar from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and kind = 'new_submission'`);
      const al = subs[0];
      expect(subs.length === 1, `${subs.length} review lines for Ahmed`);
      expect(al && /العقد جاهز وأرسلته لهم/.test(al.body_ar) && al.title_ar.includes(t.title), `Ahmed's line: ${JSON.stringify(al)}`);
      expect((await note(t.id)).state === 'review', 'the note is still open');
      // the doer's own tap: no alert to himself (R34)
      const [{ self }] = await sql(`select count(*)::int self from public.alerts where task_id = '${t.id}' and profile_id = '${FAISAL}' and dedupe_key like 'closed_by_reply:%'`);
      expect(self === 0, 'he was told about his own tap');
      return al.title_ar;
    });

    await check('evidence', 'A task that needs proof never closes from the note: the reply is attached and it goes for review', async () => {
      const t = await task(`QA صورة التركيب ${Date.now() % 100000}`, { proof_required: 'image', closes_itself: true });
      const id = await raise(t.id, 'ركبناه وخلصنا');
      const r = await rpc('answer_done_evidence', { p_note: id, p_answer: 'close' }, await asFaisal());
      expect(r?.result === 'submitted', `a proof-needed task became «${r?.result}» (closes_itself was on)`);
      const [ev] = await sql(`select type, title from public.evidence where task_id = '${t.id}'`);
      expect(ev?.type === 'link' && /ركبناه وخلصنا/.test(ev.title ?? ''), `the reply isn't attached as proof: ${JSON.stringify(ev)}`);
      // Muntej's own close (3 arguments, the calendar reader's call) follows the same gate
      const u = await task(`QA ملف العقد ${Date.now() % 100000}`, { proof_required: 'file', closes_itself: true });
      const [{ r2 }] = await sql(`select public.close_by_reply('${u.id}', '${FAISAL}', 'qa: Muntej sent the invite') r2`);
      expect(r2 === 'submitted' && (await status(u.id)) === 'submitted', `Muntej's own close made it «${r2}»`);
      return 'review, with the message as its proof';
    });

    await check('evidence', '«لا، باقية» keeps it open, and the same message never raises it again', async () => {
      const t = await task(`QA تحديث قائمة الأسعار ${Date.now() % 100000}`);
      const key = randomUUID();
      const id = await raise(t.id, 'حدثت القائمة', key);
      const r = await rpc('answer_done_evidence', { p_note: id, p_answer: 'keep' }, await asFaisal());
      expect(r?.result === 'kept', `result ${JSON.stringify(r)}`);
      expect((await status(t.id)) === 'in_progress', 'the task moved');
      expect((await note(t.id)).state === 'rejected', 'not marked rejected');
      const again = await raise(t.id, 'حدثت القائمة', key);
      expect(!again, 'the same message raised it again');
      const [{ w }] = await sql(`select count(*)::int w from public.needs_you_items('${FAISAL}') where kind = 'evidence' and task_id = '${t.id}'`);
      expect(w === 0, 'still in «يحتاجك»');
      const [{ l }] = await sql(`select count(*)::int l from public.activity_log where task_id = '${t.id}' and action = 'evidence_rejected' and reason = 'حدثت القائمة'`);
      expect(l === 1, 'not logged with the words');
      // an old button checks again and says what really happened (R133)
      const old = await rpc('answer_done_evidence', { p_note: id, p_answer: 'close' }, await asFaisal());
      expect(old?.result === 'rejected' && (await status(t.id)) === 'in_progress', `an old tap acted: ${JSON.stringify(old)}`);
      return 'kept, and never asked again';
    });

    await check('evidence', 'Someone not on the task can’t read or answer its note', async () => {
      const t = await task(`QA خاص ${Date.now() % 100000}`);
      const id = await raise(t.id, 'سلمته');
      const noura = await jwtFor(NOURA, QA_ACCOUNT);
      const rows = await get(`done_evidence?select=id&id=eq.${id}`, noura);
      expect(Array.isArray(rows) && rows.length === 0, `she reads it: ${JSON.stringify(rows)}`);
      const r = await rpc('answer_done_evidence', { p_note: id, p_answer: 'close' }, noura);
      expect(r?.result === 'not_yours' && (await status(t.id)) === 'in_progress', `she closed it: ${JSON.stringify(r)}`);
      return 'refused';
    });

    await check('evidence', 'The giver hears a close with the words, and an undo brings it back and tells him', async () => {
      const t = await task(`QA إرسال الفاتورة ${Date.now() % 100000}`, { closes_itself: true });
      const id = await raise(t.id, 'أرسلت الفاتورة للعميل');
      const r = await rpc('answer_done_evidence', { p_note: id, p_answer: 'close' }, await asFaisal());
      expect(r?.result === 'done' && r.log_id, `result ${JSON.stringify(r)}`);
      expect((await status(t.id)) === 'done', 'not closed');
      const giver = await sql(`select title_ar from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and dedupe_key = 'closed_by_reply:${r.log_id}:giver'`);
      expect(giver.length === 1 && giver[0].title_ar.includes('قفّل') && /أرسلت الفاتورة للعميل/.test(giver[0].title_ar), `Ahmed's line: ${JSON.stringify(giver)}`);
      // the doer's «تراجع» (7 days for a reply close)
      await rpc('undo_task_changes', { p_log: r.log_id }, await asFaisal());
      expect((await status(t.id)) === 'in_progress', `after undo: ${await status(t.id)}`);
      expect((await note(t.id)).state === 'undone', 'the note still says closed');
      const back = await sql(`select title_ar from public.alerts where task_id = '${t.id}' and profile_id = '${QA_BOSS}' and dedupe_key = 'closed_by_reply_undone:${r.log_id}'`);
      expect(back.length === 1 && /رجعت مفتوحة/.test(back[0].title_ar), 'Ahmed was not told it came back');
      return giver[0].title_ar;
    });

    await check('evidence', 'The same-thread «تم» raises a note and does not close (option B)', async () => {
      const head = `Google Chat · Direct message between: ${BOSS_NAME}, ${FAISAL_NAME} (qa ${Date.now()})`;
      const space = `gchat:spaces/qa-ev-${Date.now()}`;
      const first = await via([head, `[${at(30)}] ${FAISAL_NAME}: ممكن تراجع لي عقد شركة الريان وترسل ملاحظاتك؟`].join('\n'), FAISAL_NAME, 'Direct message', 'google_chat', space);
      const i = (first.suggestions ?? []).findIndex((x) => x.owner_id === QA_BOSS && x.state === 'new');
      expect(i >= 0, `the ask wasn't yours: ${(first.suggestions ?? []).map((x) => `${x.title}/${x.state}`).join(' · ') || 'nothing'}`);
      // added as his task, then he answers in the same space
      const added = await fn('intake', { action: 'accept', id: first.id, index: i }, jwt);
      const taskId = added.suggestions[i].task_id;
      made.push(taskId);
      await via([head, `[${at(10)}] ${BOSS_NAME}: راجعته وأرسلت لك الملاحظات على الإيميل ✅`].join('\n'), BOSS_NAME, 'Direct message', 'google_chat', space);
      const st = await status(taskId);
      expect(st !== 'done' && st !== 'submitted', `closed by itself: ${st}`);
      const n = await note(taskId);
      expect(n?.state === 'open' && /راجعته|أرسلت/.test(n.quote), `no note with the words: ${JSON.stringify(n)}`);
      return `«${n.quote}», still ${st}`;
    });

    await check('evidence', 'A found task that is already done is shown with the note, not hidden', async () => {
      const chat = [
        `Google Chat · Direct message between: ${BOSS_NAME}, ${FAISAL_NAME} (qa ${Date.now()})`,
        `[${at(90)}] ${FAISAL_NAME}: أحمد، ممكن ترسل لي اتفاقية السرية موقعة؟`,
        `[${at(60)}] ${BOSS_NAME}: أرسلتها لك الحين على الإيميل موقعة ✅`,
        `[${at(55)}] ${FAISAL_NAME}: وصلت، شكراً`,
      ].join('\n');
      const item = await via(chat, FAISAL_NAME, 'Direct message', 'google_chat');
      const all = item.suggestions ?? [];
      const shown = all.filter((x) => x.looks_done?.quote);
      expect(shown.length >= 1, `nothing shown with a note: ${all.map((x) => `${x.title}/${x.state}/${x.filtered_reason ?? ''}`).join(' · ') || 'nothing read'}`);
      expect(shown.every((x) => x.state === 'new' && !x.task_id), 'added by itself');
      expect(!all.some((x) => x.state === 'filtered' && x.filtered_reason === 'already_done'), 'an already-done one was still hidden');
      return `«${shown[0].looks_done.quote}»`;
    });

    await check('evidence', '«سجّلها خلصت ✓» adds it as done, logged with the words', async () => {
      const sug = {
        title: `QA توقيع الاتفاقية ${Date.now() % 100000}`,
        owner_id: FAISAL, due_at: null, priority: 'medium', definition_of_done: null, estimate_hours: null, confidence: 0.9,
        quote: 'ممكن توقع الاتفاقية؟', duplicate_of: null, state: 'new', task_id: null, proof_required: 'image',
        looks_done: { quote: 'وقعتها ورجعتها', by: FAISAL_NAME, at: at(15), source: 'gmail' },
      };
      // Faisal's own find (not a tester): the button is his too (not behind found_task_choices)
      const [it] = await sql(`insert into public.incoming_items (owner_id, source, external_id, sender, subject, body, summary, received_at, status, suggestions)
        values ('${FAISAL}', 'paste', 'qa-ev-${randomUUID()}', 'QA', 'QA', 'qa', 'qa', now(), 'new', '${q(JSON.stringify([sug]))}'::jsonb) returning id`);
      try {
        const saved = await fn('intake', { action: 'done_before', id: it.id, index: 0 }, await asFaisal());
        const s = saved.suggestions[0];
        expect(s.state === 'accepted' && s.done_before && s.task_id, `not recorded: ${JSON.stringify(s).slice(0, 200)}`);
        made.push(s.task_id);
        const st = await status(s.task_id);
        // it asked for a photo and Faisal has Ahmed above him: the requirement stays, the words are its proof, and it
        // goes for review (reviewer, 4 Dec 2026: never cleared and closed)
        expect(st === 'submitted', `the task is «${st}»`);
        const [pr] = await sql(`select t.proof_required, (select count(*)::int from public.evidence e where e.task_id = t.id and e.title like '%وقعتها ورجعتها%') ev from public.tasks t where t.id = '${s.task_id}'`);
        expect(pr?.proof_required === 'image' && pr.ev === 1, `proof: ${JSON.stringify(pr)}`);
        const [log] = await sql(`select reason from public.activity_log where task_id = '${s.task_id}' and action = 'task_done_before'`);
        expect(/وقعتها ورجعتها/.test(log?.reason ?? ''), `logged without the words: ${log?.reason}`);
        return `added as ${st}`;
      } finally {
        await sql(`delete from public.incoming_items where id = '${it.id}'`);
      }
    });

    await check('evidence', 'Chat «وش لقيت؟» quotes the email; «وين وصلت المهمة؟» goes to Saree3', async () => {
      const t = await task(`QA تجديد الرخصة ${Date.now() % 100000}`);
      await raise(t.id, 'جددت الرخصة وأرسلت الإيصال');
      const chatId = randomUUID();
      await sql(`insert into public.chats (id, profile_id) values ('${chatId}', '${QA_BOSS}') on conflict do nothing`);
      try {
        const r = await fn('muntej-chat', { message: 'وش لقيت؟', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        const bot = r.messages?.at(-1);
        expect(/جددت الرخصة وأرسلت الإيصال/.test(bot?.content ?? '') && /الإيميل/.test(bot?.content ?? '') && bot?.content.includes(t.title), `reply «${bot?.content}»`);
        // a nearby question is not this one (R111)
        const r2 = await fn('muntej-chat', { message: 'وين وصلت المهمة؟', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        expect(!r2.messages?.at(-1)?.payload?.evidence_ids, 'a progress question got the evidence list');
        // a bare «وين؟» right after an ordinary answer is Saree3's, not the note's (reviewer, 4 Dec 2026, R111)
        const r3 = await fn('muntej-chat', { message: 'وين؟', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        expect(!r3.messages?.at(-1)?.payload?.evidence_ids, '«وين؟» after a normal reply got the evidence list');
        // …and right after the note's list, it is the note's
        await fn('muntej-chat', { message: 'وش الدليل؟', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        const r4 = await fn('muntej-chat', { message: 'وين؟', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        expect(!!r4.messages?.at(-1)?.payload?.evidence_ids, '«وين؟» right after the note list went elsewhere');
        return bot.content.split('\n')[1];
      } finally {
        await sql(`delete from public.chat_messages where chat_id = '${chatId}'; delete from public.chats where id = '${chatId}'`);
      }
    });

    // Outlook mail goes through the same reader as Gmail (the sync job's path; here as a fixture through intake)
    await check('evidence', 'An Outlook reply «سلّمته» raises the note like Gmail does', async () => {
      const t = await task(`QA تسليم تقرير الربع الثالث ${Date.now() % 100000}`);
      const mail = [
        `From: ${FAISAL_NAME} <qa-faisal@qa.muntej.test>`,
        `To: ${BOSS_NAME} <qa-manager@qa.muntej.test>`,
        `Date: ${at(8)}`,
        '',
        'أحمد، تقرير الربع الثالث سلّمته للمالية قبل ساعة.',
      ].join('\n');
      await via(mail, FAISAL_NAME, 'تقرير الربع الثالث', 'outlook', null, at(8));
      const n = await note(t.id);
      expect(n?.state === 'open' && n.source === 'outlook' && /سلّمته|سلمته/.test(n.quote), `no Outlook note: ${JSON.stringify(n)}`);
      expect((await status(t.id)) === 'in_progress', 'the task changed by itself');
      return `«${n.quote}» · ${n.source}`;
    });

    // a calendar meeting that ended: the task to hold it gets a note with the event, never closed by itself
    await check('evidence', 'A calendar meeting that took place raises the note on «اجتماع مع …», with the event as the quote', async () => {
      const tag = Date.now() % 100000;
      const t = await task(`QA اجتماع مع شركة الريان ${tag}`);
      const meeting = [
        `Meeting: اجتماع مع شركة الريان ${tag}`,
        `Organiser: ${BOSS_NAME}`,
        `Invited: ${FAISAL_NAME}`,
        '',
        'Notes:',
        'ناقشنا عرض السعر وجدول التوريد مع فريق الريان، واتفقنا نكمل التفاصيل بالإيميل الأسبوع الجاي.',
      ].join('\n');
      await via(meeting, BOSS_NAME, `اجتماع مع شركة الريان ${tag}`, 'calendar', null, at(30));
      const n = await note(t.id);
      expect(n?.state === 'open' && n.source === 'calendar' && n.quote.includes(`اجتماع مع شركة الريان ${tag}`), `no meeting note: ${JSON.stringify(n)}`);
      expect((await status(t.id)) === 'in_progress', 'the task closed by itself');
      // an upcoming meeting (its «Starts:» line) is not one that took place
      const u = await task(`QA اجتماع مع شركة الأفق ${tag}`);
      await via(
        [`Meeting: اجتماع مع شركة الأفق ${tag}`, `Organiser: ${BOSS_NAME}`, `Starts: ${new Date(Date.now() + 86_400_000).toISOString()}`, '', 'Upcoming meeting.', '', 'جدول الأعمال: مراجعة العقد والأسعار وخطة التوريد للربع القادم مع فريق الأفق.'].join('\n'),
        BOSS_NAME,
        `اجتماع مع شركة الأفق ${tag}`,
        'calendar',
      );
      expect(!(await note(u.id)), 'an upcoming meeting raised a note');
      return n.quote;
    });

    // the user's own words in the Saree3 chat: one outcome, never both (the model's status change, or the note)
    await check('evidence', 'Saying «أرسلت تقرير المبيعات الشهري لخالد» in the chat raises the note once, never on top of a status change', async () => {
      const t = await task(`QA تقرير المبيعات الشهري ${Date.now() % 100000}`, { owner_id: QA_BOSS, assigner_id: QA_BOSS });
      const chatId = randomUUID();
      await sql(`insert into public.chats (id, profile_id) values ('${chatId}', '${QA_BOSS}') on conflict do nothing`);
      try {
        const r = await fn('muntej-chat', { message: 'أرسلت تقرير المبيعات الشهري لخالد', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        const st = await status(t.id);
        const notes = await sql(`select state, quote, source from public.done_evidence where task_id = '${t.id}'`);
        const changed = st !== 'in_progress';
        // «أي مهمة تقصد؟» (Saree3 wasn't sure which): the person answers that, no note on top
        const proposed = /أي مهمة تقصد|Which task do you mean/.test(r.messages?.at(-1)?.content ?? '');
        expect(!(changed && notes.length) && !(proposed && notes.length), `doubled up: status ${st}, notes ${JSON.stringify(notes)}`);
        expect(changed || proposed || (notes.length === 1 && notes[0].source === 'chat' && /أرسلت تقرير المبيعات/.test(notes[0].quote)), `neither a change nor a note: «${r.messages?.at(-1)?.content}»`);
        return changed ? `Saree3 changed it (${st}), no note` : proposed ? 'Saree3 asked on a card, no note' : `note «${notes[0].quote}»`;
      } finally {
        await sql(`delete from public.chat_messages where chat_id = '${chatId}'; delete from public.chats where id = '${chatId}'`);
      }
    });

    // reviewer, 4 Dec 2026 (R196): wording found in neither the prompt nor the code; a plan («برفعها بكرة») raises nothing
    await check('evidence', 'Saying «رفعت خطة تدريب الموظفين الجدد على الدرايف» raises the note; «برفع …بكرة» raises nothing', async () => {
      const n = Date.now() % 100000;
      const done = await task(`QA خطة تدريب الموظفين الجدد ${n}`, { owner_id: QA_BOSS, assigner_id: QA_BOSS });
      const plan = await task(`QA جدول مناوبات الصيانة ${n}`, { owner_id: QA_BOSS, assigner_id: QA_BOSS });
      const chatId = randomUUID();
      await sql(`insert into public.chats (id, profile_id) values ('${chatId}', '${QA_BOSS}') on conflict do nothing`);
      try {
        await fn('muntej-chat', { message: 'برفع جدول مناوبات الصيانة بكرة إن شاء الله', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        // a question and a plan about the very task raise nothing (one open note per task: these come first)
        for (const q of ['هل خلصت خطة تدريب الموظفين الجدد؟', 'خلاص بأرسل خطة تدريب الموظفين الجدد بكرة']) {
          await fn('muntej-chat', { message: q, source: 'text', lang: 'ar', chat_id: chatId }, jwt);
          const early = await sql(`select quote from public.done_evidence where task_id = '${done.id}'`);
          expect(!early.length, `«${q}» raised a note: ${JSON.stringify(early)}`);
          expect((await status(done.id)) === 'in_progress', `«${q}» changed the task`);
        }
        const r = await fn('muntej-chat', { message: 'رفعت خطة تدريب الموظفين الجدد على الدرايف', source: 'text', lang: 'ar', chat_id: chatId }, jwt);
        const planNotes = await sql(`select id from public.done_evidence where task_id = '${plan.id}'`);
        expect(!planNotes.length, 'a plan («برفع … بكرة») raised a note');
        const st = await status(done.id);
        const notes = await sql(`select quote, source from public.done_evidence where task_id = '${done.id}'`);
        // Saree3 may close it himself on «رفعت…» (a status change): then no note on top
        expect(st !== 'in_progress' ? !notes.length : notes.length === 1 && /رفعت خطة تدريب/.test(notes[0].quote), `status ${st}, notes ${JSON.stringify(notes)} · «${r.messages?.at(-1)?.content}»`);
        return st !== 'in_progress' ? `Saree3 changed it (${st}), no note` : `note «${notes[0].quote}»`;
      } finally {
        await sql(`delete from public.chat_messages where chat_id = '${chatId}'; delete from public.chats where id = '${chatId}'`);
      }
    });

    // reviewer, 4 Dec 2026 (R162, R135, R1, R7): «قفّلها ✓» then «↩️ تراجع» on WhatsApp act as the seat that tapped, even
    // with the app open on the login's other company; the reply claims «بلّغت» only when someone was told
    await check('evidence', 'WhatsApp «قفّلها ✓» then «↩️ تراجع» work as that seat while the app is open on the other company', async () => {
      const secret = (await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'"))[0]?.s;
      const t = await task(`QA تسليم المخطط ${Date.now() % 100000}`, { closes_itself: true });
      const id = await raise(t.id, 'سلمت المخطط للمقاول');
      const [{ user_id: bossUser, phone: hadPhone, wa: hadWa }] = await sql(`select user_id, phone, wa_last_inbound_at wa from public.profiles where id = '${QA_BOSS}'`);
      const bossPhone = '966500000010';
      await sql(`update public.profiles set phone = '${bossPhone}', wa_last_inbound_at = now() where id = '${QA_BOSS}'`);
      const [session] = await sql(`select account_id, updated_at from public.account_sessions where user_id = '${bossUser}'`);
      const [twin] = await sql(`insert into public.profiles (account_id, full_name, role, status, user_id, phone) values ('c0000000-0000-4000-b000-000000000001', 'QA boss other seat evidence', 'manager', 'active', '${bossUser}', '${bossPhone}') returning id`);
      await sql(`insert into public.account_sessions (user_id, account_id, updated_at) values ('${bossUser}', 'c0000000-0000-4000-b000-000000000001', now()) on conflict (user_id) do update set account_id = excluded.account_id, updated_at = now()`);
      const tap = async (id_) => {
        const out = await fn('whatsapp', { simulate: { from: bossPhone, tap: id_ } }, null, { 'x-cron-secret': secret });
        return out.sent ?? [];
      };
      const textOf = (sent) => sent.map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
      try {
        const sent = await tap(`evc:${id}`);
        const said = textOf(sent);
        expect((await status(t.id)) === 'done', `not closed: ${said.slice(0, 160)}`);
        // he gave it and closed it himself: nobody else was told, so no «وبلّغت» (R1)
        expect(!/بلّغت|is told/.test(said), `claims someone was told: ${said.slice(0, 160)}`);
        const undoId = sent.flatMap((m) => m.interactive?.action?.buttons ?? []).map((b) => b.reply?.id).find((x) => /^c:/.test(x ?? ''));
        expect(undoId, `no «↩️ تراجع»: ${said.slice(0, 160)}`);
        const back = textOf(await tap(undoId));
        expect((await status(t.id)) === 'in_progress', `undo didn't bring it back: ${back.slice(0, 160)}`);
        expect(/رجّعتها مفتوحة|Back open/.test(back) && !/[A-Za-z]{4,} [a-z]+ undo|Nothing to undo|Too late/.test(back), `reply: ${back.slice(0, 160)}`);
        // a second tap on the same old button: plain words, never the server's English (R7)
        const again = textOf(await tap(undoId));
        expect(!/Already undone|Nothing to undo|moved on since|exception/i.test(again), `raw error: ${again.slice(0, 160)}`);
        return back.slice(0, 80);
      } finally {
        if (session) await sql(`update public.account_sessions set account_id = '${session.account_id}', updated_at = '${session.updated_at}' where user_id = '${bossUser}'`);
        else await sql(`delete from public.account_sessions where user_id = '${bossUser}'`);
        await sql(`delete from public.wa_pending where profile_id in ('${QA_BOSS}', '${twin.id}'); delete from public.profiles where id = '${twin.id}'`);
        await sql(`update public.profiles set phone = ${hadPhone ? `'${hadPhone}'` : 'null'}, wa_last_inbound_at = ${hadWa ? `'${hadWa}'` : 'null'} where id = '${QA_BOSS}'`);
      }
    });

    await check('evidence', 'WhatsApp: «قفّلها ✓» and «لا، باقية» have their own ids, and a tap acts as that seat', async () => {
      const src = (p) => readFileSync(new URL(`../../supabase/functions/${p}`, import.meta.url), 'utf8');
      const notify = src('_shared/notify.ts');
      const wa = src('whatsapp/index.ts');
      expect(/id: `evc:\$\{note\}`/.test(notify) && /id: `evk:\$\{note\}`/.test(notify), 'the two buttons share an id (R123)');
      expect(/async function answerEvidence\(/.test(wa) && /answer_done_evidence_as', \{ p_actor: me\.id/.test(wa), 'not as this seat (R162) or not a function declaration (R137)');
      expect(/NO_TEMPLATE_KINDS\.has\(a\.kind\)/.test(notify), 'outside the 24 h window it would send a template (R45: the report names them)');
      return 'evc / evk, as the seat';
    });
  } finally {
    if (made.length) {
      const list = made.filter(Boolean).map((x) => `'${x}'`).join(',');
      await sql(`delete from public.done_evidence where task_id in (${list});
        delete from public.alerts where task_id in (${list});
        delete from public.reviews where task_id in (${list});
        delete from public.evidence where task_id in (${list});
        delete from public.activity_log where task_id in (${list});
        delete from public.followups where task_id in (${list});
        delete from public.tasks where id in (${list})`);
    }
    await sql(`delete from public.incoming_items where connection_id = '${conn.id}'`);
    await sql(`delete from public.connections where id = '${conn.id}'`);
  }
}
