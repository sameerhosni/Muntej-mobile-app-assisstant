// connect — linking a person's own tools to Muntej (OAuth 2.0 with PKCE). The tokens stay on the server, encrypted.
//   POST { action: 'providers' }                      → which tools can be connected on this server (credentials set)
//   POST { action: 'token', provider, token }         → connect with a personal API token (ClickUp …), first read now
//   POST { action: 'start', provider, redirect }      → the tool's sign-in page URL (the app opens it in the browser)
//   GET  /connect/callback?code&state                 → the tool sends the person back here; we save the connection
//                                                       and send them on to `redirect` (?connected=… or ?error=…)
//   POST { action: 'disconnect', provider }           → forget the connection and its tokens
//   POST { action: 'read', provider, id? }            → start reading now; answers at once, the app follows connections.reading
//   POST { action: 'sync', provider }                 → (older apps) check that tool right now and wait for the whole read
//   POST { action: 'targets', provider }              → lists / projects tasks can be sent to
//   POST { action: 'settings', provider, import_on?, export_on?, export_target? } → the two switches + where tasks go
//   GET  /connect/grant?s=…                           → (meetings, backlog 3.00f) Google's page asking only for
//                                                       calendar.events on the first «أرسل الدعوة»; the callback checks
//                                                       it was really ticked and sends the meeting that waited for it
import { getCaller, HttpError, json, serve } from '../_shared/http.ts';
import { adminClient } from '../_shared/push.ts';
import {
  ALL_PROVIDERS,
  CALLBACK_URL,
  challengeOf,
  open,
  PROVIDERS,
  randomToken,
  seal,
  claimRead,
  readConnection,
  runRead,
  type ProviderId,
  type SyncResult,
} from '../_shared/connections.ts';

declare const EdgeRuntime: { waitUntil: (p: Promise<unknown>) => void } | undefined;

/** the numbers of a read someone else started, once it ends (up to ~2 min, then what it has so far) */
async function waitForRead(admin: ReturnType<typeof adminClient>, connId: string): Promise<SyncResult> {
  for (let i = 0; i < 60; i++) {
    const { data } = await admin.from('connections').select('reading').eq('id', connId).maybeSingle();
    const r = (data?.reading ?? null) as { state?: string; read?: number; tasks?: number; error?: string } | null;
    if (!r || r.state !== 'reading' || i === 59)
      return { read: r?.read ?? 0, tasks: r?.tasks ?? 0, sent: 0, closedHere: 0, closedThere: 0, updated: 0, ...(r?.state === 'failed' && r.error ? { error: r.error } : {}) };
    await new Promise((res) => setTimeout(res, 2000));
  }
  return { read: 0, tasks: 0, sent: 0, closedHere: 0, closedThere: 0, updated: 0 };
}
import { directoryAuthorizeUrl, directoryConfigured, directoryDraft, isDirectory } from '../_shared/directory.ts';
import { canWrite, WRITE_SCOPE } from '../_shared/gcal.ts';
import { DIRECTORY_SCOPE } from '../_shared/providers/google.ts';
import { sendAfterGrant } from '../_shared/meetings.ts';

