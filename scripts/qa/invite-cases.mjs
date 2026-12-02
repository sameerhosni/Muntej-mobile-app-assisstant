// The owner's employee, 4 Nov: "I downloaded the app, but never found any notification to join". He already had a
// login, so nothing was sent and his new company sat silently in Settings. Someone in a second company plays him: the
// demo company's Faisal (every channel off there, so no real phone rings). Judged against the database, like cases.mjs.
export async function inviteCases({ check, expect, fn, sql, jwt, ids, jwtFor, rpc }) {
  const { QA_ACCOUNT, QA_BOSS } = ids;
  const DEMO = 'c0000000-0000-4000-b000-000000000001';
  const HIM = 'c0000000-0000-4000-b000-000000000011';
  const EMAIL = 'faisal@demo.muntej.test';
  const tidy = () =>
    sql(`delete from public.profiles where account_id = '${QA_ACCOUNT}' and (lower(email) in ('${EMAIL}', 'qa-nobody@qa.muntej.test') or full_name like 'QA invite %');
         delete from public.alerts where profile_id = '${HIM}' and kind = 'added_to_company';`);
  await tidy();
  const hisJwt = await jwtFor(HIM, DEMO);
  await rpc('switch_account', { p_account: DEMO }, hisJwt);
  let seat = null;
  let nobody = null;
  try {
    await check('invites', 'Someone with a login is told when added to a company', async () => {
      seat = await rpc('upsert_person', { p: { full_name: 'QA invite Faisal', email: EMAIL, role: 'employee', manager_id: QA_BOSS } }, jwt);
      const [a] = await sql(`select title, title_ar from public.alerts where profile_id = '${HIM}' and kind = 'added_to_company' and subject_id = '${seat}'`);
      expect(a, 'no alert reached his current company');
      expect(a.title_ar, 'no Arabic text');
      const [i] = await sql(`select channel, status from public.invites where profile_id = '${seat}' order by sent_at desc limit 1`);
      expect(i?.channel === 'app' && i?.status === 'sent', `the manager sees ${JSON.stringify(i)}, not "told in the app"`);
      return a.title;
    });
    await check('invites', 'His app offers the new company', async () => {
      const list = await rpc('my_new_companies', {}, hisJwt);
      expect(list.some((c) => c.account_id === QA_ACCOUNT), `offered ${JSON.stringify(list)}`);
      return 'offered';
    });
    await check('invites', 'Opening it makes him active and tells the manager', async () => {
      await rpc('switch_account', { p_account: QA_ACCOUNT }, hisJwt);
      const [p] = await sql(`select status from public.profiles where id = '${seat}'`);
      expect(p.status === 'active', `still ${p.status}`);
      const [i] = await sql(`select status from public.invites where profile_id = '${seat}' order by sent_at desc limit 1`);
      expect(i.status === 'joined', `invite is ${i.status}`);
      const told = await sql(`select id from public.alerts where profile_id = '${QA_BOSS}' and kind = 'member_joined' and subject_id = '${seat}'`);
      expect(told.length === 1, `the manager got ${told.length} joined alerts`);
      expect(!(await rpc('my_new_companies', {}, hisJwt)).length, 'still offered after opening it');
      return 'active';
    });
    await check('invites', 'An employee can’t get a colleague’s join link', async () => {
      nobody = await rpc('upsert_person', { p: { full_name: 'QA invite Nobody', role: 'employee', manager_id: QA_BOSS } }, jwt);
      const r = await fn('invite', { link: { person_id: nobody } }, hisJwt).catch((e) => e);
      expect(r instanceof Error && /403/.test(r.message), `answered ${r?.message ?? JSON.stringify(r)}`);
      return 'refused';
    });
    await check('invites', 'Someone with no email or mobile joins with a shared link', async () => {
      const { url } = await fn('invite', { link: { person_id: nobody } }, jwt);
      const token = new URL(url).searchParams.get('t');
      expect(token, `no token in ${url}`);
      const { token_hash } = await fn('phone-auth', { action: 'redeem', token });
      expect(token_hash, 'no sign-in');
      const [p] = await sql(`select status, email, user_id from public.profiles where id = '${nobody}'`);
      expect(p.user_id && p.status === 'active', `after the link: ${JSON.stringify(p)}`);
      expect(!p.email, 'the internal address leaked into their profile');
      const [n] = await sql(`select count(*)::int c from public.profiles where user_id = '${p.user_id}'`);
      expect(n.c === 1, `a stray company was made for them (${n.c} seats)`);
      const [i] = await sql(`select channel from public.invites where profile_id = '${nobody}' order by sent_at desc limit 1`);
      expect(i.channel === 'link', `invite channel ${i.channel}`);
      return 'joined';
    });
    await check('invites', 'No join link for someone who already signs in', async () => {
      const r = await fn('invite', { link: { person_id: seat } }, jwt).catch((e) => e);
      expect(r instanceof Error && /400/.test(r.message), `answered ${r?.message ?? JSON.stringify(r)}`);
      return 'refused';
    });
    // the owner, 2 Dec 2026: "let supermuntej to login using otp to be received in my email" (no password). Judged on a
    // QA username, never the real one; the emails go to Resend's own test address. (one address's calls: at most 13 of 20 / 15 min)
    await check('invites', 'The staff sign-in needs only the emailed code: wrong codes are capped across codes, nothing shows the email', async () => {
      const NAME = 'qa-staff';
      const clear = () => sql(`delete from public.super_logins where username = '${NAME}'; delete from public.auth_attempts where key like 'admin:${NAME}%' or key like 'admin-day:${NAME}%' or key like 'admin-verify:${NAME}%' or key like 'admin-verify-day:${NAME}%'`);
      const [{ user_id }] = await sql(`select user_id from public.profiles where id = '${QA_BOSS}'`);
      const setCode = (code) => sql(`update public.super_logins set code_hash = encode(sha256(convert_to('${NAME}:${code}', 'utf8')), 'hex'), code_expires_at = now() + interval '10 minutes', code_tries = 0 where username = '${NAME}'`);
      const verify = (code) => fn('admin-login', { action: 'verify', username: NAME, code }).catch((e) => e);
      await clear();
      const since = (await sql('select now() as t'))[0].t;
      try {
        await sql(`insert into public.super_logins (username, user_id, password_hash, notify_email, notify_phone) values ('${NAME}', '${user_id}', 'none', 'delivered@resend.dev', null)`);
        const sent = await fn('admin-login', { action: 'start', username: NAME });
        expect(sent.sent && !JSON.stringify(sent).includes('@'), `start answered ${JSON.stringify(sent)}`);
        const unknown = await fn('admin-login', { action: 'start', username: 'qa-staff-nobody' });
        expect(JSON.stringify(unknown) === JSON.stringify(sent), `an unknown username is told apart: ${JSON.stringify(unknown)}`);
        const [made] = await sql(`select code_hash is not null and code_expires_at > now() as ok from public.super_logins where username = '${NAME}'`);
        expect(made.ok, 'no code was made');
        // no live code: refused, and never counted against the owner
        await sql(`update public.super_logins set code_hash = null, code_expires_at = null where username = '${NAME}'`);
        expect(/401/.test((await verify('111111')).message ?? ''), 'a try with no live code was not refused');
        const counted = async () => (await sql(`select count(*)::int n from public.auth_attempts where key = 'admin-verify-day:${NAME}'`))[0].n;
        expect((await counted()) === 0, 'a try with no live code was counted');
        // the right code signs in, once, and it is written down
        await setCode('483920');
        const ok = await verify('483920');
        expect(ok.token_hash, `the right code answered ${ok.message ?? JSON.stringify(ok)}`);
        expect(/401/.test((await verify('483920')).message ?? ''), 'a used code signed in again');
        const [log] = await sql(`select count(*)::int n from public.activity_log a join public.profiles p on p.id = a.actor_id where a.action = 'admin_login' and p.user_id = '${user_id}' and a.created_at >= '${since}'`);
        expect(log.n === 1, `${log.n} sign-in rows`);
        // sent together: only the compared ones stay counted
        await setCode('483923');
        const burst = await Promise.all(['000001', '000002', '000003', '000004', '000005'].map(verify));
        const compared = burst.filter((b) => /401/.test(b.message ?? '')).length;
        expect(compared >= 1 && burst.every((b) => /401|429/.test(b.message ?? '')), `together: ${burst.map((b) => b.message ?? 'in').join(' / ')}`);
        expect((await counted()) === compared, `${await counted()} counted, ${compared} compared`);
        await sql(`delete from public.auth_attempts where key like 'admin-verify%:${NAME}%'`);
        // wrong tries count across codes: a new code doesn't give new ones
        await setCode('483921');
        expect(/401/.test((await verify('000000')).message ?? ''), 'a wrong code was not refused');
        expect((await counted()) === 1, `${await counted()} wrong tries counted, not 1 (a right code must not count)`);
        await sql(`insert into public.auth_attempts (key) select 'admin-verify-day:${NAME}' from generate_series(1, 99)`);
        await setCode('483922');
        expect(/429/.test((await verify('483922')).message ?? ''), 'a new code gave new tries');
        expect((await counted()) === 100, 'a refused call was counted: the wait would never end');
        return 'code only, one use, capped';
      } finally {
        await clear();
        await sql(`delete from public.activity_log a using public.profiles p where p.id = a.actor_id and a.action = 'admin_login' and p.user_id = '${user_id}' and a.created_at >= '${since}'`);
      }
    });
  } finally {
    await rpc('switch_account', { p_account: DEMO }, hisJwt).catch(() => {});
    const users = nobody ? await sql(`select user_id from public.profiles where id = '${nobody}' and user_id is not null`) : [];
    await tidy().catch(() => {});
    for (const u of users) await sql(`delete from auth.users where id = '${u.user_id}'`).catch(() => {});
  }
}
