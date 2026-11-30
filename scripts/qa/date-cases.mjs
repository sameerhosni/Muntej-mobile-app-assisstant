// The owner, 30 Nov 2026 (screenshot of his task page): «كان موعدها الخميس 26 نوفمبر، وأجّلتها للاثنين 30 نوفمبر» and
// then again to Tuesday, with no reminder and nobody's OK ("you changed the deadline without any approval from the
// owner"). The task came from Google Chat, so it looked self-given and the autopilot moved it instead of chasing.
// Judged in the database: Saree3 never moves a date by himself, he reminds; an objective's new dates tell each person;
// an old move can be put back with one tap; your own task's date can be set by you.
export async function dateCases({ check, expect, fn, sql, jwt, ids, rpc }) {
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

    await check('dates', 'You can set your own task’s new date (no giver), as WhatsApp «📅 موعد جديد» does', async () => {
      const t = await task({ title: `QA own date ${Date.now()}`, owner_id: QA_BOSS, assigner_id: null, status: 'in_progress', due_at: new Date(Date.now() - 86_400_000).toISOString() });
      const want = new Date(Date.now() + 2 * 86_400_000).toISOString();
      await rpc('answer_task_detail', { p_task: t.id, p_what: 'due', p_due: want }, jwt);
      const [now] = await sql(`select due_at from public.tasks where id = '${t.id}'`);
      expect(Date.parse(now.due_at) === Date.parse(want), `the date is ${now.due_at}`);
      return 'set';
    });
  } finally {
    if (made.length) await sql(`delete from public.tasks where id in (${made.map((x) => `'${x}'`).join(',')})`);
    if (objective) await sql(`delete from public.objectives where id = '${objective}'`);
  }
}