/** the "send invites" permission (calendar.events) link waits longer than a sign-in: it can sit in WhatsApp a while */
const GRANT_TTL_MS = 30 * 60_000;
/** a plain page (Supabase serves function pages as text): where a WhatsApp tap on «اسمح بالإرسال» ends */
const plainPage = (line: string) => new Response(`${line}\n\nارجع لمنتج أو للواتساب. · Go back to Muntej or WhatsApp.`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/** GET /connect/grant?s=… → Google's page asking only for calendar.events, for the account the meeting goes out from */
async function grant(req: Request): Promise<Response> {
  const admin = adminClient();
  const s = new URL(req.url).searchParams.get('s') ?? '';
  const { data: st } = await admin.from('oauth_states').select('*').eq('state', s).eq('purpose', 'cal_grant').maybeSingle();
  if (!st || Date.now() - Date.parse(st.created_at as string) > GRANT_TTL_MS)
    return plainPage('هالرابط انتهى. اضغط «أرسل الدعوة» مرة ثانية. · This link expired: tap Send invite again.');
  const { data: conn } = await admin.from('connections').select('account_label').eq('id', st.connection_id).maybeSingle();
  const google = PROVIDERS.google!;
  return Response.redirect(
    google.authorizeUrl({
      state: s,
      redirectUri: CALLBACK_URL,
      challenge: await challengeOf(st.verifier as string),
      extraScopes: [WRITE_SCOPE],
      loginHint: (conn?.account_label as string | null) ?? undefined,
    }),
    302,
  );
}

const STATE_TTL_MS = 10 * 60_000;
/** only back into the app (deep link / Expo Go / the local web preview): never an open redirect */
const allowedRedirect = (r: string) => /^(muntej|exp|exps):\/\//.test(r) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(r);
const withParams = (url: string, params: Record<string, string>) => `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;
const NAME: Record<ProviderId, string> = {
  microsoft: 'Microsoft 365',
  google: 'Google',
  slack: 'Slack',
  jira: 'Jira',
  clickup: 'ClickUp',
  trello: 'Trello',
  notion: 'Notion',
  azure_devops: 'Azure DevOps',
};

// email tools: a person can sign in with up to 3 email accounts (work, personal, Outlook…)
const EMAIL_TOOLS: ProviderId[] = ['google', 'microsoft'];
const MAX_EMAIL_ACCOUNTS = 3;

async function callback(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const admin = adminClient();
  const state = url.searchParams.get('state') ?? '';
  const { data: st } = await admin.from('oauth_states').select('*').eq('state', state).maybeSingle();
  if (!st) return new Response('This sign-in link expired. Go back to Muntej and tap Connect again.', { status: 400 });
  await admin.from('oauth_states').delete().eq('state', state);
  // the "send invites" permission asked from WhatsApp has no app to go back to: a plain page says what happened
  const back = (params: Record<string, string>, line?: string) =>
    st.redirect === 'page:' ? plainPage(line ?? (params.error ? 'ما تم. جرّب مرة ثانية. · That didn’t work, try again.' : '✓')) : Response.redirect(withParams(st.redirect as string, params), 302);
  if (st.purpose === 'cal_grant') return await calGrant(admin, st, url, back);
  // a one-time look at the company directory (Build your team → Connect your system): a team draft, no connection kept
  if (isDirectory(st.provider as string)) {
    if (Date.now() - Date.parse(st.created_at as string) > STATE_TTL_MS) return back({ error: 'expired' });
    const dcode = url.searchParams.get('code');
    if (!dcode) return back({ error: url.searchParams.get('error') ?? 'cancelled' });
    try {
      const id = await directoryDraft(admin, st.provider as 'microsoft_directory' | 'google_directory', st.profile_id as string, {
        code: dcode,
        redirectUri: CALLBACK_URL,
        verifier: st.verifier as string,
      });
      return back({ id });
    } catch (e) {
      console.error('directory read failed', st.provider, (e as Error).message);
      return back({ error: (e as Error).message === 'needs_admin' ? 'needs_admin' : 'failed' });
    }
  }
  const provider = PROVIDERS[st.provider as ProviderId];
  if (!provider) return back({ error: 'not_available' });
  if (Date.now() - Date.parse(st.created_at as string) > STATE_TTL_MS) return back({ error: 'expired' });
  const code = url.searchParams.get('code');
  if (!code) return back({ error: url.searchParams.get('error') ?? 'cancelled' });

  try {
    const tokens = await provider.exchange({ code, redirectUri: CALLBACK_URL, verifier: st.verifier as string });
    const account = await provider.account(tokens);
    // email accounts: up to MAX_EMAIL_ACCOUNTS per person (signing in again with the same one just refreshes it)
    if (EMAIL_TOOLS.includes(st.provider as ProviderId)) {
      const { data: mine } = await admin
        .from('connections')
        .select('provider, account_label')
        .eq('profile_id', st.profile_id)
        .in('provider', EMAIL_TOOLS);
      const again = (mine ?? []).some((c) => c.provider === st.provider && c.account_label === account.label);
      if (!again && (mine ?? []).length >= MAX_EMAIL_ACCOUNTS) return back({ error: 'limit' });
    }
    // signing in again keeps what the reads remember (since, what was done …): the new sign-in's facts go on top
    // (it used to replace the whole cursor, so every re-sign-in read everything again)
    const { data: old } = await admin
      .from('connections')
      .select('cursor')
      .eq('profile_id', st.profile_id)
      .eq('provider', st.provider)
      .eq('account_label', account.label)
      .maybeSingle();
    const { data: conn, error } = await admin
      .from('connections')
      .upsert(
        {
          profile_id: st.profile_id,
          provider: st.provider,
          status: 'connected',
          account_label: account.label,
          last_error: null,
          cursor: { ...((old?.cursor as Record<string, unknown> | null) ?? {}), ...(account.cursor ?? {}) },
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'profile_id,provider,account_label' },
      )
      .select('id')
      .single();
    if (error) throw error;
    await admin.from('connection_secrets').upsert({ connection_id: conn.id, data: await seal(tokens), updated_at: new Date().toISOString() });
    await admin.from('activity_log').insert({
      actor_type: 'user',
      actor_id: st.profile_id,
      subject_id: st.profile_id,
      action: 'source_connected',
      summary: `Connected ${NAME[st.provider as ProviderId]} (${account.label})`,
      summary_ar: `ربط ${NAME[st.provider as ProviderId]} (${account.label})`,
      undoable: false,
    });
    return back({ connected: st.provider as string });
  } catch (e) {
    console.error('oauth callback failed', st.provider, (e as Error).message);
    return back({ error: 'failed' });
  }
}

/** back from Google's "allow sending invites" page: keep the new tokens only for the same account, check the box was
 *  really ticked (people can untick it), then send the meeting that waited for it (his tap was the consent) */
async function calGrant(
  admin: ReturnType<typeof adminClient>,
  st: Record<string, unknown>,
  url: URL,
  back: (params: Record<string, string>, line?: string) => Response,
): Promise<Response> {
  if (Date.now() - Date.parse(st.created_at as string) > GRANT_TTL_MS) return back({ error: 'expired' }, 'هالرابط انتهى. اضغط «أرسل الدعوة» مرة ثانية. · This link expired: tap Send invite again.');
  const code = url.searchParams.get('code');
  if (!code) return back({ error: url.searchParams.get('error') ?? 'cancelled' }, 'ما انرسلت الدعوة: ما وصلني الإذن. · Not sent: the permission wasn’t given.');
  const { data: conn } = await admin.from('connections').select('id, account_label, cursor, profile_id').eq('id', st.connection_id).maybeSingle();
  if (!conn || conn.profile_id !== st.profile_id) return back({ error: 'failed' });
  try {
    const google = PROVIDERS.google!;
    const tokens = await google.exchange({ code, redirectUri: CALLBACK_URL, verifier: st.verifier as string });
    const account = await google.account(tokens);
    // another Google account picked on Google's page: nothing is changed on this one
    if (account.label !== conn.account_label)
      return back({ error: 'other_account' }, `اخترت حساب ثاني. اسمح من ${conn.account_label}. · Pick ${conn.account_label} on Google's page.`);
    await admin.from('connection_secrets').upsert({ connection_id: conn.id, data: await seal(tokens), updated_at: new Date().toISOString() });
    const ok = canWrite(tokens.scope);
    await admin
      .from('connections')
      .update({ cursor: { ...((conn.cursor as Record<string, unknown> | null) ?? {}), ...(account.cursor ?? {}), cal_write_ok: ok }, status: 'connected', last_error: null, updated_at: new Date().toISOString() })
      .eq('id', conn.id);
    await admin.from('activity_log').insert({
      actor_type: 'user',
      actor_id: st.profile_id,
      subject_id: st.profile_id,
      action: ok ? 'calendar_send_allowed' : 'calendar_send_refused',
      summary: ok ? `Allowed Muntej to send meeting invites from ${conn.account_label}` : `Didn't allow sending invites from ${conn.account_label} (the box was unticked)`,
      summary_ar: ok ? `سمح لمنتج يرسل دعوات الاجتماعات من ${conn.account_label}` : `ما سمح بإرسال الدعوات من ${conn.account_label} (الخانة ما انختارت)`,
      undoable: false,
    });
    // the box unticked on Google's page: say so, send nothing
    if (!ok)
      return back(
        { error: 'scope' },
        'ما انرسلت الدعوة: خانة «التقويم» ما انختارت في صفحة قوقل. اضغط «أرسل الدعوة» مرة ثانية واتركها مختارة. · Not sent: the Calendar box was unticked.',
      );
    const line = st.meeting_id ? await sendAfterGrant(admin, st.meeting_id as string, st.profile_id as string) : null;
    return back({ calendar: 'allowed' }, line ?? '✓ صار عندي إذن الإرسال. · Sending is allowed.');
  } catch (e) {
    console.error('calendar grant failed', (e as Error).message);
    return back({ error: 'failed' });
  }
}

