// Owner, 2 Dec 2026: "It's messy here, I need to open new chat for new subject" (option A). One chat per subject: an old
// subject never leaks into a new one, everything lands in its own chat, another seat's chat is out of reach, older app
// versions keep working, nothing of the old thread is lost. Judged in the database.
import { randomUUID } from 'node:crypto';

export async function chatCases({ check, expect, fn, sql, rpc, jwt, ids }) {
  const { QA_BOSS, QA_ACCOUNT, QA_PHONE } = ids;
  const DEMO = 'c0000000-0000-4000-b000-000000000001'; // the seed demo company, never a customer's
  const secret = (await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'"))[0]?.s;
  const [them] = await sql(`select id from public.profiles where account_id = '${QA_ACCOUNT}' and id <> '${QA_BOSS}' and status = 'active' and manager_id = '${QA_BOSS}' limit 1`);
  const chats = [];
  const tasks = [];
  const chat = () => (chats.push(randomUUID()), chats.at(-1));
  const say = (message, chatId) => fn('muntej-chat', { message, source: 'text', lang: 'ar', ...(chatId ? { chat_id: chatId } : {}) }, jwt);
  const task = async (title) => {
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('${title}', '${them.id}', '${QA_BOSS}', 'in_progress', now() + interval '9 days') returning id, due_at`);
    tasks.push(t.id);
    return t;
  };
  // a chat that was just about this task
  const about = (chatId, t, title) =>
    sql(`insert into public.chats (id, profile_id) values ('${chatId}', '${QA_BOSS}') on conflict do nothing;
      insert into public.chat_messages (profile_id, chat_id, role, content) values ('${QA_BOSS}', '${chatId}', 'user', 'وش صار على ${title}؟');
      insert into public.chat_messages (profile_id, chat_id, role, content, task_id, created_at) values ('${QA_BOSS}', '${chatId}', 'assistant', '${title} ماشية.', '${t.id}', now() + interval '1 second')`);
  const due = async (id) => Date.parse((await sql(`select due_at from public.tasks where id = '${id}'`))[0].due_at);
  try {
    await check('chats', 'A new chat never changes the task of the old one («خلها الخميس» with nothing said)', async () => {
      const title = `QA subject ${Date.now()}`;
      const t = await task(title);
      await about(chat(), t, title);
      const before = await due(t.id);
      const r = await say('خلها الخميس', chat());
      expect((await due(t.id)) === before, 'the old chat’s task moved');
      const bot = r.messages?.at(-1);
      expect(bot?.action === 'none', `it did: ${bot?.action}`);
      expect(bot?.chat_id === chats.at(-1), 'the reply landed in another chat');
      return bot.content;
    });

    await check('chats', 'A new chat never closes a task nobody named («خلصتها»)', async () => {
      const title = `QA status ${Date.now()}`;
      const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('${title}', '${QA_BOSS}', '${QA_BOSS}', 'in_progress', now() - interval '1 hour') returning id`);
      tasks.push(t.id);
      const [{ before }] = await sql(`select count(*)::int before from public.activity_log where actor_id = '${QA_BOSS}' and action = 'task_status_changed'`);
      // everyday words name nothing (R111, R175)
      const [en] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('Prepare the QA report ${Date.now()}', '${QA_BOSS}', '${QA_BOSS}', 'in_progress', now() - interval '1 hour') returning id`);
      const [ar] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('مهمة QA ${Date.now()}', '${QA_BOSS}', '${QA_BOSS}', 'in_progress', now() - interval '1 hour') returning id`);
      tasks.push(en.id, ar.id);
      const r = await say('خلصتها', chat());
      await say('I finished the task', chat());
      await say('خلصت المهمة', chat());
      const [{ after }] = await sql(`select count(*)::int after from public.activity_log where actor_id = '${QA_BOSS}' and action = 'task_status_changed'`);
      expect(after === before, 'it changed a task’s status');
      // named, it still works
      await say(`خلصت ${title}`, chat());
      const [{ status }] = await sql(`select status from public.tasks where id = '${t.id}'`);
      expect(['done', 'submitted'].includes(status), `named, but ${status}`);
      return r.messages?.at(-1)?.content;
    });

    await check('chats', 'In its own chat, «خلها …» still changes the task it was about', async () => {
      const title = `QA same subject ${Date.now()}`;
      const t = await task(title);
      const c = chat();
      await about(c, t, title);
      const before = await due(t.id);
      await say('خلها بعد 3 أسابيع', c);
      expect((await due(t.id)) !== before, 'it did not change');
      return 'changed';
    });

    await check('chats', 'A card’s result lands in the card’s chat; a refused or a day-old card is not applied', async () => {
      const title = `QA card ${Date.now()}`;
      const t = await task(title);
      const c = chat();
      await about(c, t, title);
      const [card] = await sql(`select id from public.chat_messages where chat_id = '${c}' and role = 'assistant'`);
      const tap = (patch) => fn('muntej-chat', { apply: { task_id: t.id, patch }, lang: 'ar', card_id: card.id }, jwt).catch((e) => ({ error: String(e.message ?? e) }));
      const r = await tap({ priority: 'high' });
      expect(r.messages?.at(-1)?.chat_id === c, `landed in ${r.messages?.at(-1)?.chat_id ?? r.error}`);
      await rpc('refuse_card', { p_message: card.id }, jwt);
      const [{ refused_at }] = await sql(`select refused_at from public.chat_messages where id = '${card.id}'`);
      expect(!!refused_at, '«مو هذي» was not remembered');
      await tap({ priority: 'low' });
      await sql(`update public.chat_messages set refused_at = null, created_at = now() - interval '25 hours' where id = '${card.id}'`);
      await tap({ priority: 'low' });
      const [{ priority }] = await sql(`select priority from public.tasks where id = '${t.id}'`);
      expect(priority === 'high', `the stale card was applied: ${priority}`);
      return 'own chat, stale refused';
    });

    await check('chats', 'Another person’s or another company’s chat can’t be written or read', async () => {
      const [other] = await sql(`select id from public.profiles where account_id = '${DEMO}' and status <> 'deleted' limit 1`);
      const [c] = await sql(`insert into public.chats (profile_id, title) values ('${other.id}', 'QA other') returning id`);
      chats.push(c.id);
      const r = await say('وش المتأخر؟', c.id).catch((e) => ({ error: String(e.message ?? e) }));
      const [{ n }] = await sql(`select count(*)::int n from public.chat_messages where chat_id = '${c.id}'`);
      expect(n === 0 && !r.messages?.length, `wrote ${n} rows`);
      const [{ u }] = await sql(`select user_id u from public.profiles where id = '${QA_BOSS}'`);
      const rows = await sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true);
        select id from public.chats where id = '${c.id}' or id in ('${chats[0]}');`);
      // (his own chat is read in the same breath, so an empty answer can’t pass for the wrong reason)
      expect(rows.some((x) => x.id === chats[0]), 'his own chat is not readable');
      expect(!rows.some((x) => x.id === c.id), 'another company’s chat is readable');
      return 'refused';
    });

    await check('chats', 'The list holds his chats, and says which one waits for his confirm', async () => {
      const c = chat();
      await sql(`insert into public.chats (id, profile_id) values ('${c}', '${QA_BOSS}');
        insert into public.chat_messages (profile_id, chat_id, role, content) values ('${QA_BOSS}', '${c}', 'user', 'QA list');
        insert into public.chat_messages (profile_id, chat_id, role, content, payload, created_at) values ('${QA_BOSS}', '${c}', 'assistant', 'QA?', '{"bulk_proposal": {}}', now() + interval '1 second')`);
      const mine = async () => (await rpc('my_chats', {}, jwt)).find((x) => x.id === c);
      const row = await mine();
      expect(row?.waiting === true && row.title === 'QA list', JSON.stringify(row));
      const [m] = await sql(`select id from public.chat_messages where chat_id = '${c}' and role = 'assistant'`);
      await rpc('refuse_card', { p_message: m.id }, jwt);
      expect((await mine())?.waiting === false, 'refused, and it still waits');
      return 'listed';
    });

    await check('chats', 'An older app (no chat id) keeps working: its message goes to the newest chat', async () => {
      const r = await say('وش المتأخر؟');
      const c = r.messages?.at(-1)?.chat_id;
      const [row] = await sql(`select kind, profile_id from public.chats where id = '${c}'`);
      expect(row?.kind === 'app' && row.profile_id === QA_BOSS, JSON.stringify(row));
      return 'newest chat';
    });

    await check('chats', 'Nothing of the old thread is lost: every message has a chat of its own seat', async () => {
      const [{ lost, wrong }] = await sql(`select count(*) filter (where m.chat_id is null)::int lost, count(*) filter (where c.profile_id is distinct from m.profile_id and m.chat_id is not null)::int wrong
        from public.chat_messages m left join public.chats c on c.id = m.chat_id`);
      expect(lost === 0 && wrong === 0, `${lost} without a chat, ${wrong} in someone else’s`);
      return 'all there';
    });

    await check('chats', 'WhatsApp «موضوع جديد» starts clean and never becomes the answer it was waiting for', async () => {
      const title = `QA wa subject ${Date.now()}`;
      const t = await task(title);
      const [{ phone }] = await sql(`select phone from public.profiles where id = '${QA_BOSS}'`);
      const number = QA_PHONE;
      await sql(`update public.profiles set phone = '${number}' where id = '${QA_BOSS}'`);
      try {
        await sql(`insert into public.wa_pending (key, profile_id, body) values ('cm:${QA_BOSS}', '${QA_BOSS}', '{"task_id":"${t.id}"}') on conflict (key) do update set body = excluded.body, created_at = now()`);
        const out = await fn('whatsapp', { simulate: { from: number, text: 'موضوع جديد' } }, null, { 'x-cron-secret': secret });
        const said = (out.sent ?? []).map((m) => m.text?.body ?? '').join(' | ');
        expect(/موضوع جديد 👌/.test(said), `said: ${said.slice(0, 120)}`);
        const [{ waits }] = await sql(`select count(*)::int waits from public.wa_pending where key = 'cm:${QA_BOSS}'`);
        expect(waits === 0, 'still waiting for the old answer');
        const [{ n }] = await sql(`select count(*)::int n from public.activity_log where task_id = '${t.id}' and created_at > now() - interval '2 minutes' and action ilike '%comment%'`);
        expect(n === 0, 'it became a comment');
        // with words after it, they are the first message, in WhatsApp’s own chat
        await fn('whatsapp', { simulate: { from: number, text: 'موضوع جديد: كم مهمة عند سعد؟' } }, null, { 'x-cron-secret': secret });
        const [first] = await sql(`select c.id, c.kind, m.content, c.fresh_at <= m.created_at as after from public.chat_messages m join public.chats c on c.id = m.chat_id
          where m.profile_id = '${QA_BOSS}' and m.role = 'user' and m.payload ->> 'channel' = 'whatsapp' and m.created_at > now() - interval '3 minutes' order by m.created_at desc limit 1`);
        expect(first?.kind === 'whatsapp' && first.after && /^كم مهمة/.test(first.content), JSON.stringify(first));
        // what was said there over a day ago is not read: «خلها …» never moves that task
        const old = await task(`QA wa old ${Date.now()}`);
        await sql(`update public.chats set fresh_at = null where id = '${first.id}'; delete from public.chat_messages where chat_id = '${first.id}' and created_at > now() - interval '24 hours';
          insert into public.chat_messages (profile_id, chat_id, role, content, task_id, created_at) values ('${QA_BOSS}', '${first.id}', 'assistant', 'QA wa old', '${old.id}', now() - interval '30 hours')`);
        const was = await due(old.id);
        await fn('whatsapp', { simulate: { from: number, text: 'خلها الخميس' } }, null, { 'x-cron-secret': secret });
        expect((await due(old.id)) === was, 'a day-old WhatsApp subject was changed');
        return said;
      } finally {
        await sql(`update public.profiles set phone = ${phone ? `'${phone}'` : 'null'} where id = '${QA_BOSS}'`);
      }
    });
  } finally {
    if (tasks.length) {
      const list = tasks.map((x) => `'${x}'`).join(',');
      await sql(`delete from public.alerts where task_id in (${list}); delete from public.tasks where id in (${list})`);
    }
    if (chats.length) await sql(`delete from public.chats where id in (${chats.map((x) => `'${x}'`).join(',')})`);
  }
}
