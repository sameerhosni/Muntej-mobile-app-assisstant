// Google Calendar both ways (backlog 3.00f, owner-approved picture «الخيار أ», 4 Dec 2026), judged in the database.
// The QA manager gets a Google connection whose cursor has qa_fake = true: in the QA company only, the server never calls
// Google: busy times come from cursor.qa_busy, the granted scope from cursor.qa_scope, the events it reads from
// cursor.qa_events, and every write (insert / patch / delete) is recorded in cursor.qa_calls. Times are relative to now
// (R190). The connection, the second «نورة» and the meetings are the QA company's own and go at the end.
import { randomUUID } from 'node:crypto';

const WRITE = 'https://www.googleapis.com/auth/calendar.events';
const RIYADH = 3 * 3_600_000;
const riyadhDate = (ms) => new Date(ms + RIYADH).toISOString().slice(0, 10);
const at = (date, h, m = 0) => new Date(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+03:00`).toISOString();
const riyadhHour = (iso) => new Date(Date.parse(iso) + RIYADH).getUTCHours();
const riyadhDow = (iso) => new Date(Date.parse(iso) + RIYADH).getUTCDay();
// Postgres gives timestamptz as «2026-12-06 07:00:00+00»: compare instants, never the text
const ms = (x) => Date.parse(String(x).replace(' ', 'T').replace(/\+00$/, 'Z'));
const q = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;

export async function calendarCases({ check, expect, fn, sql, jwt, ids }) {
  const { QA_ACCOUNT, QA_BOSS } = ids;
  const QA_PHONE = ids.QA_PHONE ?? '966500000010';
  const NOURA_EMAIL = 'qa-noura@qa.muntej.test';
  const SAAD_EMAIL = 'qa-saad@qa.muntej.test';
  const LABEL = 'qa-manager@qa.muntej.test';
  const now = Date.now();
  // the person's own 10:00–11:00 on each of the next 9 days (whichever Sunday the reader picks)
  const ownBusy = Array.from({ length: 9 }, (_, i) => riyadhDate(now + i * 86_400_000)).map((d) => ({ start: at(d, 10), end: at(d, 11) }));
  const base = { qa_fake: true, qa_scope: '', qa_busy: { primary: ownBusy }, qa_calls: [], qa_events: [], since: new Date(now - 3 * 86_400_000).toISOString() };
  const [conn] = await sql(`insert into public.connections (profile_id, provider, status, account_label, cursor, features)
      values ('${QA_BOSS}', 'google', 'connected', '${LABEL}', ${q(base)}, '{"gmail": false, "meet": false, "chat": false}'::jsonb)
      on conflict (profile_id, provider, account_label) do update set status = 'connected', last_error = null, cursor = excluded.cursor, features = excluded.features
      returning id`);
  const setCursor = (patch) => sql(`update public.connections set cursor = cursor || ${q(patch)} where id = '${conn.id}'`);
  const calls = async () => (await sql(`select cursor -> 'qa_calls' as c from public.connections where id = '${conn.id}'`))[0]?.c ?? [];
  const chats = [];
  const newChat = async () => {
    const id = randomUUID();
    chats.push(id);
    await sql(`insert into public.chats (id, profile_id) values ('${id}', '${QA_BOSS}') on conflict do nothing`);
    return id;
  };
  const say = (message, chatId, extra = {}) => fn('muntej-chat', { message, source: 'text', lang: 'ar', chat_id: chatId, ...extra }, jwt);
  const tap = (meetingId, op, chatId, extra = {}) => fn('muntej-chat', { apply_meeting: { meeting_id: meetingId, op, ...extra }, lang: 'ar', chat_id: chatId }, jwt);
  const meetingsIn = (chatId) => sql(`select * from public.meetings where chat_id = '${chatId}' order by created_at`);
  const row = async (id) => (await sql(`select * from public.meetings where id = '${id}'`))[0];
  const SENT_WORDS = /انرسلت|أرسلتها|ارسلتها|تم الإرسال/;
  const extra = [];
  const tasks = [];
  try {
    await check('chat', 'Meetings: «حط اجتماع مع نورة الأحد 5» makes one invite card (17:00, Noura’s email) and sends nothing', async () => {
      const chatId = await newChat();
      const r = await say('حط اجتماع مع نورة الأحد 5', chatId);
      const bot = r.messages?.at(-1);
      const rows = await meetingsIn(chatId);
      expect(rows.length === 1, `${rows.length} meetings rows: «${bot?.content}»`);
      const m = rows[0];
      expect(m.status === 'proposed', `status ${m.status}`);
      expect(m.attendees.some((a) => a.email === NOURA_EMAIL && a.kind === 'team'), `attendees ${JSON.stringify(m.attendees)}`);
      expect(riyadhDow(m.starts_at) === 0 && riyadhHour(m.starts_at) === 17, `starts ${m.starts_at} (no am/pm → 17:00 on a Sunday)`);
      expect(!SENT_WORDS.test(bot?.content ?? ''), `the reply claims it was sent: «${bot?.content}»`);
      expect(bot?.payload?.meeting?.id === m.id, 'no meeting card in the payload');
      expect(!(await calls()).some((c) => c.op === 'insert'), 'Google was called before the tap');
      const [{ n }] = await sql(`select count(*)::int n from public.activity_log where action = 'meeting_proposed' and reason = 'meeting ${m.id}'`);
      expect(n === 1, 'meeting_proposed not logged');
      return bot.content;
    });

    await check('chat', 'Meetings: your own 10:00 meeting moves the card to the nearest free time, says why, with 3 free times', async () => {
      const chatId = await newChat();
      const r = await say('حط اجتماع مع نورة الأحد 10 الصبح', chatId);
      const bot = r.messages?.at(-1);
      const [m] = await meetingsIn(chatId);
      expect(!!m, `no card: «${bot?.content}»`);
      // (his own 10:00–11:00 with the 10-minute buffer: the nearest free half hour is 09:00, never 10:00 or 11:00)
      expect(riyadhHour(m.starts_at) !== 10 && m.clash.length === 0, `starts ${m.starts_at}, clash ${JSON.stringify(m.clash)}`);
      expect(bot.payload?.meeting?.plan?.moved === true && /عندك اجتماع ثاني 10:00/.test(bot.content), `«${bot.content}» ${JSON.stringify(bot.payload?.meeting?.plan)}`);
      expect(m.free_slots.length === 3, `${m.free_slots.length} free times`);
      expect(m.free_slots.every((s) => riyadhHour(s) >= 9 && riyadhHour(s) < 17 && ![5, 6].includes(riyadhDow(s)) && !(riyadhHour(s) === 10)), `free times ${m.free_slots.join(', ')}`);
      // «غيّر الوقت» → a chip: the card moves, still unsent
      await tap(m.id, 'retime', chatId, { starts_at: m.free_slots[0] });
      const after = await row(m.id);
      expect(ms(after.starts_at) === ms(m.free_slots[0]) && after.status === 'proposed', `retime left ${after.starts_at} / ${after.status}`);
      return bot.content;
    });

    let sentId = null;
    let sentChat = null;
    await check('chat', 'Meetings: sending without the calendar permission asks for it and sends nothing; then one tap sends once', async () => {
      const chatId = await newChat();
      await say('حط اجتماع مع نورة بكرة 1 الظهر', chatId);
      const [m] = await meetingsIn(chatId);
      expect(!!m, 'no card');
      await setCursor({ qa_scope: 'openid email https://www.googleapis.com/auth/calendar.readonly' });
      const r1 = await tap(m.id, 'send', chatId);
      const b1 = r1.messages?.at(-1);
      expect((await row(m.id)).status === 'awaiting_permission', `status ${(await row(m.id)).status}`);
      expect(/\/connect\/grant\?s=/.test(b1?.payload?.meeting_grant?.url ?? ''), `no grant link: ${JSON.stringify(b1?.payload)}`);
      expect(!SENT_WORDS.test(b1?.content ?? '') || /ما انرسلت|للحين ما انرسل/.test(b1?.content ?? ''), `claims sent: «${b1?.content}»`);
      const [{ n }] = await sql(`select count(*)::int n from public.oauth_states where purpose = 'cal_grant' and meeting_id = '${m.id}'`);
      expect(n >= 1, 'no permission state saved');
      expect(!(await calls()).some((c) => c.op === 'insert'), 'sent before the permission');
      // allowed now: two quick taps → one invite (race-safe claim, the event id from the meeting)
      await setCursor({ qa_scope: `openid email ${WRITE}` });
      const [a, b] = await Promise.all([tap(m.id, 'send', chatId), tap(m.id, 'send', chatId)]);
      const sent = await row(m.id);
      expect(sent.status === 'sent' && !!sent.google_event_id && !!sent.html_link, `status ${sent.status}`);
      const inserts = (await calls()).filter((c) => c.op === 'insert' && c.id === sent.google_event_id);
      expect(inserts.length === 1, `${inserts.length} inserts for one meeting`);
      const lines = [a, b].map((x) => x.messages?.at(-1)?.content ?? '');
      expect(lines.some((l) => /✓ انرسلت لـ/.test(l)), `replies ${lines.join(' | ')}`);
      sentId = m.id;
      sentChat = chatId;
      return lines.join(' | ');
    });

    await check('chat', 'Meetings: the card shows each person (email, team / outside, free / busy), the Google line, the description and a typo warning; «عدّل» changes the same card', async () => {
      const chatId = await newChat();
      const r = await say('حط اجتماع مع نورة بكرة 10 ومع ali@exampel.com', chatId);
      const bot = r.messages?.at(-1);
      const rows = await meetingsIn(chatId);
      expect(rows.length === 1, `${rows.length} rows: «${bot?.content}»`);
      const card = bot?.payload?.meeting;
      const noura = card?.attendees?.find((a) => a.email === NOURA_EMAIL);
      const ali = card?.attendees?.find((a) => a.email === 'ali@exampel.com');
      expect(noura?.kind === 'team' && !!noura.full && ['free', 'busy', 'unknown'].includes(noura.seen), `Noura ${JSON.stringify(noura)}`);
      expect(ali?.kind === 'outside' && ['free', 'busy', 'unknown'].includes(ali.seen), `Ali ${JSON.stringify(ali)}`);
      expect(ali.check === 'example.com' && !noura.check, `typo warning ${ali.check} / ${noura.check}`);
      expect(card.from === LABEL && card.duration_min === 30, `from ${card.from}, ${card.duration_min} min`);
      expect(!!card.description && !!rows[0].description, `description «${card.description}»`);
      // typed while the card waits: the same row changes, no new card
      await say('ضيف qa-saad@qa.muntej.test', chatId);
      let m = (await meetingsIn(chatId))[0];
      expect(m.attendees.some((a) => a.email === SAAD_EMAIL), `typed add: ${JSON.stringify(m.attendees.map((a) => a.email))}`);
      await say('شيل سعد', chatId);
      m = (await meetingsIn(chatId))[0];
      expect(!m.attendees.some((a) => a.email === SAAD_EMAIL), `typed remove: ${JSON.stringify(m.attendees.map((a) => a.email))}`);
      // someone invited only by email is named by the part before @ («شيل ALI», any case)
      await say('شيل ALI', chatId);
      m = (await meetingsIn(chatId))[0];
      expect(!m.attendees.some((a) => a.email === 'ali@exampel.com'), `«شيل ALI»: ${JSON.stringify(m.attendees.map((a) => a.email))}`);
      // «عدّل» (the button): add Saad, then remove him — the same row, logged
      await tap(m.id, 'edit', chatId, { edit: { remove: [], add: ['qa-saad@qa.muntej.test'] } });
      m = (await meetingsIn(chatId))[0];
      expect(m.attendees.some((a) => a.email === SAAD_EMAIL), 'the «عدّل» add did nothing');
      const e = await tap(m.id, 'edit', chatId, { edit: { remove: ['qa-saad@qa.muntej.test'], add: [] } });
      const after = await meetingsIn(chatId);
      expect(after.length === 1 && after[0].id === m.id, `${after.length} rows after the edit`);
      expect(after[0].attendees.map((a) => a.email).join(',') === NOURA_EMAIL, `attendees ${JSON.stringify(after[0].attendees.map((a) => a.email))}`);
      expect(!e.messages?.at(-1)?.payload?.meeting, 'the app got a second card');
      const [{ n }] = await sql(`select count(*)::int n from public.activity_log where action = 'meeting_edited' and reason = 'meeting ${m.id}'`);
      expect(n >= 5, `${n} meeting_edited lines`);
      // sent: only Noura, with the description
      await setCursor({ qa_scope: `openid email ${WRITE}` });
      await tap(m.id, 'send', chatId);
      const ins = (await calls()).filter((c) => c.op === 'insert' && c.title === after[0].title && ms(c.start) === ms(after[0].starts_at));
      expect(ins.length === 1 && ins[0].attendees.join(',') === NOURA_EMAIL && ins[0].description === after[0].description, `insert ${JSON.stringify(ins)}`);
      // out of the way for the checks below
      await tap(m.id, 'cancel', chatId, { confirmed: true });
      return `${bot.content} · ${e.messages?.at(-1)?.content}`;
    });

    // meetings are app-only (owner, 5 Dec 2026, 3.00o): on WhatsApp one line pointing to the app, no card, no row
    await check('whatsapp', 'Meetings on WhatsApp: a meeting ask gets the app line and makes no invite', async () => {
      const secret = (await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'"))[0]?.s;
      const sim = async (o) => (await fn('whatsapp', { simulate: { from: QA_PHONE, ...o } }, null, { 'x-cron-secret': secret })).sent ?? [];
      // the number is the QA seat's only for this check (run.mjs clears it after the WhatsApp block), the window set too
      const [{ phone: hadPhone, wa: hadWa }] = await sql(`select phone, wa_last_inbound_at wa from public.profiles where id = '${QA_BOSS}'`);
      await sql(`update public.profiles set phone = '${QA_PHONE}', wa_last_inbound_at = now() where id = '${QA_BOSS}'`);
      try {
        const before = new Date().toISOString();
        const out = await sim({ text: 'حط اجتماع مع نورة بكرة 11' });
        const said = out.map((x) => x.text?.body ?? x.interactive?.body?.text ?? '').join(' | ');
        expect(/من التطبيق/.test(said), `reply: ${said.slice(0, 200)}`);
        expect(!out.some((x) => x.interactive), `buttons: ${JSON.stringify(out).slice(0, 200)}`);
        const [{ c }] = await sql(`select count(*)::int c from public.meetings where profile_id = '${QA_BOSS}' and created_at >= '${before}'`);
        expect(c === 0, `${c} meetings rows`);
        return said.slice(0, 80);
      } finally {
        await sql(`update public.profiles set phone = ${hadPhone ? `'${hadPhone}'` : 'null'}, wa_last_inbound_at = ${hadWa ? `'${hadWa}'` : 'null'} where id = '${QA_BOSS}'`);
      }
    });

    // no overlapping times (owner, 5 Dec 2026, option A): Faisal busy 10:00–11:00 on the next days, his own calendar free
    const FAISAL_EMAIL = 'qa-faisal@qa.muntej.test';
    const faisalBusy = Array.from({ length: 9 }, (_, i) => riyadhDate(now + i * 86_400_000)).map((d) => ({ start: at(d, 10), end: at(d, 11) }));
    /** the nearest half hour on that day (09–17) clear of 10:00–11:00 with 10 minutes either side, the later on a tie */
    const nearestTo = (iso) => {
      const d = riyadhDate(Date.parse(iso));
      const slots = [];
      for (let h = 18; h < 34; h++) {
        const s0 = Date.parse(at(d, Math.floor(h / 2), (h % 2) * 30));
        if (s0 < Date.now() + 15 * 60_000) continue;
        const clash = s0 < Date.parse(at(d, 11)) + 10 * 60_000 && Date.parse(at(d, 10)) - 10 * 60_000 < s0 + 30 * 60_000;
        if (!clash) slots.push(s0);
      }
      const a = Date.parse(iso);
      return slots.sort((x, y) => Math.abs(x - a) - Math.abs(y - a) || y - x)[0];
    };
    await check('chat', 'Meetings: a time that clashes for an invitee moves to the nearest free time with why and «خلها 10:00»; that one asks before it sends', async () => {
      await setCursor({ qa_busy: { primary: [], [FAISAL_EMAIL]: faisalBusy }, qa_hidden: [], qa_scope: `openid email ${WRITE}` });
      try {
        const chatId = await newChat();
        const r = await say('حط اجتماع مع فيصل الأحد 10', chatId);
        const bot = r.messages?.at(-1);
        const [m] = await meetingsIn(chatId);
        expect(!!m, `no card: «${bot?.content}»`);
        const plan = bot.payload?.meeting?.plan;
        expect(plan?.moved === true && riyadhHour(plan.asked_at) === 10 && plan.busy_names.length === 1, `plan ${JSON.stringify(plan)}`);
        const asked = plan.asked_at;
        expect(ms(m.starts_at) === nearestTo(asked), `card at ${m.starts_at}, nearest free ${new Date(nearestTo(asked)).toISOString()}`);
        expect(/فيصل مشغول 10:00/.test(bot.content) && /فاضي/.test(bot.content), `«${bot.content}»`);
        const [{ n }] = await sql(`select count(*)::int n from public.activity_log where action = 'meeting_moved_free' and reason = 'meeting ${m.id}'`);
        expect(n === 1, 'the move to a free time was not logged');
        // «خلها 10:00»: the asked time exactly, the clash said
        await tap(m.id, 'retime', chatId, { starts_at: asked, keep: true });
        expect(ms((await row(m.id)).starts_at) === ms(asked), 'not kept at 10:00');
        // send: a confirm first, nothing sent
        const c = await tap(m.id, 'send', chatId);
        const conf = c.messages?.at(-1);
        expect(conf?.payload?.meeting_confirm?.meeting_id === m.id && /أرسلها كذا/.test(conf.content), `no confirm: «${conf?.content}»`);
        expect((await row(m.id)).status === 'proposed' && !(await calls()).some((x) => x.op === 'insert' && x.title === m.title && ms(x.start) === ms(asked)), 'sent without the confirm');
        // an old confirm after a new time (R133): asks again for the new time, sends nothing
        const later = new Date(Date.parse(asked) + 30 * 60_000).toISOString();
        await tap(m.id, 'retime', chatId, { starts_at: later, keep: true });
        const stale = await tap(m.id, 'send', chatId, { confirmed: true, starts_at: asked });
        const again = stale.messages?.at(-1)?.payload?.meeting_confirm;
        expect(!!again && ms(again.at) === ms(later), `stale confirm: «${stale.messages?.at(-1)?.content}»`);
        expect((await row(m.id)).status === 'proposed' && !(await calls()).some((x) => x.op === 'insert' && x.title === m.title), 'the old confirm sent the new time');
        // back to 10:00 and confirmed for 10:00: one invite at 10:00
        await tap(m.id, 'retime', chatId, { starts_at: asked, keep: true });
        await tap(m.id, 'send', chatId, { confirmed: true, starts_at: asked });
        const ins = (await calls()).filter((x) => x.op === 'insert' && x.title === m.title && ms(x.start) === ms(asked));
        expect(ins.length === 1 && (await row(m.id)).status === 'sent', `inserts ${ins.length}`);
        await tap(m.id, 'cancel', chatId, { confirmed: true });
        return bot.content;
      } finally {
        await setCursor({ qa_busy: base.qa_busy, qa_hidden: [] });
      }
    });

    await check('chat', 'Meetings: no time said → the first time free for everyone; «عدّل» adding someone busy proposes again naming them; an unseen calendar is «ما أقدر أضمن»', async () => {
      await setCursor({ qa_busy: { primary: [], [FAISAL_EMAIL]: faisalBusy }, qa_hidden: ['sara@other.example'] });
      try {
        // no time: the first free half hour that day (09:00 is free for Noura and him)
        const c1 = await newChat();
        const r1 = await say('رتب لي اجتماع مع نورة الأحد', c1);
        const [m1] = await meetingsIn(c1);
        expect(!!m1 && r1.messages?.at(-1)?.payload?.meeting?.plan?.asked_at === null, `«${r1.messages?.at(-1)?.content}»`);
        // (the first half hour from 09:00 that Sunday that is still 15+ minutes ahead: he and Noura are free all day)
        const d1 = riyadhDate(Date.parse(m1.starts_at));
        const first = Array.from({ length: 16 }, (_, k) => Date.parse(at(d1, 9 + Math.floor(k / 2), (k % 2) * 30))).find((x) => x >= Date.now() + 15 * 60_000);
        expect(riyadhDow(m1.starts_at) === 0 && ms(m1.starts_at) === first, `first free ${m1.starts_at}, expected ${first && new Date(first).toISOString()}`);
        // a card at 10:00 with Noura (free), then «عدّل» adds Faisal (busy 10:00): it moves and says it's him
        const c2 = await newChat();
        await say('حط اجتماع مع نورة الأحد 10', c2);
        const [m2] = await meetingsIn(c2);
        expect(riyadhHour(m2.starts_at) === 10, `card at ${m2.starts_at}`);
        const e = await tap(m2.id, 'edit', c2, { edit: { remove: [], add: [FAISAL_EMAIL] } });
        const moved = await row(m2.id);
        const eb = e.messages?.at(-1);
        expect(riyadhHour(moved.starts_at) !== 10 && ms(moved.starts_at) === nearestTo(m2.starts_at), `after «عدّل» at ${moved.starts_at}`);
        expect(/فيصل/.test(eb?.content ?? '') && eb?.payload?.meeting?.plan?.moved === true, `«${eb?.content}»`);
        // someone outside whose calendar can't be seen
        const c3 = await newChat();
        const r3 = await say('حط اجتماع مع نورة ومع sara@other.example الأحد 12', c3);
        const b3 = r3.messages?.at(-1);
        expect(/ما أقدر أضمن/.test(b3?.content ?? '') && (b3?.payload?.meeting?.plan?.unseen ?? []).length === 1, `«${b3?.content}»`);
        for (const id of [m1.id, m2.id]) await tap(id, 'not_now', c1);
        const [m3] = await meetingsIn(c3);
        if (m3) await tap(m3.id, 'not_now', c3);
        return eb.content;
      } finally {
        await setCursor({ qa_busy: base.qa_busy, qa_hidden: [] });
      }
    });

    await check('chat', 'Meetings: with a card waiting, «أضف مهمة لسعد…» makes a task and «خلها الخميس 3» moves that task, never the card', async () => {
      const chatId = await newChat();
      await say('حط اجتماع مع نورة بكرة 12', chatId);
      const [m] = await meetingsIn(chatId);
      expect(!!m, 'no card');
      const r1 = await say('أضف مهمة لسعد يراجع العرض', chatId);
      const b1 = r1.messages?.at(-1);
      const [same1] = await meetingsIn(chatId);
      expect(JSON.stringify(same1.attendees.map((a) => a.email)) === JSON.stringify(m.attendees.map((a) => a.email)) && ms(same1.updated_at) === ms(m.updated_at), `the card changed: ${JSON.stringify(same1.attendees.map((a) => a.email))}`);
      expect(!/مو من المدعوين|ما لقيت «/.test(b1?.content ?? ''), `taken as a card edit: «${b1?.content}»`);
      const taskId = b1?.task_id;
      expect(!!taskId, `no task: «${b1?.content}»`);
      tasks.push(taskId);
      const [t0] = await sql(`select owner_id, due_at from public.tasks where id = '${taskId}'`);
      expect(t0.owner_id === 'a0000000-0000-4000-b000-000000000015', `owner ${t0.owner_id}`);
      const r2 = await say('خلها الخميس 3', chatId);
      const [t1] = await sql(`select due_at from public.tasks where id = '${taskId}'`);
      const [same2] = await meetingsIn(chatId);
      expect(ms(same2.starts_at) === ms(m.starts_at) && same2.status === 'proposed', `the card moved to ${same2.starts_at}`);
      expect(!!t1.due_at && riyadhDow(t1.due_at) === 4 && ms(t1.due_at) !== ms(t0.due_at), `task due ${t1.due_at}: «${r2.messages?.at(-1)?.content}»`);
      await tap(m.id, 'not_now', chatId);
      return r2.messages?.at(-1)?.content;
    });

    await check('chat', 'Meetings: the meeting task closes once the invite is sent, with «✓ قفّلت … أرسلت الدعوة» and undo', async () => {
      const title = `QA اجتماع مع نورة ${Date.now()}`;
      const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, source, due_at)
        values ('${title}', '${QA_BOSS}', '${QA_BOSS}', 'assigned', 'text', now() + interval '2 days') returning id`);
      tasks.push(t.id);
      const chatId = await newChat();
      await say('حط اجتماع مع نورة بكرة 2 الظهر', chatId, { focus_task_id: t.id });
      const [m] = await meetingsIn(chatId);
      expect(m?.task_id === t.id, `meeting task ${m?.task_id}`);
      const r = await tap(m.id, 'send', chatId);
      const bot = r.messages?.at(-1);
      const [task] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(task.status === 'done', `task ${task.status}`);
      const [log] = await sql(`select id, summary_ar, undoable from public.activity_log where task_id = '${t.id}' and action = 'closed_by_reply' order by created_at desc limit 1`);
      expect(!!log && log.undoable && /✓ قفّلت «.+»: أرسلت الدعوة/.test(log.summary_ar), `log «${log?.summary_ar}»`);
      expect(bot?.payload?.task_closed?.log_id === log.id, 'no undo on the result');
      await fn('muntej-chat', { undo_log_id: log.id, lang: 'ar', chat_id: chatId }, jwt);
      const [back] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(back.status === 'assigned', `undo left ${back.status}`);
      // out of the way: «ألغ اجتماع نورة» below must find only one sent meeting with Noura
      await tap(m.id, 'cancel', chatId, { confirmed: true });
      return bot.content;
    });

    await check('chat', 'Meetings: «مو الحين» sets it aside and sends nothing', async () => {
      const chatId = await newChat();
      await say('رتب لي اجتماع مع سعد بكرة 11', chatId);
      const [m] = await meetingsIn(chatId);
      expect(!!m, 'no card');
      const r = await tap(m.id, 'not_now', chatId);
      expect((await row(m.id)).status === 'dismissed', 'not dismissed');
      // an old «أرسل الدعوة» after it: says so, sends nothing (R133)
      const late = await tap(m.id, 'send', chatId);
      expect((await row(m.id)).status === 'dismissed' && !(await calls()).some((c) => c.op === 'insert' && c.title === m.title && c.start === m.starts_at), 'sent after «مو الحين»');
      return `${r.messages?.at(-1)?.content} · ${late.messages?.at(-1)?.content}`;
    });

    await check('chat', 'Meetings: two people named «نورة» → «مين تقصد؟» and no invite', async () => {
      const id = randomUUID();
      extra.push(id);
      await sql(`insert into public.profiles (id, account_id, full_name, full_name_ar, title, email, role, manager_id, status, locale)
        values ('${id}', '${QA_ACCOUNT}', 'Noura Two QA', 'نورة الثانية', 'Designer', 'qa-noura2@qa.muntej.test', 'employee', '${QA_BOSS}', 'active', 'ar')`);
      const chatId = await newChat();
      const r = await say('حط اجتماع مع نورة بكرة 12', chatId);
      const bot = r.messages?.at(-1);
      expect((await meetingsIn(chatId)).length === 0, 'made an invite anyway');
      expect(/مين تقصد/.test(bot?.content ?? '') && (bot?.payload?.suggestions ?? []).length === 2, `«${bot?.content}» ${JSON.stringify(bot?.payload?.suggestions)}`);
      return bot.content;
    });

    await check('chat', 'Meetings: someone outside by name only → asks for the email; the typed email completes the invite', async () => {
      const chatId = await newChat();
      const r = await say('حط اجتماع مع منصور من شركة الأفق بكرة 11 الصبح', chatId);
      const bot = r.messages?.at(-1);
      expect((await meetingsIn(chatId)).length === 0 && /إيميل/.test(bot?.content ?? ''), `«${bot?.content}»`);
      await say('mansour@ofuq.example', chatId);
      const rows = await meetingsIn(chatId);
      expect(rows.length === 1 && rows[0].attendees.some((a) => a.email === 'mansour@ofuq.example' && a.kind === 'outside'), `rows ${JSON.stringify(rows.map((x) => x.attendees))}`);
      return bot.content;
    });

    await check('chat', 'Meetings: a sent meeting moves and cancels only after a confirm card; the row is kept', async () => {
      expect(!!sentId, 'needs the sent meeting of the check before');
      const m = await row(sentId);
      // «ألغها» on the card: a confirm card first, nothing changes
      const ask = await tap(m.id, 'cancel', sentChat);
      expect(ask.messages?.at(-1)?.payload?.meeting_change?.op === 'cancel' && (await row(m.id)).status === 'sent', 'cancelled without a confirm');
      expect(!(await calls()).some((c) => c.op === 'delete' && c.id === m.google_event_id), 'deleted before the confirm');
      const to = at(riyadhDate(Date.parse(m.starts_at)), 15);
      await tap(m.id, 'reschedule', sentChat, { starts_at: to, confirmed: true });
      const moved = await row(m.id);
      expect(ms(moved.starts_at) === ms(to) && (await calls()).some((c) => c.op === 'patch' && c.id === m.google_event_id), `moved to ${moved.starts_at}`);
      // by words in the chat too: «ألغ اجتماع نورة» → the confirm card
      const words = await say('ألغ اجتماع نورة', sentChat);
      const change = words.messages?.at(-1)?.payload?.meeting_change;
      expect(!!change && change.op === 'cancel', `«${words.messages?.at(-1)?.content}»`);
      await tap(change.meeting_id, 'cancel', sentChat, { confirmed: true });
      const gone = await row(change.meeting_id);
      expect(gone && gone.status === 'cancelled' && !!gone.cancelled_at, `status ${gone?.status}`);
      const [{ n }] = await sql(`select count(*)::int n from public.activity_log where action in ('meeting_rescheduled', 'meeting_cancelled') and reason = 'meeting ${m.id}'`);
      expect(n >= 1, 'not logged');
      return words.messages?.at(-1)?.content;
    });

    await check('chat', 'Meetings: «الغ اجتماع نورة» with no sent invite is about the task: it cancels it or asks, never «ما لقيت اجتماع»', async () => {
      // its own clean state: no invite of the QA seat is still out (an earlier check that stopped half-way leaves one);
      // kept, marked cancelled (R71). The task is named by its id and chat (R188)
      await sql(`update public.meetings set status = 'cancelled', cancelled_at = now() where profile_id = '${QA_BOSS}' and status in ('sent', 'sending', 'proposed', 'awaiting_permission', 'failed')`);
      const title = `QA اجتماع مع نورة ${Date.now()}`;
      const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, source, due_at)
        values ('${title}', '${QA_BOSS}', '${QA_BOSS}', 'assigned', 'text', now() + interval '2 days') returning id`);
      tasks.push(t.id);
      const chatId = await newChat();
      await sql(`insert into public.chat_messages (profile_id, chat_id, role, content) values ('${QA_BOSS}', '${chatId}', 'user', 'ذكرني ${title}');
        insert into public.chat_messages (profile_id, chat_id, role, content, task_id, action, created_at)
          values ('${QA_BOSS}', '${chatId}', 'assistant', 'سجلتها.', '${t.id}', 'created', now() + interval '1 second')`);
      const r = await say('الغ اجتماع نورة', chatId);
      const bot = r.messages?.at(-1);
      const [now2] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(!bot?.payload?.meeting_change && !/ما لقيت اجتماع/.test(bot?.content ?? ''), `went to the calendar: «${bot?.content}»`);
      expect(now2.status === 'cancelled' || bot?.payload?.confirm_delete || bot?.task_id === t.id || (bot?.payload?.candidates ?? []).length > 0, `task ${now2.status}: «${bot?.content}»`);
      return bot.content;
    });

    await check('chat', 'Meetings: no Google Calendar → the reminder as before, with «اربط تقويمك»', async () => {
      await sql(`update public.connections set status = 'error' where id = '${conn.id}'`);
      try {
        const chatId = await newChat();
        const r = await say('حط اجتماع مع خالد بكرة 10', chatId);
        const bot = r.messages?.at(-1);
        expect((await meetingsIn(chatId)).length === 0, 'made an invite with no calendar');
        expect(bot?.payload?.connect_calendar === true, `no connect button: ${JSON.stringify(bot?.payload)}`);
        if (bot?.task_id) tasks.push(bot.task_id);
        expect(!!bot?.task_id, `no reminder task: «${bot?.content}»`);
        // «بكرة 10» is its due time: tomorrow 10:00 Riyadh, never no date (reviewer, 4 Dec)
        const [t] = await sql(`select to_char(due_at at time zone 'Asia/Riyadh', 'YYYY-MM-DD HH24:MI') as due, to_char((now() at time zone 'Asia/Riyadh') + interval '1 day', 'YYYY-MM-DD') as tomorrow from public.tasks where id = '${bot.task_id}'`);
        expect(t?.due === `${t?.tomorrow} 10:00`, `due ${t?.due}, expected ${t?.tomorrow} 10:00`);
        return bot.content;
      } finally {
        await sql(`update public.connections set status = 'connected' where id = '${conn.id}'`);
      }
    });

    // ── reading the calendar into Muntej ──
    const sync = () => fn('connect', { action: 'sync', provider: 'google', id: conn.id }, jwt);
    const items = (like) => sql(`select external_id, status, suggestions from public.incoming_items where owner_id = '${QA_BOSS}' and external_id like '${like}'`);
    await check('inbox', 'Calendar reading: a weekly repeat once, private and declined skipped, a plain meeting brings nothing; invites, prep and notes to-dos wait for your OK', async () => {
      const tag = `qa${Date.now()}`;
      // someone else's meetings, asking the QA manager (Ahmed) for work: it waits for his OK (never added by itself)
      const notes = 'Notes from the weekly sync with the partner. Action item: Ahmed QA to send the signed contract to the partner by Thursday. Nothing else was decided.';
      const agenda = 'Agenda for tomorrow: pricing review. Before the meeting, Ahmed QA please bring the Q4 sales numbers so we can go through them together.';
      const partner = { email: 'partner@other.example', displayName: 'Omar Partner' };
      const ago = (h) => new Date(now - h * 3_600_000).toISOString();
      const ahead = (h) => new Date(now + h * 3_600_000).toISOString();
      const me = { email: LABEL, self: true, responseStatus: 'accepted' };
      const events = [
        { id: `${tag}s_1`, recurringEventId: `${tag}s`, summary: 'Weekly sync', description: notes, organizer: partner, attendees: [me, partner], start: { dateTime: ago(50) }, end: { dateTime: ago(49) } },
        { id: `${tag}s_2`, recurringEventId: `${tag}s`, summary: 'Weekly sync', description: notes, organizer: partner, attendees: [me, partner], start: { dateTime: ago(3) }, end: { dateTime: ago(2) } },
        { id: `${tag}priv`, summary: 'Private', visibility: 'private', description: notes, organizer: { email: LABEL, self: true }, start: { dateTime: ago(5) }, end: { dateTime: ago(4) } },
        { id: `${tag}decl`, summary: 'Declined', description: notes, organizer: { email: 'x@other.example' }, attendees: [{ ...me, responseStatus: 'declined' }], start: { dateTime: ago(7) }, end: { dateTime: ago(6) } },
        { id: `${tag}plain`, summary: 'Coffee', organizer: { email: 'x@other.example' }, attendees: [me], start: { dateTime: ahead(30) }, end: { dateTime: ahead(31) } },
        { id: `${tag}prep`, summary: 'Pricing review', description: agenda, organizer: partner, attendees: [me, partner], start: { dateTime: ahead(20) }, end: { dateTime: ahead(21) } },
        { id: `${tag}inv`, summary: 'Budget meeting', organizer: { email: 'saad@other.example', displayName: 'Saad Partner' }, attendees: [{ ...me, responseStatus: 'needsAction' }], start: { dateTime: ahead(50) }, end: { dateTime: ahead(51) } },
      ];
      await setCursor({ qa_events: events, qa_fail_calendar: false, since: new Date(now - 3 * 86_400_000).toISOString() });
      const r = await sync();
      expect(!r.error, `read failed: ${r.error}`);
      expect((await items(`cal:${tag}s:%`)).length === 1, 'the weekly repeat was read twice (or not at all)');
      // (ids that no other fixture's id contains: «p» matched «prep»)
      for (const x of ['priv', 'decl', 'plain']) expect((await items(`%${tag}${x}%`)).length === 0, `«${x}» was read`);
      const inv = await items(`calinv:${tag}inv`);
      expect(inv.length === 1 && inv[0].suggestions.length === 1 && inv[0].suggestions[0].state === 'new' && /Budget meeting/.test(inv[0].suggestions[0].title), `invite ${JSON.stringify(inv)}`);
      expect(!!inv[0].suggestions[0].due_at && Math.abs(Date.parse(inv[0].suggestions[0].due_at) - Date.parse(ahead(50))) < 60_000, 'not due when it starts');
      // a plain meeting never becomes «حضور اجتماع»
      const [rep] = await items(`cal:${tag}s:%`);
      // to-dos from the notes of a meeting that ended, and prep asked before one in the next 48 h: found, waiting for OK
      const waits = (it) => (it?.suggestions ?? []).length > 0 && it.suggestions.every((s) => s.state === 'new');
      expect(waits(rep), `notes to-do ${JSON.stringify(rep?.suggestions)}`);
      const [prep] = await items(`calprep:${tag}prep:%`);
      expect(waits(prep), `prep ${JSON.stringify(prep?.suggestions)}`);
      expect(!!prep.suggestions[0].due_at && Date.parse(prep.suggestions[0].due_at) <= Date.parse(ahead(20)) + 60_000, `prep due ${prep.suggestions[0].due_at}, after the meeting starts`);
      expect(!(rep?.suggestions ?? []).some((s) => /^(حضور|attend|join)/i.test(s.title)), `attend task: ${JSON.stringify(rep?.suggestions)}`);
      return [...(rep?.suggestions ?? []), ...(prep?.suggestions ?? [])].map((s) => s.title).join(' · ');
    });

    await check('inbox', 'Calendar reading: a meeting held with no notes raises «يبان إنها خلصت» on «اجتماع مع نورة», and no found task', async () => {
      const tag = Date.now() % 100000;
      const title = `اجتماع مع نورة ${tag}`;
      // made before the meeting ended (a note is only for a task that was open when it happened)
      const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, source, due_at, created_at)
        values ('QA ${title}', '${QA_BOSS}', '${QA_BOSS}', 'in_progress', 'text', now() + interval '1 day', now() - interval '3 hours') returning id`);
      tasks.push(t.id);
      const me = { email: LABEL, self: true, responseStatus: 'accepted' };
      const id = `qaheld${tag}`;
      await setCursor({
        qa_events: [{ id, summary: title, organizer: { email: LABEL, self: true }, attendees: [me, { email: NOURA_EMAIL, displayName: 'Noura QA' }], start: { dateTime: new Date(now - 90 * 60_000).toISOString() }, end: { dateTime: new Date(now - 60 * 60_000).toISOString() } }],
        qa_fail_calendar: false,
        since: new Date(now - 3 * 86_400_000).toISOString(),
      });
      const r = await sync();
      expect(!r.error, `read failed: ${r.error}`);
      const [n] = await sql(`select state, source, quote from public.done_evidence where task_id = '${t.id}' order by created_at desc limit 1`);
      expect(n?.state === 'open' && n.source === 'calendar' && n.quote.includes(title), `no note: ${JSON.stringify(n)}`);
      const [{ status }] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(status === 'in_progress', `the task changed by itself: ${status}`);
      const held = await items(`calheld:${id}`);
      expect(held.length === 1 && held[0].status === 'nothing' && held[0].suggestions.length === 0, `found item: ${JSON.stringify(held)}`);
      // read once: a second read leaves one item and one note
      await sync();
      const [{ c }] = await sql(`select count(*)::int c from public.done_evidence where task_id = '${t.id}'`);
      expect((await items(`calheld:${id}`)).length === 1 && c === 1, `read twice (${c} notes)`);
      return `«${n.quote}»`;
    });

    await check('inbox', 'Calendar reading: a failed read shows on the connection, and clears when it works', async () => {
      await setCursor({ qa_events: [], qa_fail_calendar: true });
      await sync();
      const [bad] = await sql(`select cursor ->> 'calendar_error' e, cursor ->> 'calendar_error_kind' k from public.connections where id = '${conn.id}'`);
      expect(!!bad.e, 'the failure was only logged');
      // the app shows a sentence for the kind, never the raw text (R7)
      expect(bad.k === 'api_off', `kind ${bad.k}`);
      await setCursor({ qa_fail_calendar: false });
      await sync();
      const [good] = await sql(`select cursor ->> 'calendar_error' e from public.connections where id = '${conn.id}'`);
      expect(!good.e, `still «${good.e}»`);
      return bad.e;
    });

    await check('inbox', 'Calendar reading: Outlook meetings have their own source', async () => {
      const [{ n }] = await sql(`select count(*)::int n from public.incoming_items i join public.connections c on c.id = i.connection_id
        where c.provider = 'microsoft' and i.source = 'calendar'`);
      expect(n === 0, `${n} Outlook meetings still show under Google Calendar`);
      return 'none left as calendar';
    });
  } finally {
    await sql(`delete from public.meetings where profile_id = '${QA_BOSS}'`).catch(() => {});
    await sql(`delete from public.oauth_states where profile_id = '${QA_BOSS}' and purpose = 'cal_grant'`).catch(() => {});
    if (tasks.length) await sql(`delete from public.tasks where id in (${tasks.map((t) => `'${t}'`).join(',')})`).catch(() => {});
    if (extra.length) await sql(`delete from public.profiles where id in (${extra.map((t) => `'${t}'`).join(',')}) and account_id = '${QA_ACCOUNT}'`).catch(() => {});
    if (chats.length) await sql(`delete from public.chats where id in (${chats.map((t) => `'${t}'`).join(',')}) and profile_id = '${QA_BOSS}'`).catch(() => {});
    // the stand-in connection goes: other checks must not see Google connected
    await sql(`delete from public.connections where id = '${conn.id}'`).catch(() => {});
  }
}
