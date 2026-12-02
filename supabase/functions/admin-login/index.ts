// admin-login — the super admin's own way in (owner, 2 Nov; code only since 2 Dec 2026): username (supermuntej), then a
// 6-digit code sent to their email, nothing else. Their sign-in user has an internal address no code can reach, so
// their real email is free for normal accounts. Table super_logins (server-only; its password_hash is no longer read).
// Anyone can ask for a code, so: the answer never shows the email or whether the username exists, the wrong codes are
// capped across codes (a new code doesn't give new tries, R181), and a stranger's calls don't lock the owner out: tight
// limits are per address, a refused call or one with no live code is never counted, setup clears the counters (R182).
//   POST { action:'start', username }            → { sent, to }         (code valid 10 min, 5 tries)
//   POST { action:'verify', username, code }     → { token_hash }       (app: verifyOtp({ token_hash, type:'magiclink' }))
//   POST { action:'setup', username, user_id, notify_email, notify_phone? } with x-cron-secret
//        → moves the sign-in user to <username>@admin.muntej.invalid and emails notify_email how to sign in
import { HttpError, json, serve } from '../_shared/http.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { adminClient } from '../_shared/push.ts';
import { newPin, sha256 } from '../_shared/phone-session.ts';
import { sendEmail } from '../_shared/email.ts';

const INTERNAL_DOMAIN = 'admin.muntej.invalid';

/** constant-time compare of two hex strings */
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const WAIT = 'Too many tries, try again in an hour';

/** Counts this call on every limit, or refuses it. Written first and counted after, so calls sent together can't all slip
 *  under a limit; a refused call takes its own rows back, so it never extends the wait (R182). → undo() */
async function countCall(admin: SupabaseClient, limits: [key: string, max: number, minutes: number][]) {
  // this call's own moment, to the microsecond, so it deletes only its own rows
  const at = new Date().toISOString().replace('Z', `${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}Z`);
  const keys = limits.map(([key]) => key);
  const undo = async () => {
    const { error } = await admin.from('auth_attempts').delete().in('key', keys).eq('at', at);
    if (error) console.error('admin-login: a counted call could not be taken back', error.message);
  };
  const { error: notCounted } = await admin.from('auth_attempts').insert(keys.map((key) => ({ key, at })));
  if (notCounted) throw new HttpError(500, 'Could not check the limit');
  for (const [key, max, minutes] of limits) {
    const since = new Date(Date.now() - minutes * 60_000).toISOString();
    const { count, error } = await admin.from('auth_attempts').select('key', { count: 'exact', head: true }).eq('key', key).gte('at', since);
    if (error || count === null) {
      await undo();
      throw new HttpError(500, 'Could not check the limit');
    }
    if (count > max) {
      await undo();
      throw new HttpError(429, WAIT);
    }
  }
  return undo;
}