serve(async (req) => {
  if (req.method === 'GET' && new URL(req.url).pathname.endsWith('/callback')) return callback(req);
  if (req.method === 'GET' && new URL(req.url).pathname.endsWith('/grant')) return grant(req);
  if (req.method !== 'POST') throw new HttpError(405, 'POST only');
  const body = (await req.json().catch(() => ({}))) as { action?: string; provider?: ProviderId; redirect?: string; id?: string };
  const { profileId } = await getCaller(req);
  const admin = adminClient();

  switch (body.action) {
    case 'providers':
      return json(
        ALL_PROVIDERS.map((id) => ({
          id,
          available: !!PROVIDERS[id],
          configured: !!PROVIDERS[id]?.configured(),
          token: !!PROVIDERS[id]?.personalToken,
          tokenFields: PROVIDERS[id]?.personalToken?.fields ?? [],
          twoWay: !!PROVIDERS[id]?.tasks,
        })),
      );

    // where Muntej may put tasks in this tool (lists / projects in the person's own account)
    case 'targets': {
      const provider = body.provider ? PROVIDERS[body.provider] : undefined;
      if (!provider?.tasks) throw new HttpError(400, 'This tool only brings tasks in');
      const { data: conn } = await admin
        .from('connections')
        .select('id, cursor')
        .eq('profile_id', profileId)
        .eq('provider', body.provider ?? '')
        .limit(1)
        .maybeSingle();
      if (!conn) throw new HttpError(404, 'Not connected');
      const { data: secret } = await admin.from('connection_secrets').select('data').eq('connection_id', conn.id).single();
      if (!secret) throw new HttpError(409, 'Sign in again');
      return json(await provider.tasks.targets(await open(secret.data as string), (conn.cursor ?? {}) as Record<string, unknown>));
    }

    // the two switches (bring in / send out) and where tasks go
    case 'settings': {
      const b = body as { import_on?: boolean; export_on?: boolean; export_target?: { id: string; name: string } | null };
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (typeof b.import_on === 'boolean') patch.import_on = b.import_on;
      if (b.export_target !== undefined)
        patch.export_target = b.export_target
          ? { id: String(b.export_target.id), name: String(b.export_target.name).slice(0, 200), since: new Date().toISOString() }
          : null;
      if (typeof b.export_on === 'boolean') {
        patch.export_on = b.export_on;
        // turning it on: only tasks from now on go out (never the whole backlog)
        if (b.export_on && b.export_target === undefined) {
          const { data: cur } = await admin
            .from('connections')
            .select('export_target')
            .eq('profile_id', profileId)
            .eq('provider', body.provider ?? '')
            .limit(1)
            .maybeSingle();
          const tgt = cur?.export_target as { id: string; name: string } | null;
          if (!tgt) throw new HttpError(400, 'Pick where tasks should go first');
          patch.export_target = { ...tgt, since: new Date().toISOString() };
        }
      }
      // how often Saree3 reads this tool (minutes; 0 = only when you tap "Read now")
      const every = (body as { read_every_min?: unknown }).read_every_min;
      if (typeof every === 'number' && [0, 5, 10, 30, 60, 180, 1440].includes(every)) patch.read_every_min = every;
      // one account's switches (Google: gmail / calendar / meet), merged into what it has
      const f = (body as { features?: Record<string, unknown> }).features;
      if (f && body.id) {
        const { data: cur } = await admin.from('connections').select('features').eq('id', body.id).eq('profile_id', profileId).maybeSingle();
        const next = { ...((cur?.features as Record<string, boolean>) ?? {}) };
        for (const [k, v] of Object.entries(f)) if (['gmail', 'calendar', 'meet', 'chat'].includes(k) && typeof v === 'boolean') next[k] = v;
        patch.features = next;
      }
      let q = admin
        .from('connections')
        .update(patch)
        .eq('profile_id', profileId)
        .eq('provider', body.provider ?? '');
      if (body.id) q = q.eq('id', body.id);
      const { data, error } = await q.select('*');
      if (error) throw error;
      if (!data?.length) throw new HttpError(404, 'Not connected');
      return json(data[0]);
    }

    // connect with the person's own personal API token (no admin setup): checked against the tool, then kept encrypted
    case 'token': {
      const provider = body.provider ? PROVIDERS[body.provider] : undefined;
      if (!provider?.personalToken) throw new HttpError(400, 'This tool needs sign-in instead');
      // the tool's fields (token, plus e.g. Jira site + email, Trello API key)
      const given = ((body as { creds?: Record<string, string> }).creds ?? { token: (body as { token?: string }).token ?? '' }) as Record<
        string,
        string
      >;
      const creds: Record<string, string> = {};
      for (const f of provider.personalToken.fields) {
        const v = String(given[f] ?? '').trim();
        if (!v || v.length > 500) throw new HttpError(400, `Please fill in: ${f}`);
        creds[f] = v;
      }
      if (creds.token.length < 10) throw new HttpError(400, 'That doesn’t look like a token');
      let account: { label: string; cursor?: Record<string, unknown> };
      try {
        account = await provider.personalToken.verify(creds);
      } catch {
        throw new HttpError(400, 'That didn’t work. Check the details and paste the token again');
      }
      const { token, ...extra } = creds;
      const { data: conn, error } = await admin
        .from('connections')
        .upsert(
          {
            profile_id: profileId,
            provider: body.provider,
            status: 'connected',
            account_label: account.label,
            last_error: null,
            cursor: account.cursor ?? {},
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'profile_id,provider,account_label' },
        )
        .select('*')
        .single();
      if (error) throw error;
      await admin
        .from('connection_secrets')
        .upsert({ connection_id: conn.id, data: await seal({ access_token: token, extra }), updated_at: new Date().toISOString() });
      await admin.from('activity_log').insert({
        actor_type: 'user',
        actor_id: profileId,
        subject_id: profileId,
        action: 'source_connected',
        summary: `Connected ${NAME[body.provider as ProviderId]} (${account.label})`,
        summary_ar: `ربط ${NAME[body.provider as ProviderId]} (${account.label})`,
        undoable: false,
      });
      // first read right away, so the person sees their tasks arrive
      const first = (await readConnection(admin, conn, 'you')) ?? (await waitForRead(admin, conn.id));
      return json({ ok: true, label: account.label, ...first });
    }

    case 'start': {
      // the company directory, read once into a team draft (see _shared/directory.ts)
      if (body.provider && isDirectory(body.provider)) {
        if (!directoryConfigured(body.provider)) throw new HttpError(409, 'Your admin needs to finish this setup first');
        const redirect = String(body.redirect ?? '');
        if (!allowedRedirect(redirect)) throw new HttpError(400, 'Bad return address');
        const state = randomToken();
        const verifier = randomToken(48);
        const { error } = await admin.from('oauth_states').insert({ state, profile_id: profileId, provider: body.provider, redirect, verifier });
        if (error) throw error;
        return json({ url: directoryAuthorizeUrl(body.provider, { state, redirectUri: CALLBACK_URL, challenge: await challengeOf(verifier) }) });
      }
      const provider = body.provider ? PROVIDERS[body.provider] : undefined;
      if (!provider) throw new HttpError(400, 'This tool is coming soon');
      if (!provider.configured()) throw new HttpError(409, 'Your admin needs to finish this tool’s setup first');
      const redirect = String(body.redirect ?? '');
      if (!allowedRedirect(redirect)) throw new HttpError(400, 'Bad return address');
      const state = randomToken();
      const verifier = randomToken(48);
      const { error } = await admin.from('oauth_states').insert({ state, profile_id: profileId, provider: body.provider, redirect, verifier });
      if (error) throw error;
      // the company directory (colleagues' emails for Build your team), testers first (features.team_mail_fixes, R209)
      const { data: dirOn } = body.provider === 'google' ? await admin.rpc('feature_on_for', { p_key: 'team_mail_fixes', p_profile: profileId }) : { data: false };
      return json({ url: provider.authorizeUrl({ state, redirectUri: CALLBACK_URL, challenge: await challengeOf(verifier), ...(dirOn ? { moreScopes: [DIRECTORY_SCOPE] } : {}) }) });
    }

    // WhatsApp (Muntej's own number): is it set up on this server, which number, and the caller's own number
    case 'whatsapp': {
      const ready = !!Deno.env.get('WHATSAPP_TOKEN') && !!Deno.env.get('WHATSAPP_PHONE_ID') && !!Deno.env.get('WHATSAPP_APP_SECRET');
      const { data: me } = await admin.from('profiles').select('phone').eq('id', profileId).maybeSingle();
      return json({ ready, number: Deno.env.get('WHATSAPP_NUMBER') ?? '966115209855', mine: (me?.phone as string | null) ?? null });
    }

    case 'disconnect': {
      // one account (id) or every account of that tool
      let del = admin
        .from('connections')
        .delete()
        .eq('profile_id', profileId)
        .eq('provider', body.provider ?? '');
      if (body.id) del = del.eq('id', body.id);
      const { error } = await del;
      if (error) throw error;
      await admin.from('activity_log').insert({
        actor_type: 'user',
        actor_id: profileId,
        subject_id: profileId,
        action: 'source_disconnected',
        summary: `Disconnected ${NAME[body.provider as ProviderId] ?? body.provider}`,
        summary_ar: `فصل ${NAME[body.provider as ProviderId] ?? body.provider}`,
        undoable: false,
      });
      return json({ ok: true });
    }

    case 'read': {
      // start the read and answer at once; the app follows connections.reading (owner, 12 Nov: "How can I know it is
      // finished"). A read already running (your tap, the 10-min job) is joined, never run twice.
      // testers first, decided here too (R69): the app only calls this when it's on for you
      if ((await admin.rpc('feature_on_for', { p_key: 'read_progress', p_profile: profileId })).data !== true)
        throw new HttpError(403, 'Not available yet');
      let q = admin
        .from('connections')
        .select('*')
        .eq('profile_id', profileId)
        .eq('provider', body.provider ?? '');
      if (body.id) q = q.eq('id', body.id);
      const { data: conns } = await q;
      if (!conns?.length) throw new HttpError(404, 'Not connected');
      const started: string[] = [];
      const joined: string[] = [];
      for (const c of conns) {
        if (!(await claimRead(admin, c.id, 'you'))) {
          joined.push(c.id);
          continue;
        }
        started.push(c.id);
        const work = runRead(admin, c, 'you').catch((e) => console.error('read failed', c.provider, (e as Error).message));
        if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work);
        else await work;
      }
      return json({ started, joined });
    }

    case 'sync': {
      // the app before 12 Nov: waits for the whole read (one account (id) or every account of that tool, added up)
      let q = admin
        .from('connections')
        .select('*')
        .eq('profile_id', profileId)
        .eq('provider', body.provider ?? '');
      if (body.id) q = q.eq('id', body.id);
      const { data: conns } = await q;
      if (!conns?.length) throw new HttpError(404, 'Not connected');
      const total = { read: 0, tasks: 0, sent: 0, closedHere: 0, closedThere: 0, updated: 0 } as Record<string, number> & { error?: string };
      for (const c of conns) {
        // one at a time per connection: a read already running is waited for, and its numbers count
        const r = (await readConnection(admin, c, 'you')) ?? (await waitForRead(admin, c.id));
        for (const k of ['read', 'tasks', 'sent', 'closedHere', 'closedThere', 'updated']) total[k] += (r as unknown as Record<string, number>)[k] ?? 0;
        if (r.error) total.error = r.error;
      }
      return json(total);
    }

    default:
      throw new HttpError(400, 'Unknown action');
  }
});
