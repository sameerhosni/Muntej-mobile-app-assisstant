// Owner, 3 Dec 2026 (screenshot from the Capture chat): «+ المسؤول» → «المسؤول: خليها عندى» answered «ما قدرت أسويها
// للحين» and left the task with nobody; «فيصل واروى» renamed the task instead of giving it; «اضفها فقط» asked about a
// duplicate of itself and then said «تم، عدّلتها» with nothing changed. His chat, replayed and judged in the database.
// R185.
import { randomUUID } from 'node:crypto';

export async function ownerCases({ check, expect, fn, sql, jwt, ids }) {
  const { QA_BOSS } = ids;
  const FAISAL = 'a0000000-0000-4000-b000-000000000011';
  const NOURA = 'a0000000-0000-4000-b000-000000000013';
  const made = [];
  const chats = [];
  const say = (message, chatId) => fn('muntej-chat', { message, source: 'text', lang: 'ar', chat_id: chatId }, jwt);
  // a draft with nobody on it, just made in this chat (as the chat makes it), due Sunday 10:00 Riyadh
  // priority: a task you keep yourself at normal priority gets no reminders by design (followup-plan: only what someone
  // must act on), so the «عندي» taps use a high one to see its plan built
  const draft = async (title, priority = null) => {
    const chatId = randomUUID();
    chats.push(chatId);
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, source, due_at${priority ? ', priority' : ''})
      values ('${title}', null, '${QA_BOSS}', 'draft', 'text', date_trunc('week', now() at time zone 'Asia/Riyadh') + interval '13 days 10 hours' - interval '3 hours'${priority ? `, '${priority}'` : ''}) returning id, due_at`);
    made.push(t.id);
    await sql(`insert into public.chats (id, profile_id) values ('${chatId}', '${QA_BOSS}') on conflict do nothing;
      insert into public.chat_messages (profile_id, chat_id, role, content) values ('${QA_BOSS}', '${chatId}', 'user', 'احتاج ${title}');
      insert into public.chat_messages (profile_id, chat_id, role, content, task_id, action, created_at)
        values ('${QA_BOSS}', '${chatId}', 'assistant', 'سجلتها، ناقص المسؤول.', '${t.id}', 'created', now() + interval '1 second')`);
    return { ...t, chatId };
  };
  const row = async (id) => (await sql(`select title, owner_id, helper_id, status, due_at from public.tasks where id = '${id}'`))[0];
  try {
    await check('chats', '«المسؤول: خليها عندى» makes the task yours, and the reply says so', async () => {
      const t = await draft(`QA اجتماع مع فيصل ونورة ${Date.now()}`);
      const r = await say('المسؤول: خليها عندى', t.chatId);
      const now = await row(t.id);
      const bot = r.messages?.at(-1);
      expect(now.owner_id === QA_BOSS, `owner ${now.owner_id}: «${bot?.content}»`);
      expect(now.status === 'assigned', `status ${now.status}`);
      expect(/صارت عندك/.test(bot?.content ?? '') && !/ما قدرت/.test(bot?.content ?? ''), `reply «${bot?.content}»`);
      const [{ n }] = await sql(`select count(*)::int n from public.activity_log where task_id = '${t.id}'`);
      expect(n > 0, 'nothing written to activity_log');
      // the other ways of saying it
      for (const m of ['عندي', 'خلها علي', 'أنا أسويها', "I'll do it"]) {
        const u = await draft(`QA mine ${Date.now()}`);
        await say(m, u.chatId);
        expect((await row(u.id)).owner_id === QA_BOSS, `«${m}» didn't make it mine`);
      }
      return bot.content;
    });

    await check('chats', '«فيصل ونوره» gives the task to Faisal with Noura helping; the title stays', async () => {
      const t = await draft(`QA ترتيب اجتماع ${Date.now()}`);
      const before = await row(t.id);
      const r = await say('فيصل ونوره', t.chatId);
      const now = await row(t.id);
      expect(now.owner_id === FAISAL && now.helper_id === NOURA, `owner ${now.owner_id}, helper ${now.helper_id}`);
      expect(now.title === before.title, `title became «${now.title}»`);
      // one tap on a name under the card does the same (option A)
      const u = await draft(`QA tap ${Date.now()}`);
      const card = (await sql(`select id from public.chat_messages where chat_id = '${u.chatId}' and role = 'assistant' limit 1`))[0];
      await fn('muntej-chat', { apply: { task_id: u.id, patch: { owner_id: FAISAL } }, lang: 'ar', card_id: card.id }, jwt);
      expect((await row(u.id)).owner_id === FAISAL, 'the tap left it with nobody');
      return r.messages?.at(-1)?.content;
    });

    await check('chats', '«اضفها فقط» keeps it as is, says it has no owner, and it waits in «يحتاجك»', async () => {
      const t = await draft(`QA بدون مسؤول ${Date.now()}`);
      const [{ before }] = await sql(`select count(*)::int before from public.tasks where assigner_id = '${QA_BOSS}' and created_at > now() - interval '1 hour'`);
      const r = await say('اضفها فقط', t.chatId);
      const bot = r.messages?.at(-1);
      const [{ after }] = await sql(`select count(*)::int after from public.tasks where assigner_id = '${QA_BOSS}' and created_at > now() - interval '1 hour'`);
      expect(after === before, 'it made another task');
      expect(/بدون مسؤول/.test(bot?.content ?? '') && !/أسوي وحدة جديدة|عدّلتها|عدلتها/.test(bot?.content ?? ''), `reply «${bot?.content}»`);
      expect(Array.isArray(bot?.payload?.owner_options) && bot.payload.owner_options[0]?.self, 'no «عندي» choice on the card');
      const [{ waits }] = await sql(`select count(*)::int waits from public.needs_you_items('${QA_BOSS}') where kind = 'owner' and task_id = '${t.id}'`);
      expect(waits === 1, 'not in «يحتاجك»');
      return bot.content;
    });

    await check('chats', 'The same meeting asked again in the chat updates its draft, never a second one', async () => {
      const meetingTitle = `اجتماع مع فيصل الأحد QA${Date.now() % 100000}`;
      const t = await draft(meetingTitle);
      const [{ before }] = await sql(`select count(*)::int before from public.tasks where assigner_id = '${QA_BOSS}' and status <> 'cancelled' and created_at > now() - interval '1 hour'`);
      const r = await say('احتاج احد يسويلي اجتماع مع فيصل الأحد القادم', t.chatId);
      const [{ after }] = await sql(`select count(*)::int after from public.tasks where assigner_id = '${QA_BOSS}' and status <> 'cancelled' and created_at > now() - interval '1 hour'`);
      const bot = r.messages?.at(-1);
      expect(after === before, `a second task: «${bot?.content}»`);
      expect(!bot?.payload?.duplicate && bot?.task_id === t.id, `not its draft: task ${bot?.task_id}, duplicate card ${!!bot?.payload?.duplicate}`);
      // the model may give the draft an owner from the team here («احد يسويلي»): whoever it is, later turns keep it
      const ownerNow = (await row(t.id)).owner_id;
      // a question about it is answered, never taken for the same ask again (reviewer, 4 Dec 2026)
      const q = await say('متى الاجتماع مع فيصل؟', t.chatId);
      const qBot = q.messages?.at(-1)?.content ?? '';
      expect(!/موجودة من قبل|ما سويت ثانية/.test(qBot), `a question got «already there»: «${qBot}»`);
      const dq = await row(t.id);
      expect(dq.title === meetingTitle && dq.owner_id === ownerNow, `the question changed the draft: «${dq.title}»`);
      // different work with the same person is still its own task («تقرير» is not «اجتماع»)
      const r2 = await say('احتاج تقرير المبيعات من فيصل يوم الخميس', t.chatId);
      // the tasks this chat made, the draft left out (a count of everything made in the last hour also caught other
      // checks' tasks; a time window plus a title word would count a draft renamed into the report — reviewer, 4 Dec)
      const made2 = (
        await sql(`select distinct m.task_id id from public.chat_messages m join public.tasks x on x.id = m.task_id
          where m.chat_id = '${t.chatId}' and m.task_id <> '${t.id}' and x.title ilike '%تقرير%'`)
      ).map((x) => x.id);
      made.push(...made2);
      const d = await row(t.id);
      expect(made2.length === 1 && d.owner_id === ownerNow && d.title === meetingTitle, `the report went onto the meeting draft («${d.title}»): «${r2.messages?.at(-1)?.content}»`);
      expect(!(r2.messages?.at(-1)?.payload?.suggestions ?? []).some((x) => x.includes(t.title)), 'offers to cancel the unrelated meeting draft');
      return bot.content;
    });

    await check('chats', '«خل الاجتماع ١٠ الصبح» when it is already 10 says so, never «عدّلت»', async () => {
      const t = await draft(`QA اجتماع الأحد ${Date.now()}`);
      const r = await say('خل الاجتماع ١٠ الصبح', t.chatId);
      const now = await row(t.id);
      const bot = r.messages?.at(-1);
      expect(Date.parse(now.due_at) === Date.parse(t.due_at), `the time moved to ${now.due_at}`);
      expect(!/^(تم|عدلت|عدّلت|غيرت|غيّرت)/.test((bot?.content ?? '').trim()), `claims a change: «${bot?.content}»`);
      expect(/أصلا|أصلاً|اصلا|already/.test(bot?.content ?? ''), `doesn't say it is already so: «${bot?.content}»`);
      return bot.content;
    });

    await check('chats', '«🙋 عندي» from «يحتاجك» and on WhatsApp: as the right company, and the task gets its follow-ups', async () => {
      const plan = async (id) => (await sql(`select count(*)::int n from public.followups where task_id = '${id}'`))[0].n;
      // the app list: the chat's own path (no card)
      const a = await draft(`QA list mine ${Date.now()}`, 'high');
      const listed = await fn('muntej-chat', { apply: { task_id: a.id, patch: { owner_id: QA_BOSS }, if_unowned: true }, lang: 'ar' }, jwt);
      expect((await row(a.id)).owner_id === QA_BOSS && (await plan(a.id)) > 0, 'from the list: no owner or no follow-ups');
      expect(listed.messages?.at(-1)?.chat_id === a.chatId, 'the answer landed in another chat');
      // an old tap after someone took it: nothing moves, and it says who has it
      const late = await fn('muntej-chat', { apply: { task_id: a.id, patch: { owner_id: FAISAL }, if_unowned: true }, lang: 'ar' }, jwt);
      expect((await row(a.id)).owner_id === QA_BOSS && /صار لها مسؤول/.test(late.messages?.at(-1)?.content ?? ''), `an old tap moved it: «${late.messages?.at(-1)?.content}»`);
      // confirming a proposed move («خل فيصل يسويها بدل…») still moves an owned task
      await fn('muntej-chat', { apply: { task_id: a.id, patch: { owner_id: FAISAL } }, lang: 'ar' }, jwt);
      expect((await row(a.id)).owner_id === FAISAL, 'a confirmed move no longer moves it');
      // WhatsApp, with the login last opened in ANOTHER company (two seats)
      const [{ s: secret }] = await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'");
      const [{ user_id: bossUser, phone: hadPhone }] = await sql(`select user_id, phone from public.profiles where id = '${QA_BOSS}'`);
      const phone = '966500000010';
      const [session] = await sql(`select account_id, updated_at from public.account_sessions where user_id = '${bossUser}'`);
      await sql(`update public.profiles set phone = '${phone}' where id = '${QA_BOSS}'`);
      const [twin] = await sql(`insert into public.profiles (account_id, full_name, role, status, user_id) values ('c0000000-0000-4000-b000-000000000001', 'QA boss other seat owner', 'manager', 'active', '${bossUser}') returning id`);
      await sql(`insert into public.account_sessions (user_id, account_id, updated_at) values ('${bossUser}', 'c0000000-0000-4000-b000-000000000001', now()) on conflict (user_id) do update set account_id = excluded.account_id, updated_at = now()`);
      const tap = async (id) => ((await fn('whatsapp', { simulate: { from: phone, tap: id } }, null, { 'x-cron-secret': secret })).sent ?? []).map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
      try {
        const b = await draft(`QA wa mine ${Date.now()}`, 'high');
        const c = await draft(`QA wa فيصل ${Date.now()}`);
        const said1 = await tap(`om:${b.id}:me`);
        expect((await row(b.id)).owner_id === QA_BOSS && (await plan(b.id)) > 0, `«عندي» on WhatsApp: «${said1.slice(0, 120)}»`);
        expect(/صارت عندك/.test(said1), `reply «${said1.slice(0, 120)}»`);
        const said2 = await tap(`om:${c.id}:${FAISAL}`);
        expect((await row(c.id)).owner_id === FAISAL && (await plan(c.id)) > 0, `a name on WhatsApp: «${said2.slice(0, 120)}»`);
        const said3 = await tap(`om:${b.id}:me`);
        expect(/صار لها مسؤول/.test(said3), `an old button: «${said3.slice(0, 120)}»`);
        // someone else's task: no change (QA's Ahmed is the company's admin, and an admin may give any task of the
        // company (R25), so this tap is made as a plain manager)
        const [other] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, source) values ('QA not mine ${Date.now()}', null, '${FAISAL}', 'draft', 'text') returning id`);
        made.push(other.id);
        const [{ role: hadRole }] = await sql(`select role from public.profiles where id = '${QA_BOSS}'`);
        await sql(`update public.profiles set role = 'manager' where id = '${QA_BOSS}'`);
        let said4 = '';
        try {
          said4 = await tap(`om:${other.id}:me`);
        } finally {
          await sql(`update public.profiles set role = '${hadRole}' where id = '${QA_BOSS}'`);
        }
        expect(!(await row(other.id)).owner_id, 'took a task someone else gave');
        expect(/مو من مهامك|isn.t yours/.test(said4), `someone else's task: «${said4.slice(0, 120)}»`);
      } finally {
        if (session) await sql(`update public.account_sessions set account_id = '${session.account_id}', updated_at = '${session.updated_at}' where user_id = '${bossUser}'`);
        else await sql(`delete from public.account_sessions where user_id = '${bossUser}'`);
        await sql(`delete from public.profiles where id = '${twin.id}'`);
        await sql(`update public.profiles set phone = ${hadPhone ? `'${hadPhone}'` : 'null'} where id = '${QA_BOSS}'`);
      }
      return 'list, WhatsApp (other company open), old button';
    });
  } finally {
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list}); delete from public.followups where task_id in (${list}); delete from public.tasks where id in (${list})`);
    }
    if (chats.length) await sql(`delete from public.chats where id in (${chats.map((x) => `'${x}'`).join(',')})`);
  }
}
