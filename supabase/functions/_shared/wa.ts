// WhatsApp Cloud API helpers shared by the whatsapp webhook, the reports (daily-summary) and alerts (notify):
// texts, reply buttons, lists and approved templates; the 24-hour window; and acting as the person who wrote
// (a real short-lived session, so everything they do from WhatsApp runs with their own permissions, like the app).
// Env: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID; templates WHATSAPP_REPORT_TEMPLATE / WHATSAPP_ACTION_TEMPLATE (default
// muntej_report / muntej_action, created by the whatsapp function's setup action and approved by Meta).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { adminClient } from './push.ts';
import { localizeTexts } from './localize.ts';

const GRAPH = 'https://graph.facebook.com/v21.0';
/** Meta's window is 24 h after the person's last message; keep a margin */
const WINDOW_MS = 23.5 * 3_600_000;

export type WaButton = { id: string; title: string };
export type WaRow = { id: string; title: string; description?: string };

/** dry run (the whatsapp function's server-only "simulate"): messages are collected here instead of being sent */
export const capture: { on: boolean; out: unknown[] } = { on: false, out: [] };

/** does this number belong to someone who chose Hindi? */
async function readsHindi(phone: string): Promise<boolean> {
  if (!phone) return false;
  const admin = adminClient();
  const { data } = await admin.from('profiles').select('id').eq('phone', phone.replace(/\D/g, '')).neq('status', 'deleted').eq('locale', 'hi').limit(1);
  if (!data?.length) return false;
  // the translation is done by the AI: only for someone who allowed it, the others read the original
  const { data: ok } = await admin.rpc('ai_allowed', { p_profile: data[0].id });
  return ok === true;
}

/** Someone who chose Hindi reads every message in it, whoever wrote it (Arabic and English are written by each sender). */
export async function localizedFor(phone: string, text: string): Promise<string> {
  return (await readsHindi(phone)) ? (await localizeTexts(adminClient(), 'hi', [text]))[0] : text;
}

// deno-lint-ignore no-explicit-any
async function inTheirLanguage(phone: string, message: any): Promise<Record<string, unknown>> {
  if (!(await readsHindi(phone))) return message;
  const m = JSON.parse(JSON.stringify(message));
  const slots: { get: () => string; set: (v: string) => void }[] = [];
  // deno-lint-ignore no-explicit-any
  const slot = (o: any, k: string, max: number) => {
    if (typeof o?.[k] === 'string' && o[k]) slots.push({ get: () => o[k], set: (v) => (o[k] = v.slice(0, max)) });
  };
  slot(m.text, 'body', 4096);
  const i = m.interactive;
  slot(i?.body, 'text', 1024);
  slot(i?.footer, 'text', 60);
  slot(i?.action, 'button', 20);
  for (const b of i?.action?.buttons ?? []) slot(b.reply, 'title', 20);
  for (const sec of i?.action?.sections ?? []) {
    for (const row of sec.rows ?? []) {
      slot(row, 'title', 24);
      slot(row, 'description', 72);
    }
  }
  for (const c of m.template?.components ?? []) {
    if (c.type === 'body') for (const p of c.parameters ?? []) slot(p, 'text', 1024);
  }
  const out = await localizeTexts(adminClient(), 'hi', slots.map((x) => x.get()));
  slots.forEach((x, k) => x.set(out[k]));
  return m;
}

/** Meta's answer to the last send that failed in this run ('' after a send that went): kept with the reminder (9 Dec 2026) */
let lastError = '';
export const waLastError = () => lastError;

