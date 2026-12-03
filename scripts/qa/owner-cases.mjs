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
  const draft = async (title) => {
    const chatId = randomUUID();
    chats.push(chatId);
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, source, due_at)
      values ('${title}', null, '${QA_BOSS}', 'draft', 'text', date_trunc('week', now() at time zone 'Asia/Riyadh') + interval '13 days 10 hours' - interval '3 hours') returning id, due_at`);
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
      const t = await draft(`اجتماع مع فيصل الأحد QA${Date.now() % 100000}`);
      const [{ before }] = await sql(`select count(*)::int before from public.tasks where assigner_id = '${QA_BOSS}' and status <> 'cancelled' and created_at > now() - interval '1 hour'`);
      const r = await say('احتاج احد يسويلي اجتماع مع فيصل الأحد القادم', t.chatId);
      const [{ after }] = await sql(`select count(*)::int after from public.tasks where assigner_id = '${QA_BOSS}' and status <> 'cancelled' and created_at > now() - interval '1 hour'`);
      expect(after === before, `a second task: «${r.messages?.at(-1)?.content}»`);
      return r.messages?.at(-1)?.content;
    });

    await check('chats', '«خل الاجتماع ١٠ الصبح» when it is already 10 says so, never «عدّلت»', async () => {
      const t = await draft(`QA اجتماع الأحد ${Date.now()}`);
      const r = await say('خل الاجتماع ١٠ الصبح', t.chatId);
      const now = await row(t.id);
      const bot = r.messages?.at(-1);
      expect(Date.parse(now.due_at) === Date.parse(t.due_at), `the time moved to ${now.due_at}`);
      expect(!/^(تم|عدلت|عدّلت|غيرت|غيّرت)/.test((bot?.content ?? '').trim()), `claims a change: «${bot?.content}»`);
      return bot.content;
    });

  } finally {
    if (made.length) {
      const list = made.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list}); delete from public.tasks where id in (${list})`);
    }
    if (chats.length) await sql(`delete from public.chats where id in (${chats.map((x) => `'${x}'`).join(',')})`);
  }
}