/** what start always answers: no email in it, not even a masked one (apps before 2 Dec 2026 print `to`) */
const SENT = { sent: true, to: '••••••' };

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'POST only');
  const body = (await req.json().catch(() => ({}))) as Record<string, string | undefined>;
  const username = String(body.username ?? '').trim().toLowerCase();
  const admin = adminClient();
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';

  if (body.action === 'setup') {
    const secret = Deno.env.get('CRON_SECRET');
    if (!secret || req.headers.get('x-cron-secret') !== secret) throw new HttpError(401, 'Not allowed');
    const userId = String(body.user_id ?? '');
    const notifyEmail = String(body.notify_email ?? '').trim().toLowerCase();
    if (!username || !userId || !notifyEmail.includes('@')) throw new HttpError(400, 'username, user_id, notify_email needed');
    const internal = `${username}@${INTERNAL_DOMAIN}`;
    const moved = await admin.auth.admin.updateUserById(userId, { email: internal, email_confirm: true });
    if (moved.error) throw new HttpError(500, `Could not move the sign-in: ${moved.error.message}`);
    await admin.from('profiles').update({ email: internal }).eq('user_id', userId);
    const { error } = await admin.from('super_logins').upsert({
      username,
      user_id: userId,
      password_hash: 'none',
      notify_email: notifyEmail,
      notify_phone: body.notify_phone ?? null,
      code_hash: null,
      code_tries: 0,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new HttpError(500, error.message);
    // the way back in when someone filled the counters
    for (const k of ['admin', 'admin-verify']) await admin.from('auth_attempts').delete().like('key', `${k}:${username}:%`);
    await admin.from('auth_attempts').delete().in('key', [`admin-day:${username}`, `admin-verify-day:${username}`]);
    const delivered = await sendEmail(
      notifyEmail,
      'Your Muntej super admin sign-in',
      `<p>Your Muntej super admin sign-in:</p><p>Username: <b>${username}</b></p><p>Each time you sign in, a 6-digit code is sent to this email.</p>`,
      `Your Muntej super admin sign-in\nUsername: ${username}\nEach time you sign in, a 6-digit code is sent to this email.`,
    );
    return json({ ok: true, delivered });
  }

  if (!username) throw new HttpError(400, 'Enter your username');
  await countCall(admin, [[`admin-ip:${ip}`, 20, 15]]);
  const { data: row } = await admin.from('super_logins').select('*').eq('username', username).maybeSingle();

  if (body.action === 'start') {
    // 6 codes in 15 minutes from one address, 60 a day in all: the inbox is never flooded
    await countCall(admin, [[`admin:${username}:${ip}`, 6, 15], [`admin-day:${username}`, 60, 1440]]);
    if (!row) return json(SENT);
    const code = newPin();
    const { error } = await admin
      .from('super_logins')
      .update({ code_hash: await sha256(`${username}:${code}`), code_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(), code_tries: 0 })
      .eq('username', username);
    if (error) throw new HttpError(500, 'Could not make the code');
    const mailed = await sendEmail(
      row.notify_email,
      `Muntej sign-in code: ${code}`,
      `<p>Your Muntej super admin sign-in code:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>It works for 10 minutes. If this wasn't you, ignore it: nobody gets in without the code.</p>`,
      `Your Muntej super admin sign-in code: ${code}\nIt works for 10 minutes. If this wasn't you, ignore it: nobody gets in without the code.`,
    );
    if (!mailed) throw new HttpError(502, 'The code could not be emailed, try again');
    return json(SENT);
  }

  if (body.action === 'verify') {
    if (!row?.code_hash || !row.code_expires_at || Date.parse(row.code_expires_at) < Date.now() || row.code_tries >= 5)
      throw new HttpError(401, 'That code has expired, sign in again');
    // across codes: a new code never gives new tries (100 a day in all, of 900,000 codes)
    const undo = await countCall(admin, [[`admin-verify:${username}:${ip}`, 10, 60], [`admin-verify-day:${username}`, 100, 1440]]);
    // the try is taken before the code is compared, so tries sent together never get more than 5
    const { data: taken } = await admin
      .from('super_logins')
      .update({ code_tries: row.code_tries + 1 })
      .eq('username', username)
      .eq('code_hash', row.code_hash)
      .eq('code_tries', row.code_tries)
      .select('username');
    if (!taken?.length) {
      await undo(); // another call took this try: this code was never compared
      throw new HttpError(429, WAIT);
    }
    if (!same(row.code_hash, await sha256(`${username}:${String(body.code ?? '').replace(/\D/g, '')}`))) throw new HttpError(401, 'That code is not right');
    // a right code is not a wrong try
    await undo();
    // one sign-in per code
    const { data: used } = await admin
      .from('super_logins')
      .update({ code_hash: null, code_expires_at: null, code_tries: 0 })
      .eq('username', username)
      .eq('code_hash', row.code_hash)
      .select('username');
    if (!used?.length) throw new HttpError(401, 'That code has expired, sign in again');
    const { data: u } = await admin.auth.admin.getUserById(row.user_id);
    const email = u?.user?.email;
    if (!email) throw new HttpError(500, 'Could not sign you in');
    const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
    const tokenHash = link.data?.properties?.hashed_token;
    if (link.error || !tokenHash) throw new HttpError(500, 'Could not sign you in');
    const { data: me } = await admin.from('profiles').select('id').eq('user_id', row.user_id).order('created_at').limit(1).maybeSingle();
    if (me)
      await admin.from('activity_log').insert({
        actor_type: 'user',
        actor_id: me.id,
        subject_id: me.id,
        action: 'admin_login',
        summary: 'Super admin signed in (email code)',
        summary_ar: 'دخل المشرف العام (رمز الإيميل)',
        reason: `From ${ip}`,
        undoable: false,
      });
    // every sign-in is told to the owner's email
    const from = ip.replace(/[^0-9a-fA-F.:]/g, '').slice(0, 45);
    const when = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
    const told = await sendEmail(
      row.notify_email,
      'Muntej: the super admin signed in',
      `<p>The super admin signed in to Muntej.</p><p>${when} (Riyadh time), from ${from}</p><p>If this wasn't you, change your email password now.</p>`,
      `The super admin signed in to Muntej.\n${when} (Riyadh time), from ${from}\nIf this wasn't you, change your email password now.`,
    );
    if (!told) console.error('admin-login: sign-in alert not sent');
    return json({ token_hash: tokenHash });
  }
  throw new HttpError(400, 'Unknown action');
});