async function send(phone: string, raw: Record<string, unknown>): Promise<boolean> {
  lastError = ''; // never an earlier person's error
  const message = await inTheirLanguage(phone, raw);
  if (capture.on) return (capture.out.push(message), true);
  const token = Deno.env.get('WHATSAPP_TOKEN');
  const phoneId = Deno.env.get('WHATSAPP_PHONE_ID');
  if (!token || !phoneId) return ((lastError = 'not configured'), false);
  const res = await fetch(`${GRAPH}/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...(phone ? { to: phone.replace(/\D/g, '') } : {}), ...message }),
  });
  lastError = res.ok ? '' : `${message.type} ${res.status} ${(await res.text()).slice(0, 400)}`;
  if (!res.ok) console.error('WhatsApp send error', lastError);
  return res.ok;
}

export const waText = (phone: string, text: string) => send(phone, { type: 'text', text: { body: text.slice(0, 4096) } });

/** up to 3 reply buttons (titles ≤ 20 characters) */
export const waButtons = (phone: string, body: string, buttons: WaButton[], footer?: string) =>
  send(phone, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: body.slice(0, 1024) },
      ...(footer ? { footer: { text: footer.slice(0, 60) } } : {}),
      // one button per id: WhatsApp refuses repeated ids and then sends nothing at all (10 Nov: two quick dates fell on
      // the same Sunday and «متى الموعد؟» never arrived)
      action: { buttons: buttons.filter((b, i, all) => all.findIndex((x) => x.id.slice(0, 256) === b.id.slice(0, 256)) === i).slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) } })) },
    },
  });

/** one button that opens a link (a CTA URL message; the label ≤ 20 characters) */
export const waCta = (phone: string, body: string, label: string, url: string) =>
  send(phone, {
    type: 'interactive',
    interactive: { type: 'cta_url', body: { text: body.slice(0, 1024) }, action: { name: 'cta_url', parameters: { display_text: label.slice(0, 20), url } } },
  });

/** a "choose one" list (up to 10 rows; title ≤ 24, description ≤ 72) behind one button */
export const waList = (phone: string, body: string, button: string, rows: WaRow[], footer?: string) =>
  send(phone, {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: body.slice(0, 1024) },
      ...(footer ? { footer: { text: footer.slice(0, 60) } } : {}),
      action: {
        button: button.slice(0, 20),
        sections: [
          {
            rows: rows.slice(0, 10).map((r) => ({
              id: r.id.slice(0, 200),
              title: r.title.slice(0, 24),
              ...(r.description ? { description: r.description.slice(0, 72) } : {}),
            })),
          },
        ],
      },
    },
  });

/** an approved template (outside the 24 h window): body parameters + one quick-reply button carrying `payload` */
export const waTemplate = (phone: string, name: string, lang: 'ar' | 'en', params: string[], payload?: string) =>
  send(phone, {
    type: 'template',
    template: {
      name,
      language: { code: lang },
      components: [
        // template parameters can't hold new lines, tabs or 4+ spaces in a row
        { type: 'body', parameters: params.map((p) => ({ type: 'text', text: p.replace(/[\n\t]+/g, ' · ').replace(/ {4,}/g, ' ').slice(0, 900) })) },
        ...(payload ? [{ type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload }] }] : []),
      ],
    },
  });

/** blue ticks + "typing…" while Saree3 thinks (Meta shows it up to 25 s or until the reply) */
export const waTyping = (messageId: string) =>
  send('', { status: 'read', message_id: messageId, typing_indicator: { type: 'text' } });

/** an approved template with body parameters and any buttons (a link button with its URL ending, a code button…) */
export const waTemplateWith = (
  phone: string,
  name: string,
  lang: 'ar' | 'en',
  params: string[],
  buttons: { sub_type: 'url' | 'quick_reply' | 'copy_code'; index: number; param: string }[] = [],
) =>
  send(phone, {
    type: 'template',
    template: {
      name,
      language: { code: lang },
      components: [
        { type: 'body', parameters: params.map((p) => ({ type: 'text', text: p.replace(/[\n\t]+/g, ' · ').replace(/ {4,}/g, ' ').slice(0, 900) })) },
        ...buttons.map((b) => ({
          type: 'button',
          sub_type: b.sub_type,
          index: String(b.index),
          parameters: [
            b.sub_type === 'quick_reply'
              ? { type: 'payload', payload: b.param }
              : b.sub_type === 'copy_code'
                ? { type: 'coupon_code', coupon_code: b.param }
                : { type: 'text', text: b.param },
          ],
        })),
      ],
    },
  });

export const INVITE_TEMPLATE = () => Deno.env.get('WHATSAPP_INVITE_TEMPLATE') ?? 'muntej_join';
export const CODE_TEMPLATE = () => Deno.env.get('WHATSAPP_CODE_TEMPLATE') ?? 'muntej_code';

export const REPORT_TEMPLATE = () => Deno.env.get('WHATSAPP_REPORT_TEMPLATE') ?? 'muntej_report';
export const ACTION_TEMPLATE = () => Deno.env.get('WHATSAPP_ACTION_TEMPLATE') ?? 'muntej_action';

/** may we write freely (the person wrote to Muntej in the last 24 h)? */
export const inWindow = (lastInbound: string | null | undefined) => !!lastInbound && Date.now() - Date.parse(lastInbound) < WINDOW_MS;

export const waConfigured = () => !!Deno.env.get('WHATSAPP_TOKEN') && !!Deno.env.get('WHATSAPP_PHONE_ID');

/** Arabic lines stay right-aligned even when they start with an emoji or a number (RLM) */
export const rtl = (ar: boolean, s: string) => (ar ? s.split('\n').map((l) => (l ? `‏${l}` : l)).join('\n') : s);

// ─── acting as the person ─────────────────────────────────────────────────────

const sessions = new Map<string, { token: string; until: number }>();

/** A real session for this sign-in user (magic-link token made and used on the server, nothing is emailed), cached
 *  while it's fresh. Same pattern as quick-login; no secrets beyond the service role the server already has. */
export async function userToken(admin: SupabaseClient, userId: string): Promise<string> {
  const hit = sessions.get(userId);
  if (hit && hit.until > Date.now()) return hit.token;
  const { data: u, error } = await admin.auth.admin.getUserById(userId);
  const email = u?.user?.email;
  if (error || !email) throw new Error('No sign-in user for this WhatsApp number');
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  const hash = link.data?.properties?.hashed_token;
  if (link.error || !hash) throw new Error('Could not open a session');
  const anon = createClient(Deno.env.get('SUPABASE_URL')!, publicKey(), { auth: { persistSession: false } });
  const { data: s, error: e2 } = await anon.auth.verifyOtp({ token_hash: hash, type: 'magiclink' });
  if (e2 || !s.session) throw new Error('Could not open a session');
  sessions.set(userId, { token: s.session.access_token, until: Date.now() + Math.max(60, (s.session.expires_in ?? 3600) - 300) * 1000 });
  return s.session.access_token;
}

function publicKey() {
  const k = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY');
  if (!k) throw new Error('Server is missing SUPABASE_ANON_KEY');
  return k;
}

/** a database client that is this person (row-level security and current_profile_id() apply) */
export const userDb = (token: string): SupabaseClient =>
  createClient(Deno.env.get('SUPABASE_URL')!, publicKey(), { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });

/** call another edge function as this person (muntej-chat, daily-summary) */
export async function callAs<T>(token: string, fn: string, body: unknown): Promise<T> {
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/${fn}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, apikey: publicKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((out as { error?: string }).error ?? `${fn} ${res.status}`);
  return out as T;
}

// ─── what a button does (kept on the server: ids are short) ──────────────────

export async function pend(admin: SupabaseClient, profileId: string, body: Record<string, unknown>): Promise<string> {
  const key = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const { error } = await admin.from('wa_pending').insert({ key, profile_id: profileId, body });
  if (error) throw new Error(error.message);
  return key;
}

/** the action behind a tapped button, if it's this person's and not older than a day */
export async function pending(admin: SupabaseClient, profileId: string, key: string): Promise<Record<string, unknown> | null> {
  const { data } = await admin
    .from('wa_pending')
    .select('body, created_at')
    .eq('key', key)
    .eq('profile_id', profileId)
    .gte('created_at', new Date(Date.now() - 24 * 3_600_000).toISOString())
    .maybeSingle();
  return (data?.body as Record<string, unknown>) ?? null;
}
