// whatsapp — Muntej's own WhatsApp number (Meta WhatsApp Cloud API webhook): Saree3 on WhatsApp, the same as in the app.
// A text or voice note is a turn of the person's chat with Saree3 (muntej-chat, run as them): questions, new tasks,
// changes, moves, bulk changes, team and objectives. Its cards come back as reply buttons (Confirm, pick one, Undo).
// Decisions, reviews, tasks found in their tools and their own check-ins are answered with buttons too
// (_shared/wa-actions.ts). A FORWARDED message is someone else's: the tasks in it wait for the person's OK, as before.
//   GET   Meta's webhook check (hub.verify_token = WHATSAPP_VERIFY_TOKEN → echo hub.challenge)
//   POST  incoming messages (signed by Meta: X-Hub-Signature-256 with WHATSAPP_APP_SECRET); answered 200 at once,
//         the work continues in the background (EdgeRuntime.waitUntil) so Meta never retries a slow voice note
//   POST  with x-cron-secret: setup (register the number, subscribe the app, create the report templates, status)
// The sender is matched by their WhatsApp number (Connect your tools → WhatsApp → "My WhatsApp number").
// Env: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET, OPENAI_API_KEY.
// Deployed without JWT checks (Meta calls it), so the signature check is what keeps strangers out.
import { corsHeaders } from '../_shared/http.ts';
import { prefersArabic } from '../_shared/localize.ts';
import { titleIn } from '../_shared/task-text.ts';
import { adminClient } from '../_shared/push.ts';
import { aiAllowed } from '../_shared/ai-consent.ts';
import { assignableIds, createFromSuggestion, doneBefore, fillShortTitles, requestFromManager, ingestMessage, OPEN, saveItem, type Creator, type Item } from '../_shared/intake-core.ts';
import {
  ACTION_TEMPLATE,
  CODE_TEMPLATE,
  INVITE_TEMPLATE,
  callAs,
  capture,
  pend,
  pending,
  REPORT_TEMPLATE,
  rtl as rtlOf,
  userDb,
  userToken,
  waButtons,
  waCta,
  waList,
  waText,
  waTyping,
  type WaButton,
  type WaRow,
} from '../_shared/wa.ts';
import { hhmm, waCardLines } from '../_shared/meetings.ts';
import { planForNewOwner } from '../_shared/owner-answer.ts';
import { choicesOnFor, needsYouList, waitingLine, foundItemIds, lateTeamLines, MAX_LIST, needsYouCards, parsePick, sendCards, toolButtons, toolCardsFor, toolListButtons, toolListIntro, toolListRows, waProfileFor, whenText, shortTitle, escalationCardsFor, escalationListRows, managerAskCard, type Pick, type WaCard } from '../_shared/wa-actions.ts';
import { deliverPending } from '../_shared/notify.ts';
import { arTasks, dueText, lateCardWa, lateNowText } from '../_shared/late-now.ts';
import { quickDates, readWhen } from '../_shared/when.ts';

/** "what is it?" about the last thing Muntej sent (whole message; Arabic without \b, R112) */
const WHAT_IS_IT = /^((ايه|إيه|ايش|إيش|وش|شو|ما)\s*(هي|هو|هم|هذي|هذا|هاذي|المهمة|المهمه)|وشو|ايش هي|what('s| is) (it|that|this)|which (one|task)|show me)\s*[؟?!.]*$/i;

/** what a question asks about (ask_task_detail's p_what) */
type What = 'due' | 'doneDef' | 'budget';
const WHAT_AR: Record<What, string> = { due: 'الموعد', doneDef: 'تعريف الإنجاز', budget: 'الميزانية' };
const WHAT_EN: Record<What, string> = { due: 'due date', doneDef: 'definition of done', budget: 'budget' };
/** "there's none": closes a budget / definition-of-done question without filling it */
// (no \b: without the u flag JS sees Arabic letters as non-word, so «ما فيه ميزانية» never matched — reviewer, 10 Nov)
// The WHOLE message must say "none" (reviewer, 10 Nov: «لا تتجاوز 5000» is a budget, not "no budget"); a digit is never none
const NONE_PHRASE = /^(ما\s*(فيه|فيها|في|له|لها|عنده|عندها|عندي)|مافي|مافيه|مافيها|ماله|مالها|لا\s*(يوجد|شي)|لا|ولا\s*شي|بدون|no|none|nothing|n\/a)(\s*(ميزانية|ميزانيه|budget|شي|شيء|تعريف|داعي|needed))?\s*[،.!؟,]*$/i;
const NONE = { test: (s: string) => !/\d/.test(s) && NONE_PHRASE.test(s.trim()) };
import { newPin, sessionFor, sha256 } from '../_shared/phone-session.ts';
import { phCapture } from '../_shared/posthog.ts';

const GRAPH = 'https://graph.facebook.com/v21.0';
declare const EdgeRuntime: { waitUntil: (p: Promise<unknown>) => void } | undefined;

type WaMessage = {
  id: string;
  from: string;
  timestamp?: string;
  type: string;
  text?: { body?: string };
  audio?: { id: string; mime_type?: string };
  voice?: { id: string; mime_type?: string };
  interactive?: { type: string; button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } };
  /** a tap on a template's quick-reply button */
  button?: { payload?: string; text?: string };
  context?: { forwarded?: boolean; frequently_forwarded?: boolean };
};

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === Deno.env.get('WHATSAPP_VERIFY_TOKEN');
    return new Response(ok ? (url.searchParams.get('hub.challenge') ?? '') : 'Forbidden', { status: ok ? 200 : 403 });
  }
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });

  const raw = await req.text();
  // one-time setup from the server itself (x-cron-secret): register the number, let Meta send this app the number's
  // messages, set the business profile, create the report templates, and report the number's status. The keys never
  // leave the server.
  const cron = Deno.env.get('CRON_SECRET');
  if (cron && req.headers.get('x-cron-secret') === cron) {
    const o = JSON.parse(raw || '{}');
    // a dry run of one incoming message from a linked number: everything runs, the replies come back here unsent
    // (and the 24 h window is left alone). Note: a chat turn is real (saved in their chat, changes really happen).
    if (o.simulate) {
      capture.on = true;
      capture.out = [];
      const sim = o.simulate as { from: string; text?: string; tap?: string; forwarded?: boolean };
      await handle(
        {
          id: `sim-${Date.now()}`,
          from: sim.from,
          type: sim.tap ? 'interactive' : 'text',
          text: { body: sim.text ?? '' },
          ...(sim.tap ? { interactive: { type: 'button_reply', button_reply: { id: sim.tap, title: '' } } } : {}),
          ...(sim.forwarded ? { context: { forwarded: true } } : {}),
        },
        true,
      );
      capture.on = false;
      return new Response(JSON.stringify({ sent: capture.out }), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify(await setup(o)), { headers: { 'Content-Type': 'application/json' } });
  }
  if (!(await signedByMeta(raw, req.headers.get('x-hub-signature-256')))) return new Response('Bad signature', { status: 401 });
  const body = JSON.parse(raw || '{}') as { entry?: { changes?: { value?: { messages?: WaMessage[] } }[] }[] };
  const messages = (body.entry ?? []).flatMap((e) => (e.changes ?? []).flatMap((c) => c.value?.messages ?? []));
  const work = Promise.all(messages.map((m) => handle(m).catch((e) => console.error('whatsapp message', m.id, String(e)))));
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work);
  else await work;
  return new Response('ok');
});

// the report and action templates (Meta approves "utility" templates in minutes to a day). Variables can't open or
// close a template, so each starts with a greeting.
const TEMPLATES = [
  {
    name: REPORT_TEMPLATE(),
    ar: { text: 'هلا {{1}}، تقريرك جاهز 📋\n{{2}}\nاضغط «وريني» وأرسله لك هنا كامل.', button: 'وريني', ex: ['أحمد', '☀️ تقرير الصباح: ٣ مخاطر · ٢ قرارات · ٥ إنجازات'] },
    en: { text: 'Hi {{1}}, your report is ready 📋\n{{2}}\nTap "Show me" and I will send it here in full.', button: 'Show me', ex: ['Ahmed', '☀️ Morning report: 3 risks · 2 decisions · 5 wins'] },
  },
  {
    name: ACTION_TEMPLATE(),
    ar: { text: 'هلا {{1}}، فيه شي يحتاجك 📌\n{{2}}\nاضغط «وريني» وتقرر من هنا بضغطة.', button: 'وريني', ex: ['أحمد', 'فيصل يطلب يوم زيادة في «تقرير المبيعات»'] },
    en: { text: 'Hi {{1}}, something needs you 📌\n{{2}}\nTap "Show me" and decide right here.', button: 'Show me', ex: ['Ahmed', 'Faisal asks for one more day on "Sales report"'] },
  },
];

// the team invite (a personal PIN + a one-time join link) and the sign-in code (Meta's authentication format)
const JOIN_URL = 'https://nizamy-muntej.expo.app/join.html?t={{1}}';
const MORE_TEMPLATES = (lang: 'ar' | 'en') => [
  {
    name: INVITE_TEMPLATE(),
    category: 'UTILITY',
    components: [
      {
        type: 'BODY',
        text:
          lang === 'ar'
            ? 'هلا {{1}} 👋\n{{2}} أضافك لفريق {{3}} على منتج، عشان توصلك مهامك وتتابعها بسهولة.\nاضغط «ادخل منتج» وتبدأ على طول.'
            : 'Hi {{1}} 👋\n{{2}} added you to the {{3}} team on Muntej, so your tasks reach you and are easy to follow.\nTap "Join Muntej" to start.',
        example: { body_text: [lang === 'ar' ? ['فيصل', 'أحمد', 'نظامي'] : ['Faisal', 'Ahmed', 'Nizamy']] },
      },
      { type: 'BUTTONS', buttons: [{ type: 'URL', text: lang === 'ar' ? 'ادخل منتج' : 'Join Muntej', url: JOIN_URL, example: ['https://nizamy-muntej.expo.app/join.html?t=abc123'] }] },
    ],
  },
  {
    name: CODE_TEMPLATE(),
    category: 'AUTHENTICATION',
    components: [
      { type: 'BODY', add_security_recommendation: true },
      { type: 'FOOTER', code_expiration_minutes: 10 },
      { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
    ],
  },
];

/** register the number (2-step PIN), subscribe the app to its WhatsApp account, templates, profile, status */
async function setup(o: {
  pin?: string;
  about?: string;
  description?: string;
  business?: string;
  waba?: string;
  test_to?: string;
  /** create the templates (existing ones just report their status) */
  templates?: boolean;
  /** only the invite / code templates */
  more_only?: boolean;
  /** also the sign-in code template (Meta must allow authentication templates for this account) */
  code_template?: boolean;
  /** just list the templates and why Meta rejected any */
  template_status?: boolean;
}) {
  const token = Deno.env.get('WHATSAPP_TOKEN') ?? '';
  const phone = Deno.env.get('WHATSAPP_PHONE_ID') ?? '';
  const call = async (path: string, init?: RequestInit) => {
    const r = await fetch(`${GRAPH}/${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
    return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
  };
  const out: Record<string, unknown> = {};
  // which WhatsApp accounts this token can manage (from the token itself)
  const dbg = await call(`debug_token?input_token=${token}`);
  const scopes = ((dbg.body as { data?: { granular_scopes?: { scope: string; target_ids?: string[] }[]; scopes?: string[] } }).data ?? {}) as {
    granular_scopes?: { scope: string; target_ids?: string[] }[];
    scopes?: string[];
  };
  out.scopes = scopes.scopes;
  // which Meta app and kind of user the token belongs to (the webhook lives on that app), never the token itself
  {
    const d = (dbg.body as { data?: Record<string, unknown> }).data ?? {};
    out.token_app = { app_id: d.app_id, application: d.application, type: d.type, is_valid: d.is_valid, expires_at: d.expires_at, user_id: d.user_id };
  }
  const wabas = [...new Set((scopes.granular_scopes ?? []).filter((g) => g.scope.startsWith('whatsapp')).flatMap((g) => g.target_ids ?? []))];
  if (o.waba) wabas.push(o.waba);
  // a token with access to everything lists no ids: ask the business which WhatsApp accounts it has
  if (!wabas.length && o.business)
    for (const kind of ['owned_whatsapp_business_accounts', 'client_whatsapp_business_accounts']) {
      const r = await call(`${o.business}/${kind}?fields=id,name`);
      out[kind] = r.body;
      for (const w of ((r.body as { data?: { id: string }[] }).data ?? [])) wabas.push(w.id);
    }
  out.wabas = wabas;
  // let Meta deliver the number's messages to this app's webhook
  out.subscribed = await Promise.all(wabas.map((w) => call(`${w}/subscribed_apps`, { method: 'POST' }).then((r) => ({ waba: w, ...r }))));
  // why Meta may refuse that (owner, 9 Nov, WhatsApp still not receiving): the account's own state, its health (it
  // names what blocks it) and which apps are linked now. Read-only.
  if (o.template_status)
    out.waba_state = await Promise.all(
      wabas.map(async (w) => ({
        waba: w,
        info: (await call(`${w}?fields=id,name,account_review_status,ownership_type,business_verification_status,health_status,is_enabled_for_insights`)).body,
        apps: (await call(`${w}/subscribed_apps`)).body,
        numbers: (await call(`${w}/phone_numbers?fields=id,display_phone_number,status,platform_type`)).body,
      })),
    );
  // register the number on the Cloud API (it shows "connected" after this)
  o.pin ??= Deno.env.get('WHATSAPP_PIN') ?? undefined;
  if (o.pin && !o.templates && !o.template_status) out.register = await call(`${phone}/register`, { method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', pin: o.pin }) });
  if (o.about || o.description)
    out.profile = await call(`${phone}/whatsapp_business_profile`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', vertical: 'PROF_SERVICES', ...(o.about ? { about: o.about } : {}), ...(o.description ? { description: o.description } : {}) }),
    });
  // the report / action templates, Arabic and English (an existing one just reports its status)
  if (o.templates)
    for (const w of wabas.slice(0, 1)) {
      const made: unknown[] = [];
      for (const t of o.more_only ? [] : TEMPLATES)
        for (const lang of ['ar', 'en'] as const)
          made.push({
            name: t.name,
            lang,
            ...(await call(`${w}/message_templates`, {
              method: 'POST',
              body: JSON.stringify({
                name: t.name,
                language: lang,
                category: 'UTILITY',
                components: [
                  { type: 'BODY', text: t[lang].text, example: { body_text: [t[lang].ex] } },
                  { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: t[lang].button }] },
                ],
              }),
            })),
          });
      for (const lang of ['ar', 'en'] as const)
        for (const t of MORE_TEMPLATES(lang).filter((x) => o.code_template || x.category !== 'AUTHENTICATION'))
          made.push({ name: t.name, lang, ...(await call(`${w}/message_templates`, { method: 'POST', body: JSON.stringify({ ...t, language: lang }) })) });
      out.templates = made;
    }
  if (o.templates || o.template_status)
    for (const w of wabas.slice(0, 1)) {
      out.template_status = (await call(`${w}/message_templates?fields=name,language,status,category,rejected_reason&limit=50`)).body;
    }
  out.number = await call(`${phone}?fields=display_phone_number,verified_name,name_status,code_verification_status,quality_rating,platform_type,status`);
  // Meta's ready-made "hello_world" template: works before the person has written to the number
  if (o.test_to)
    out.test = await call(`${phone}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', to: o.test_to.replace(/\D/g, ''), type: 'template', template: { name: 'hello_world', language: { code: 'en_US' } } }),
    });
  return out;
}

async function signedByMeta(raw: string, header: string | null): Promise<boolean> {
  const secret = Deno.env.get('WHATSAPP_APP_SECRET');
  if (!secret || !header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex === header.slice(7);
}

type Me = { id: string; user_id: string; account_id: string; locale: string | null; full_name: string };
type ChatMsg = { id: string; content: string; action: string; payload: Record<string, unknown> | null };

/** one row of Saree3's team brief (muntej-chat buildBrief): the server's own words and numbers */
type BriefRowWa = {
  key: string;
  status: string;
  person_name: string | null;
  task_id: string | null;
  task_title: string | null;
  /** the task's owner and due date when the list was made: a card is "changed" only when these moved (R133) */
  owner_id?: string | null;
  due_at?: string | null;
  metric: string;
  auto: { kind: 'reminded' | 'checked_in'; at: string; now: boolean } | null;
  action: { kind: 'owner' | 'due'; task_id: string; owner_id: string | null; to_name: string | null; due_at: string | null } | null;
  manage?: boolean;
};
/** 17:00 Riyadh, `days` working days (Sun–Thu) after t (as muntej-chat's brief suggests) */
function workingDaysAhead17(t: number, days: number): number {
  const R = 3 * 3_600_000;
  const day = (x: number) => new Date(x + R).getUTCDay();
  let m = t;
  for (let i = 0; i < days; ) {
    m += 86_400_000;
    if (day(m) !== 5 && day(m) !== 6) i++;
  }
  const d = new Date(m + R);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 17) - R;
}
/** «اعطيني كل المتأخر», «وش المتأخر؟», «المتأخر عند محمد»: a short ask to SEE late work. Needs a "show me" word and the
 *  late word on its own; anything that changes, gives, finishes or asks why goes to Saree3 (reviewer, 20 Nov, R161) */
const SEE_WORD = /(^|\s)(شوف|عطني|اعطيني|أعطني|عطيني|وريني|ورني|وش|ايش|إيش|كل|show|list|what'?s|what\s+is|which|any)(\s|$)/i;
const CHANGE_WORD =
  /(^|\s)(أجل|اجل|أجّل|حول|حوّل|غير|غيّر|قفل|سكر|ذكر|ذكّر|خلص|خلصت|الغ|ألغ|الغي|اعط|عط|سو|سوي|ارسل|أرسل|رد|أرد|ارد|يرد|اكتب|أكتب|ليش|كيف|انا|أنا|move|change|remind|postpone|done|cancel|give|assign|make|create|send|reply|why|translate|i'?m)(\s|$)/i;
const SAYS_LATE_WORD = /(^|\s)(المتأخر|المتاخر|المتأخرة|المتاخرة|المتاخره|متأخر|متاخر|متأخرة|متاخرة|التأخير)([؟?!.]|\s|$)|\b(late|overdue)\b/i;
const SAYS_LATE = { test: (s: string) => s.length <= 50 && SEE_WORD.test(s) && SAYS_LATE_WORD.test(s) && !CHANGE_WORD.test(s) };
/** «شوف المهام ف الادوات», «وش في أدواتي؟», «مهام الإيميل»: a short ask to SEE what was found in your tools */
const SAYS_TOOLS_WORD = /(^|\s)(ف\s?)?(الأدوات|الادوات|أدواتي|ادواتي|أدواتك|ادواتك|الإيميل|الايميل|إيميلي|ايميلي)([؟?!.]|\s|$)|\b(my tools|tools|inbox)\b/i;
const SAYS_TOOLS = {
  test: (s: string) => s.length <= 45 && SEE_WORD.test(s) && SAYS_TOOLS_WORD.test(s) && !CHANGE_WORD.test(s) && !/(اربط|ربط|افصل|وقف|شغل|connect|disconnect)/i.test(s),
};
/** the rows that get a card: something to decide on */
const BRIEF_PROBLEMS = ['late', 'blocked', 'overloaded', 'at_risk', 'unassigned'];
const briefItem = (r: BriefRowWa) => ({ key: r.key, kind: r.action!.kind, task_id: r.action!.task_id, owner_id: r.action!.owner_id, due_at: r.action!.due_at });

/** a thanks or a one-word OK: answered at once, so no steps */
const SAYS_THANKS = /^(تم|تمام|شكرا|شكراً|مشكور|يعطيك العافية|اوكي|أوكي|ok|okay|thanks|thank you|👍|🙏|✅)[\s!.؟?]*$/i;

// Saree3's voice while he works (owner, 9 Nov: "Make it more funny like saree3 and keep the user attracted till you get
// the results"; he approved these lines): a playful "got it", what he's doing, and one more line if it takes a while
const anyOf = (xs: string[]) => xs[Math.floor(Math.random() * xs.length)];
const GOT_IT = {
  ar: ['👀 وصلت! سريع على الخط ⚡', '🏃‍♂️ قريتها… سريع بدأ يركض', '😎 تم الاستلام، خلّها علي'],
  en: ['👀 Got it! Saree3 is on it ⚡', '🏃‍♂️ Read it… Saree3 is off and running', '😎 Received. Leave it to me'],
};
const STEP = {
  forwarded: ['📨 أقرأ الرسالة وأطلّع منها الشغل…', '📨 Reading the message and pulling out the work…'],
  report: ['📊 أجمع لك الزبدة…', '📊 Boiling it down for you…'],
  needs: ['🔔 أجمع اللي يحتاجك…', '🔔 Rounding up what needs you…'],
  check: ['🕵️‍♂️ أفتّش في المهام واحد واحد…', '🕵️‍♂️ Going through the tasks one by one…'],
  create: ['✍️ أكتبها وأحطها في مكانها…', '✍️ Writing it up and putting it in place…'],
  think: ['🤔 أفكّر فيها صح…', '🤔 Giving it a proper think…'],
};
export const LISTENING = { ar: '🎧 أذني معك… أسمع وأكتب', en: '🎧 All ears… listening and writing it down' };
export const STILL_WORKING = {
  ar: ['⏳ شوي بس… سريع ما يتأخر 😅', '☕ صبّ لك قهوة، دقيقة وأرجع لك', '🔍 قربت… لقيت أطراف الخيط'],
  en: ['⏳ Just a bit… Saree3 is never late 😅', '☕ Grab a coffee, back in a minute', '🔍 Almost there… found the thread'],
};

/** the lines Muntej shows while it works (option 2 of the owner's pick, 9 Nov): got it, then what it's doing */
export function workingSteps(text: string, ar: boolean, forwarded = false): string {
  const t = text.toLowerCase();
  const step = forwarded
    ? STEP.forwarded
    : SAYS_REPORT.test(text) || /تقرير|ملخص|report|summary/.test(t)
      ? STEP.report
      : SAYS_NEEDS.test(text)
        ? STEP.needs
        : /(^|\s)(وش|ايش|إيش|كم|مين|متى|وين|هل|what|how|who|when|which|status)|المتأخر|متأخر|late|[؟?]/.test(t)
          ? STEP.check
          : /ذكر|ذكّر|خل |خلي|اطلب|أرسل|ارسل|سو |سوي|جهز|جهّز|ابي|أبي|remind|ask|send|prepare|make|create|assign|give/.test(t)
            ? STEP.create
            : STEP.think;
  return ar ? `${anyOf(GOT_IT.ar)}\n${step[0]}` : `${anyOf(GOT_IT.en)}\n${step[1]}`;
}
export const stillWorking = (ar: boolean) => anyOf(ar ? STILL_WORKING.ar : STILL_WORKING.en);

// the few words that skip the chat (Saudi and English ways of saying them)
const SAYS_REPORT = /^(ملخص|الملخص|تقرير|التقرير|تقريري|report|my report|summary|brief)[\s؟?!.]*$/i;
const SAYS_NEEDS = /^(وش يحتاجني|ايش يحتاجني|إيش يحتاجني|وش علي|وش عندي|what needs me|needs me|what's waiting|whats waiting)[\s؟?!.]*$/i;
// asking for a sign-in code (the app opens WhatsApp with this text ready to send)
const SAYS_CODE = /^(رمز الدخول|رمز دخول|الرمز|رمز|دخول|ادخل|sign[- ]?in code|login code|code|login)[\s؟?!.]*$/i;
/** «موضوع جديد» / «محادثة جديدة» alone, or with «:» and the first message of it */
const NEW_TOPIC = /^(?:(?:محادثة|محادثه|موضوع)\s+جديد[ةه]?|new\s+(?:chat|topic|subject))\s*(?:[:،,.!؟-]\s*([\s\S]*))?$/i;
const SAYS_HELP = /^(مساعدة|ساعدني|help|\?|؟|وش تقدر تسوي|what can you do)[\s؟?!.]*$/i;

/** With one number in several accounts: the profile a tap is about (the decision's manager, the task's assigner /
 *  owner, the item's owner, or someone in the same account), or for typed text the one with the newest open question
 *  (a note for "Send back", a fix in setup…). Null when nothing tells. */
async function whoseTap(m: WaMessage, people: { id: string; account_id: string }[]): Promise<string | null> {
  const admin = adminClient();
  const ids = new Set(people.map((p) => p.id));
  const tap = m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? m.button?.payload ?? '';
  if (!tap) {
    const { data: open } = await admin
      .from('wa_pending')
      .select('profile_id')
      .in('profile_id', [...ids])
      .gte('created_at', new Date(Date.now() - 60 * 60_000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1);
    return (open?.[0]?.profile_id as string | undefined) ?? null;
  }
  const [verb, a, b] = tap.split(':');
  let related: (string | null)[] = [];
  if (verb === 'd' && b) {
    const { data } = await admin.from('decisions').select('manager_id, requested_by').eq('id', b).maybeSingle();
    related = [data?.manager_id ?? null, data?.requested_by ?? null];
  } else if ((verb === 'r' || verb === 'h') && b) {
    const { data } = await admin.from('tasks').select('assigner_id, owner_id').eq('id', b).maybeSingle();
    related = verb === 'h' ? [data?.owner_id ?? null, data?.assigner_id ?? null] : [data?.assigner_id ?? null, data?.owner_id ?? null];
  } else if (['ok', 'no', 'tc', 'tg', 'tw', 'tn', 'tx', 'td', 'tt', 'tu', 'tv', 'tf', 'tz'].includes(verb) && a) {
    // (tc = a row of the tools drop-down: the seat that owns the item — reviewer, 10 Nov)
    const { data } = await admin.from('incoming_items').select('owner_id').eq('id', a).maybeSingle();
    related = [data?.owner_id ?? null];
  } else if (verb === 'om' && a) {
    // «🙋 عندي» under a task with no owner: the seat that gave it
    const { data } = await admin.from('tasks').select('assigner_id').eq('id', a).maybeSingle();
    related = [data?.assigner_id ?? null];
  } else if ((verb === 'xc' || verb === 'xk') && a) {
    // a cancel request: the seat that gave the task decides
    const { data } = await admin.from('tasks').select('assigner_id, owner_id').eq('id', a).maybeSingle();
    related = [data?.assigner_id ?? null, data?.owner_id ?? null];
  } else if ((verb === 'evc' || verb === 'evk') && a) {
    // «قفّلها ✓» / «لا، باقية» under «يبان إنها خلصت»: the seat the note was raised for, then the one doing the task
    const { data } = await admin.from('done_evidence').select('profile_id, task:tasks(owner_id, assigner_id)').eq('id', a).maybeSingle();
    const t = (data?.task ?? null) as { owner_id: string | null; assigner_id: string | null } | null;
    related = [(data?.profile_id as string | undefined) ?? null, t?.owner_id ?? null, t?.assigner_id ?? null];
  } else if ((verb === 'es' && b) || (verb === 'ec' && a)) {
    // a late-task card (escalation matrix): the seat it went to
    const { data } = await admin.from('decisions').select('manager_id').eq('id', verb === 'es' ? b : a).maybeSingle();
    related = [data?.manager_id ?? null];
  } else if ((verb === 'ma' && b) || (verb === 'mw' && a)) {
    // «🙋 طلب من أروى: تاخذ …» (ma:t|g|n:<decision>, mw:<decision>:<person>): the seat the ask went to
    const { data } = await admin.from('decisions').select('manager_id').eq('id', verb === 'ma' ? b : a).maybeSingle();
    related = [data?.manager_id ?? null];
  } else if (verb === 'mam' && a) {
    // «📋 شوف الباقي» under «👤 أعطيها لـ…»: the seat whose list it is
    const { data } = await admin.from('wa_pending').select('profile_id').eq('key', a).maybeSingle();
    related = [(data?.profile_id as string | undefined) ?? null];
  } else if (verb === 'ecm' && a) {
    // «📋 شوف الباقي» under a grouped late-task list: the seat whose list it is
    const { data } = await admin.from('wa_pending').select('profile_id').eq('key', a).maybeSingle();
    related = [(data?.profile_id as string | undefined) ?? null];
  } else if (verb === 'sz' && b) {
    // «🔕 ذكّرني بعدين» under a late reminder: the seat doing the task
    const { data } = await admin.from('tasks').select('owner_id').eq('id', b).maybeSingle();
    related = [data?.owner_id ?? null];
  } else if (verb === 'nd' && a) {
    // «📅 موعد جديد» under a late reminder: the seat doing the task (reviewer, 30 Nov, R162)
    const { data } = await admin.from('tasks').select('owner_id, assigner_id').eq('id', a).maybeSingle();
    related = [data?.owner_id ?? null, data?.assigner_id ?? null];
  } else if (verb === 'c' && a) {
    // a saved action (e.g. «🛑 ألغها» on a late reminder): the seat it was saved for
    const { data } = await admin.from('wa_pending').select('profile_id').eq('key', a).maybeSingle();
    related = [(data?.profile_id as string | undefined) ?? null];
  } else if (verb === 'tl') {
    // «شوف الباقي»: the seat whose list it is (its saved numbers)
    const { data } = await admin.from('wa_pending').select('profile_id').in('key', [...ids].map((id) => `tools:${id}`)).order('created_at', { ascending: false }).limit(1);
    related = [(data?.[0]?.profile_id as string | undefined) ?? null];
  }
  const known = related.filter((x): x is string => !!x);
  const direct = known.find((x) => ids.has(x));
  if (direct) return direct;
  if (!known.length) return null;
  const { data: accts } = await admin.from('profiles').select('account_id').in('id', known);
  const acct = new Set((accts ?? []).map((x) => x.account_id as string));
  return people.find((p) => acct.has(p.account_id))?.id ?? null;
}

async function handle(m: WaMessage, dry = false) {
  const admin = adminClient();
  const from = m.from.replace(/\D/g, '');
  // blue ticks and "typing…" first, for every message, even before we know who it is (owner, 9 Nov: "I need some
  // indication here that WhatsApp is working or thinking or reading"); best effort, it never stops the answer
  if (!dry) await waTyping(m.id).catch(() => false);
  // signing in from the app ("دخول منتج #K7F3QX", sent with one tap): approve that key for whoever this number is
  const login = m.type === 'text' ? (m.text?.body ?? '').match(/#([A-Z0-9]{6})\b/i) : null;
  if (login) {
    const { data: known } = await admin.from('profiles').select('id, locale').eq('phone', from).neq('status', 'deleted').eq('hidden', false).order('created_at').limit(1);
    const who = (known ?? [])[0];
    const ar = prefersArabic(who?.locale);
    if (!who)
      return void (await waText(
        from,
        'رقم الواتساب هذا مو مسجّل في منتج 🤔 اطلب من مديرك يضيفك بنفس الرقم، أو ادخل بإيميلك.\n\nThis WhatsApp number isn’t in Muntej. Ask your manager to add you with it, or sign in with your email.',
      ));
    if (!dry)
      await admin
        .from('wa_logins')
        .update({ profile_id: who.id, phone: from, approved_at: new Date().toISOString() })
        .eq('nonce', login[1].toUpperCase())
        .is('approved_at', null);
    await admin.from('profiles').update({ wa_last_inbound_at: new Date().toISOString() }).eq('phone', from);
    return void (await waText(from, ar ? 'تم ✅ ارجع لمنتج، دخّلتك 👋' : 'Done ✅ Go back to Muntej, you’re in 👋'));
  }
  // a sign-in code: anyone Muntej knows by this number, invited (no login yet) or not
  if (m.type === 'text' && SAYS_CODE.test((m.text?.body ?? '').trim())) {
    const { data: known } = await admin.from('profiles').select('id, locale').eq('phone', from).neq('status', 'deleted').eq('hidden', false).limit(1);
    const who = (known ?? [])[0];
    if (!who)
      return void (await waText(
        from,
        'رقمك مو مسجّل في منتج 🤔 اطلب من مديرك يضيفك برقم جوالك، أو ادخل بإيميلك.\n\nThis number isn’t in Muntej yet. Ask your manager to add you with it, or sign in with your email.',
      ));
    const code = newPin();
    if (!dry)
      await admin.from('phone_codes').upsert({ phone: from, code_hash: await sha256(`${from}:${code}`), tries: 0, expires_at: new Date(Date.now() + 10 * 60_000).toISOString() });
    const ar = prefersArabic(who.locale);
    return void (await waText(
      from,
      ar ? `رمز دخولك لمنتج: *${code}*\nصالح ١٠ دقايق. لا تعطيه أحد 🔒` : `Your Muntej sign-in code: *${code}*\nValid for 10 minutes. Don’t share it 🔒`,
    ));
  }
  // who sent it: their WhatsApp number on their profile; with several accounts, the one they work in now
  // the super admin's console seat answers only when it's the number's sole seat: otherwise WhatsApp is the
  // person's company seat (owner, 10 Nov: "Super admin should not receive notifications here")
  const findPeople = async () => {
    const r = await admin
      .from('profiles')
      .select('id, user_id, account_id, locale, full_name, role')
      .eq('phone', from)
      .eq('status', 'active')
      .eq('hidden', false)
      .not('user_id', 'is', null);
    const real = (r.data ?? []).filter((p) => p.role !== 'super_admin');
    return { ...r, data: real.length ? real : r.data };
  };
  let { data: people } = await findPeople();
  if (!people?.length) {
    // in the team already (their manager added this mobile) but never signed in: writing from that number proves it's
    // theirs, so this is their first sign-in, and the setup happens right here (onboarding release 3)
    const { data: invited } = await admin
      .from('profiles')
      .select('id, user_id, email, locale')
      .eq('phone', from)
      .neq('status', 'deleted')
      .eq('hidden', false)
      .order('created_at')
      .limit(1);
    if (invited?.length) {
      try {
        await sessionFor(admin, { ...invited[0], phone: from });
        ({ data: people } = await findPeople());
      } catch (e) {
        console.warn('whatsapp first sign-in', String(e));
      }
    }
    if (!people?.length && invited?.length) {
      await admin.from('profiles').update({ wa_last_inbound_at: new Date().toISOString() }).eq('id', invited[0].id);
      return void (await waText(
        from,
        invited[0].locale === 'en'
          ? 'Hi! 👋 Your team is already on Muntej. Install the app, choose "Sign in with my mobile number", and send me "Sign-in code" here: I reply with your code. Then talk to me here about your tasks anytime.'
          : 'هلا! 👋 فريقك موجود في منتج. نزّل التطبيق، اختر «ادخل برقم جوالي»، وأرسل لي هنا «رمز الدخول» وأرد عليك بالرمز. وبعدها كلّمني هنا عن مهامك أي وقت.',
      ));
    }
    if (!people?.length) {
      await waText(
        from,
        'هلا! 👋 رقمك مو مربوط بمنتج للحين. افتح منتج ← اربط أدواتك ← واتساب، وأضف رقمك. وبعدها كلّمني هنا مثل التطبيق بالضبط.\n\nHi! Your number isn’t linked to Muntej yet. Open Muntej → Connect your tools → WhatsApp and add it.',
      );
      return;
    }
  }
  // the 24 h window opens (or stays open) with every message they send
  // (writing to Muntej's number proves the number is theirs: WhatsApp counts as connected for alerts and reports)
  if (!dry)
    await admin
      .from('profiles')
      .update({ wa_last_inbound_at: new Date().toISOString(), whatsapp_connected: true })
      .in('id', people.map((p) => p.id));
  // the same pick as the reports (waProfileFor), so a report and its buttons talk about the same account
  // a tapped button belongs to the account its decision / task / item is in, and a typed answer to the account that
  // just asked for it (owner, 2 Nov: one number in two accounts → "I couldn't find that decision" / "Task not found")
  let pick = people.length > 1 ? ((await whoseTap(m, people)) ?? (await waProfileFor(admin, from))) : people[0].id;
  // one number in two logins (owner, 9 Nov: allowed AI on T2, WhatsApp answered as his other login and kept asking):
  // typing to Saree3 goes to a profile that allowed AI; a tapped button stays with the account it belongs to
  const tappedAny = m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? (m.type === 'button' ? m.button?.payload : undefined);
  if (people.length > 1 && !tappedAny && !(await aiAllowed(pick, admin))) {
    for (const p of people) if (p.id !== pick && (await aiAllowed(p.id, admin))) { pick = p.id; break; }
  }
  // a typed answer goes to the seat that just asked for it: «↩️ رجّعها» / «💬 رد عليه» / "something's wrong" wait
  // (30 min) on the seat whose button was tapped (owner, 10 Nov: Nouran tapped «رجّعها» on T2, typed why, and it
  // reached her other seat, which didn't know which task)
  if (people.length > 1 && !tappedAny) {
    const { data: waiting } = await admin
      .from('wa_pending')
      .select('profile_id, key')
      .in('profile_id', people.map((p) => p.id))
      .or(people.flatMap((p) => ['note', 'cm', 'obfix', 'da'].map((k) => `key.eq.${k}:${p.id}`)).join(','))
      .gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1);
    if (waiting?.[0]) pick = waiting[0].profile_id as string;
  }
  const me = (people.find((p) => p.id === pick) ?? people[0]) as Me;
  const ar = prefersArabic(me.locale);
  const lang = ar ? 'ar' : me.locale === 'hi' ? 'hi' : 'en';
  const rtl = (s: string) => rtlOf(ar, s);
  const say = (s: string) => waText(from, rtl(s));
  // PostHog: how people use WhatsApp (what kind of message, never its words)
  if (!dry)
    await phCapture([
      {
        distinctId: me.id,
        event: 'whatsapp_message',
        properties: {
          type: m.type,
          tap: (m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? m.button?.payload ?? '').split(':')[0] || null,
          forwarded: !!m.context?.forwarded,
        },
      },
    ]);

  // an invited manager / employee who hasn't set up yet: the same short setup as the app's chat, right here
  const { data: ob } = await admin.from('onboarding').select('kind, account_named, finished_at').eq('profile_id', me.id).maybeSingle();
  const setupOpen = ob?.kind === 'member' && !ob.finished_at && !ob.account_named;

  // ── taps ──
  const tapped = m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? (m.type === 'button' ? m.button?.payload : undefined);
  if (tapped) return void (await onTap(tapped));
  // «موضوع جديد» / «محادثة جديدة» (owner, 2 Dec 2026): a clean start here, before any waiting answer takes the words.
  // With more words after it, the rest is the first message of the new subject. Testers first (R69)
  if (m.type === 'text') {
    const rest = await freshTopic(m.text?.body ?? '');
    if (rest === '') return;
    if (rest !== null) m.text = { ...m.text, body: rest };
  }
  // a typed answer to «رد عليه» / «رجّعها» needs no AI: it lands before the AI check
  if (m.type === 'text' && (m.text?.body ?? '').trim() && (await pendingAnswer((m.text?.body ?? '').trim()))) return;
  // what they write or say goes to the AI: only once they allowed it in the app (Apple 5.1.2)
  if (!(await aiAllowed(me.id, admin)))
    return void (await say(
      ar
        ? 'قبل ما أقرأ رسايلك بالذكاء الاصطناعي أحتاج إذنك 🙏 افتح تطبيق منتج ← الإعدادات ← «مساعد الذكاء الاصطناعي (OpenAI)» واسمح له، وبعدها كلمني هنا.'
        : 'Before I read your messages with AI I need your permission 🙏 Open the Muntej app → Settings → “AI assistant (OpenAI)” and allow it, then talk to me here.',
    ));
  // the first message they send before setting up: Saree3 says hello and confirms what's filled in (once)
  if (setupOpen && !(await pendingKey(`obw:${me.id}`, 7 * 24 * 60))) return void (await obWelcome());

  // ── what they said: a text, or a voice note written down ──
  let text = '';
  if (m.type === 'text') text = m.text?.body ?? '';
  else if (m.type === 'audio' || m.type === 'voice') {
    // writing a voice note down takes a few seconds: say so first
    if (!dry) await say(ar ? LISTENING.ar : LISTENING.en);
    text = await transcribe((m.audio ?? m.voice)!.id, ar);
  }
  else return void (await say(ar ? 'أرسل لي نص أو رسالة صوتية 🎤 وأنا أتصرف' : 'Send me a text or a voice note 🎤 and I’ll take it from there'));
  text = text.trim();
  if (!text) return void (await say(ar ? 'ما سمعت شي واضح في الرسالة 🤔 جرّب مرة ثانية؟' : 'I couldn’t hear anything clear 🤔 Try again?'));

  // «موضوع جديد» said in a voice note, before any waiting answer takes it
  if (m.type !== 'text') {
    const rest = await freshTopic(text);
    if (rest === '') return;
    if (rest !== null) text = rest;
  }
  if (await pendingAnswer(text)) return;


  // "something's wrong" in their setup: this message says what, and goes to their manager as a task to fix it
  if (await pendingKey(`obfix:${me.id}`, 30)) {
    await admin.from('wa_pending').delete().eq('key', `obfix:${me.id}`);
    const f = await setupFacts();
    await chat({ message: ar ? `اطلب من ${f.boss ?? 'مديري'} يصحّح بياناتي في منتج: ${text}` : `Ask ${f.boss ?? 'my manager'} to fix my details in Muntej: ${text}`, source: 'text' });
    return void (await obOk());
  }

  // numbers after the list of tasks found in tools ("1 3 5", "تجاهل 2 6", "الكل"): approve / ignore in one go
  const chosen = parsePick(text);
  if (chosen && (await toolList())) return void (await applyPick(chosen));

  // «ايه هي؟» / "what is it?" right after Muntej told them about something: show that thing, never guess (owner, 10 Nov:
  // after «لقيت مهمة وحدة لك» the chat answered about another task's definition of done)
  if (WHAT_IS_IT.test(text.trim())) {
    // the latest alert on ANY seat of this number (two company seats: it may be on the other one — reviewer, 10 Nov)
    const { data: last } = await admin
      .from('alerts')
      .select('kind, task_id, profile_id, dedupe_key')
      .in('profile_id', people.map((p) => p.id))
      .not('delivered_at', 'is', null)
      .gte('delivered_at', new Date(Date.now() - 2 * 3_600_000).toISOString())
      .order('delivered_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (last?.kind === 'tools_found') {
      // exactly the items that alert named
      const tools = await toolCardsFor(admin, foundItemIds(last.dedupe_key as string | null), ar);
      if (tools.length) return void (await sendCards(from, ar, tools, 3));
      return void (await say(ar ? 'كانت من أدواتك، وما عاد فيه شي ينتظرك منها 👌' : 'It was from your tools, and nothing from them is waiting any more 👌'));
    }
    if (last?.task_id) {
      const seat = last.profile_id as string;
      // (never the comment card itself: the alert IS that comment — the task's own card or the task, R115)
      const card = (await needsYouCards(admin, seat, ar)).find((c) => c.taskId === last.task_id && c.kind !== 'comment');
      if (card) return void (await waButtons(from, card.body, card.buttons));
      // no card for it: the task itself, never a guess (R115)
      const { data: t } = await admin.from('tasks').select('id, title, translations, due_at, status, owner_id').eq('id', last.task_id).maybeSingle();
      if (t) {
        const title = titleIn(t as never, ar ? 'ar' : 'en');
        const due = t.due_at ? `\n⏰ ${whenText(t.due_at as string, ar)}` : '';
        const openMine = t.owner_id === seat && ['assigned', 'in_progress', 'blocked', 'returned'].includes(t.status as string);
        if (openMine)
          return void (await waButtons(from, rtl(`📝 *${title}*${due}`), [
            { id: `h:done:${t.id}`, title: ar ? '✅ خلصت' : '✅ Done' },
            { id: `h:need_time:${t.id}`, title: ar ? '⏳ أبي وقت' : '⏳ Need time' },
            { id: `h:blocked:${t.id}`, title: ar ? '🆘 أبي مساعدة' : '🆘 Need help' },
          ]));
        return void (await say(`📝 *${title}*${due}\n${ar ? 'تفاصيلها في منتج ← المهام' : 'Details in Muntej → Tasks'}`));
      }
    }
  }
  if (SAYS_HELP.test(text)) return void (await say(helpText(ar)));
  // late work: straight from the data, with its list and cards, and no "thinking…" lines first (owner, 21 Nov: "A lot
  // of discussion with no quick action"); forwarded messages still go to the tasks-for-your-OK path
  if (!(m.context?.forwarded || m.context?.frequently_forwarded) && SAYS_LATE.test(text.trim())) return void (await lateBrief(text));
  // the tasks found in your tools: the same list as «لقيت مهام في أدواتك», each with its card and buttons (owner, 21 Nov:
  // "Why it doesn't know the tools" — «شوف المهام ف الادوات» went to the AI, which asked what "الأدوات" is)
  if (!(m.context?.forwarded || m.context?.frequently_forwarded) && SAYS_TOOLS.test(text.trim())) {
    const tools = (await needsYouCards(admin, me.id, ar)).filter((c) => c.kind === 'tool' && c.ref);
    if (!tools.length) return void (await say(ar ? 'ما فيه شي ينتظرك من أدواتك 👌 أول ما ألقى مهمة في إيميلك أو الشات أو الاجتماعات أجيبها لك هنا.' : 'Nothing from your tools is waiting 👌 As soon as I find a task in your email, chats or meetings, I’ll bring it here.'));
    return void (await sendToolList(tools));
  }
  // what Muntej is doing, in the chat itself (owner, 9 Nov: "Need more than typing in the chat itself, something like
  // Claude in simple way"; he picked option 2): read it, then the step, before the work starts
  if (!dry && !SAYS_THANKS.test(text)) await say(workingSteps(text, ar, !!(m.context?.forwarded || m.context?.frequently_forwarded)));
  if (SAYS_NEEDS.test(text)) return void (await needsYou(10));
  if (SAYS_REPORT.test(text)) return void (await report('auto'));

  // someone else's message they forwarded: the tasks in it wait for their OK (Approve / Ignore), as before
  if (m.context?.forwarded || m.context?.frequently_forwarded) return void (await ingestForwarded(text));

  // everything else is a turn of their chat with Saree3, as them
  await chat({ message: text, source: m.type === 'text' ? 'text' : 'voice' });

  // ─── helpers (they share me / from / lang) ───

  /** «موضوع جديد»: a clean start on every seat of this number. null = not that; '' = only that (answered); else the rest */
  async function freshTopic(said: string): Promise<string | null> {
    const hit = NEW_TOPIC.exec(said.trim());
    if (!hit || (await admin.rpc('feature_on_for', { p_key: 'new_chat', p_profile: me.id })).data !== true) return null;
    for (const p of people ?? [me]) await admin.rpc('chat_fresh', { p_profile: p.id });
    const rest = (hit[1] ?? '').trim();
    if (!rest) await say(ar ? 'تمام، موضوع جديد 👌 وش عندك؟' : 'Okay, a new subject 👌 What do you have?');
    return rest;
  }

  /** one more Saree3 line if the work takes over 6 s, always sent before the answer (never after it) */
  async function patiently<T>(work: Promise<T>): Promise<T> {
    let late = null as Promise<unknown> | null;
    const timer = dry ? null : setTimeout(() => (late = say(stillWorking(ar)).catch(() => null)), 6_000);
    try {
      return await work;
    } finally {
      if (timer) clearTimeout(timer);
      if (late) await late;
    }
  }

  async function chat(body: Record<string, unknown>) {
    try {
      const token = await userToken(admin, me.user_id);
      const out = await patiently(callAs<{ messages: ChatMsg[] }>(token, 'muntej-chat', { ...body, lang, channel: 'whatsapp' }));
      const bot = [...(out.messages ?? [])].reverse().find((x) => x && (x as { role?: string }).role !== 'user') ?? out.messages?.at(-1);
      if (bot) await render(bot);
    } catch (e) {
      console.error('whatsapp chat', String(e));
      await say(ar ? `ما زبطت معي 😅 ${String((e as Error).message ?? e).slice(0, 160)}` : `That didn’t work 😅 ${String((e as Error).message ?? e).slice(0, 160)}`);
    }
  }

  /** Saree3's reply in WhatsApp: his words, then the card as buttons (or a list when there are more than 3 choices) */
  async function render(bot: ChatMsg) {
    const p = (bot.payload ?? {}) as Record<string, any>;
    const lines: string[] = [bot.content];
    const buttons: WaButton[] = [];
    // a team brief: its first task card follows the message (owner, 21 Nov)
    let firstCard: string | null = null;
    let list: { button: string; rows: WaRow[] } | null = null;
    const act = async (title: string, body: Record<string, unknown>) => buttons.push({ id: `c:${await pend(admin, me.id, body)}`, title });
    const no = () => buttons.push({ id: 'x:', title: ar ? '✖️ لا، خلّها' : '✖️ No, leave it' });
    const confirm = ar ? '✅ أكّد' : '✅ Confirm';
    const card = (t: { title: string; owner_name?: string | null; due_at?: string | null }) =>
      [`📝 *${t.title}*`, `👤 ${t.owner_name ?? (ar ? 'ما لها أحد' : 'Nobody yet')}`, ...(t.due_at ? [`⏰ ${whenText(t.due_at, ar)}`] : [])].join('\n');

    // meetings in the calendar (backlog 3.00f): the card as lines and its buttons (one pend key each, so ids never
    // repeat, R123); every tap is re-checked against the row on the server (R133)
    const meetingAct = (title: string, apply: Record<string, unknown>) => act(title, { chat: { apply_meeting: apply } });
    if (p.connect_calendar) lines.push('', ar ? '📅 اربط تقويم قوقل من منتج ← أدواتك ← تقويم قوقل، وأرسل الدعوات من هنا.' : '📅 Connect Google Calendar in Muntej → Your tools → Google Calendar to send invites from here.');
    if (p.meeting_change) {
      const c = p.meeting_change;
      await meetingAct(ar ? '✅ أكّد' : '✅ Confirm', { meeting_id: c.meeting_id, op: c.op, starts_at: c.starts_at ?? null, confirmed: true });
      no();
    } else if (p.meeting_options) {
      // «⋯ خيارات»: each free time is a row that moves the card there, then «مو الحين» (one pend key per row, R123)
      const o = p.meeting_options;
      const rows: WaRow[] = [];
      for (const s of (o.slots ?? []) as string[])
        rows.push({
          id: `c:${await pend(admin, me.id, { chat: { apply_meeting: { meeting_id: o.meeting_id, op: 'retime', starts_at: s } } })}`,
          title: `🕒 ${new Intl.DateTimeFormat(ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { timeZone: 'Asia/Riyadh', weekday: 'short' }).format(new Date(s))} ${hhmm(s)}`,
          description: ar ? 'غيّر الوقت لهذا' : 'Change the time to this',
        });
      rows.push({ id: `c:${await pend(admin, me.id, { chat: { apply_meeting: { meeting_id: o.meeting_id, op: 'not_now' } } })}`, title: ar ? '✖️ مو الحين' : '✖️ Not now' });
      if (!(o.slots ?? []).length) lines.push('', ar ? 'ما لقيت وقت فاضي للكل بالأيام الجاية. اكتب الوقت اللي تبيه، مثل «خلها 11».' : 'No time everyone is free in the next days. Type the time you want.');
      list = { button: ar ? '⋯ خيارات' : '⋯ Options', rows };
    } else if (p.meeting_times) {
      for (const s of (p.meeting_times.slots ?? []) as string[]) {
        const day = new Intl.DateTimeFormat(ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { timeZone: 'Asia/Riyadh', weekday: 'short' }).format(new Date(s));
        await meetingAct(`🕐 ${day} ${hhmm(s)}`, { meeting_id: p.meeting_times.meeting_id, op: 'retime', starts_at: s });
      }
    } else if (p.meeting) {
      const m = p.meeting;
      // one line per person (email, team / outside, free / busy / unseen), the description, the typo warning, and whose
      // Google email it comes from (owner, 5 Dec 2026)
      lines.push('', ...waCardLines(m, ar));
      if (m.status === 'sent' && m.html_link) lines.push(`📆 ${ar ? 'افتح في التقويم' : 'Open in Calendar'}: ${m.html_link}`);
      if (['proposed', 'failed', 'awaiting_permission'].includes(m.status) && !p.meeting_grant) {
        await meetingAct(ar ? '📨 أرسل الدعوة' : '📨 Send invite', { meeting_id: m.id, op: 'send' });
        // «✏️ عدّل المدعوين» → «مين تشيل أو تضيف؟»; the next message edits the same card. Three reply buttons only, so
        // «غيّر الوقت» (the 3 free times) and «مو الحين» sit in «⋯ خيارات» (owner, 5 Dec 2026); «خلها 11» typed works too
        await meetingAct(ar ? '✏️ عدّل المدعوين' : '✏️ Edit invitees', { meeting_id: m.id, op: 'edit_ask' });
        await meetingAct(ar ? '⋯ خيارات' : '⋯ Options', { meeting_id: m.id, op: 'options' });
      } else if (m.status === 'sent') {
        await meetingAct(ar ? '🛑 ألغها' : '🛑 Cancel it', { meeting_id: m.id, op: 'cancel' });
        if (p.task_closed?.log_id) await act(ar ? '↩️ رجّع المهمة' : '↩️ Reopen the task', { chat: { undo_log_id: p.task_closed.log_id } });
      }
    } else if (p.confirm_update && p.proposed_patch && p.id) {
      await act(confirm, { chat: { apply: { task_id: p.id, patch: p.proposed_patch } } });
      no();
    } else if (p.confirm_delete && p.id) {
      await act(ar ? '🛑 ألغها' : '🛑 Cancel it', { rpc: 'cancel_task', args: { p_task: p.id }, done: ar ? 'ألغيتها 🛑 ووقفت متابعتها' : 'Cancelled 🛑 and stopped its follow-ups' });
      no();
    } else if (Array.isArray(p.candidates)) {
      const rows: WaRow[] = [];
      for (const c of p.candidates.slice(0, 10))
        rows.push({
          id: `c:${await pend(admin, me.id, { chat: { message: p.original_message, focus_task_id: c.id } })}`,
          title: c.title,
          description: [c.owner_name, c.due_at ? whenText(c.due_at, ar) : null].filter(Boolean).join(' · '),
        });
      list = { button: ar ? 'اختر المهمة' : 'Pick the task', rows };
    } else if (p.bulk_proposal) {
      const b = p.bulk_proposal;
      lines.push('', ...b.items.slice(0, 8).map((i: any) => `• ${i.title}${i.owner_name ? ` (${i.owner_name})` : ''}`));
      if (b.items.length > 8) lines.push(ar ? `+${b.items.length - 8} غيرها` : `+${b.items.length - 8} more`);
      // no tick boxes on WhatsApp: leaving some out is one more message
      lines.push('', ar ? 'تبي تستثني وحدة؟ قل لي «كلها إلا …»' : 'Want to leave one out? Say "all except …"');
      await act(ar ? `✅ طبّقها (${b.items.length})` : `✅ Apply (${b.items.length})`, { chat: { apply_bulk: { ids: b.items.map((i: any) => i.id), change: b.change } } });
      no();
    } else if (p.people_choice) {
      const c = p.people_choice;
      const rows: WaRow[] = [];
      for (const person of c.people.slice(0, 9))
        rows.push({ id: `c:${await pend(admin, me.id, { chat: { apply_create: { task: c.task, owner_ids: [person.id] } } })}`, title: person.name ?? '…' });
      if (c.can_share)
        rows.push({
          id: `c:${await pend(admin, me.id, { chat: { apply_create: { task: c.task, owner_ids: c.people.map((x: any) => x.id), mode: 'shared' } } })}`,
          title: ar ? '👥 كلهم سوا' : '👥 All of them together',
        });
      if (rows.length <= 3) for (const r of rows) buttons.push({ id: r.id, title: r.title });
      else list = { button: ar ? 'اختر الشخص' : 'Pick the person', rows };
    } else if (p.duplicate) {
      const d = p.duplicate;
      lines.push('', card(d.existing));
      await act(ar ? '✏️ حدّث الموجودة' : '✏️ Update that one', { chat: { apply: { task_id: d.existing.id, patch: d.patch } } });
      await act(ar ? '➕ سوّ جديدة' : '➕ Make a new one', { chat: { apply_create: { task: d.task, force: true } } });
      no();
    } else if (p.team_draft) {
      const d = p.team_draft;
      lines.push('', ...(d.names as string[]).map((x) => `• ${x}`), ...(d.count > d.names.length ? [ar ? `+${d.count - d.names.length} غيرهم` : `+${d.count - d.names.length} more`] : []));
      lines.push('', ar ? 'تبي تعدّل؟ افتح منتج ← فريقك ← ابنِ فريقك' : 'Want to fix something first? Open Muntej → Team → Build your team');
      await act(ar ? '✅ أكّد الفريق' : '✅ Confirm the team', { team_apply: d.id });
      no();
    } else if (p.org_proposal || p.objective_proposal || p.recurring_proposal) {
      const o = p.org_proposal ?? p.objective_proposal ?? p.recurring_proposal;
      if (o.summary_lines?.length) lines.push('', ...o.summary_lines.map((l: string) => `• ${l}`));
      await act(
        confirm,
        p.org_proposal
          ? { chat: { apply_org: { patch: o.patch } } }
          : p.objective_proposal
            ? { chat: { apply_objective: { op: o.op, objective_id: o.objective_id, patch: o.patch } } }
            : { chat: { apply_recurring: { recurring_id: o.recurring_id, patch: o.patch } } },
      );
      no();
    } else if (p.brief) {
      // owner, 21 Nov: "I didn't understand anything and why only one action" (option 1): one short line per task, built
      // from the data (the server's numbers, no model words), what I already did, then «📋 شوف المهام»: tap one and its
      // card comes with its own buttons, then the next one (R160)
      const b = await briefList((p.brief.rows ?? []) as BriefRowWa[], bot.id);
      lines.push(...b.lines);
      if (b.list) list = b.list;
      firstCard = b.key;
    } else if (p.bulk_done?.log_id || p.bulk_done?.log_ids?.length) {
      await act(ar ? '↩️ تراجع' : '↩️ Undo', p.bulk_done.log_ids?.length ? { chat: { undo_log_ids: p.bulk_done.log_ids } } : { chat: { undo_log_id: p.bulk_done.log_id } });
    } else if (Array.isArray(p.created_list) && p.created_list.length) {
      lines.push('', ...p.created_list.map((t: any) => card(t)));
    } else if (typeof p.id === 'string' && (bot.action === 'created' || bot.action === 'updated' || Array.isArray(p.owner_options))) {
      lines.push('', card(p as any));
      if (p.undo_log_id) await act(ar ? '↩️ تراجع' : '↩️ Undo', { chat: { undo_log_id: p.undo_log_id } });
      // «مين المسؤول؟» in one tap, as in the app (owner, 3 Dec 2026): me first, then the people the task names
      const owners = (Array.isArray(p.owner_options) ? p.owner_options : []) as { id: string; name: string; self: boolean }[];
      if (owners.length && !buttons.length) {
        const rows: WaRow[] = [];
        for (const o of owners.slice(0, 9))
          rows.push({ id: `c:${await pend(admin, me.id, { chat: { apply: { task_id: p.id, patch: { owner_id: o.id }, if_unowned: true } } })}`, title: o.self ? (ar ? '🙋 عندي' : '🙋 Me') : `👤 ${o.name}`.slice(0, 24) });
        if (rows.length <= 3) for (const r of rows) buttons.push({ id: r.id, title: r.title });
        else list = { button: ar ? 'مين المسؤول؟' : 'Who owns it?', rows };
      }
    }
    // ideas for what to say next: a short list, only when nothing else is waiting for a tap
    if (!buttons.length && !list && Array.isArray(p.suggestions) && p.suggestions.length) {
      const rows: WaRow[] = [];
      for (const s of (p.suggestions as string[]).slice(0, 5)) rows.push({ id: `c:${await pend(admin, me.id, { chat: { message: s } })}`, title: s, description: s.length > 24 ? s : undefined });
      list = { button: ar ? '💡 وش بعد؟' : '💡 What next?', rows };
    }

    const body = rtl(lines.join('\n').trim());
    // the "send invites" permission: one button that opens Google's page (nothing was sent yet)
    if (p.meeting_grant?.url) await waCta(from, body, ar ? 'اسمح بالإرسال' : 'Allow sending', String(p.meeting_grant.url));
    else if (list) await waList(from, body, list.button, list.rows);
    else if (buttons.length) await waButtons(from, body, buttons);
    else await waText(from, body);
    if (firstCard) await briefCard(firstCard, 0);
  }

  /** «مهمة وحدة / مهمتين / 3 مهام / 11 مهمة» and the like (R55) */
  // (function declarations, not const arrows: they're used by code that runs before these lines — reviewer, R137)
  function arCountOf(n: number, one: string, two: string, few: string, many: string) {
    return n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`;
  }
  /** a title inside a sentence keeps its own direction and its «» (R53) */
  function quoted(title: string) {
    return ar ? `«⁨${title}⁩»` : `"⁨${title}⁩"`;
  }

  /** the brief's lines (one per task, the server's words) and «📋 شوف المهام»: shared by Saree3's answer and «المتأخر» */
  async function briefList(rows: BriefRowWa[], sourceId: string): Promise<{ lines: string[]; list: { button: string; rows: WaRow[] } | null; key: string | null }> {
    const withTask = rows.filter((r) => r.task_id && r.task_title && BRIEF_PROBLEMS.includes(r.status));
    const problems = withTask.slice(0, 9);
    // a person with no task to point at (overloaded, blocked): a line, no card (reviewer, 20 Nov)
    const peopleOnly = rows.filter((r) => !r.task_id && r.person_name && BRIEF_PROBLEMS.includes(r.status));
    const fine = rows.filter((r) => !BRIEF_PROBLEMS.includes(r.status)).length;
    // one line per PERSON, not per task: the tasks themselves are in the cards and the list, never twice (owner, 21 Nov:
    // "Duplicate the view with no actions")
    // grouped by the person (their id, never the first name: two Mohameds stay apart), with what kind each is
    // («مهمتين متأخرة، وحدة موقوفة») — reviewer, 21 Nov
    const KIND: Record<string, [string, string]> = {
      late: ['متأخرة', 'late'],
      blocked: ['موقوفة', 'blocked'],
      overloaded: ['زحمة عليه', 'on a full plate'],
      at_risk: ['ممكن تتأخر', 'at risk'],
      unassigned: ['ما لها أحد', 'unassigned'],
    };
    const groups = new Map<string, { who: string; kinds: Map<string, number>; n: number }>();
    for (const r of withTask) {
      const id = r.owner_id ?? `name:${r.person_name ?? '-'}`;
      const g = groups.get(id) ?? { who: r.person_name ?? (ar ? 'ما لها أحد' : 'nobody'), kinds: new Map(), n: 0 };
      g.kinds.set(r.status, (g.kinds.get(r.status) ?? 0) + 1);
      g.n++;
      groups.set(id, g);
    }
    const kindsText = (k: Map<string, number>) =>
      [...k]
        .map(([s, n]) => (ar ? `${arCountOf(n, 'مهمة وحدة', 'مهمتين', 'مهام', 'مهمة')} ${KIND[s]?.[0] ?? ''}` : `${n} ${KIND[s]?.[1] ?? ''}`).trim())
        .join(ar ? '، ' : ', ');
    const lines = [
      '',
      ...[...groups.values()].sort((a, b) => b.n - a.n).map((g) => `• ${g.who}: ${kindsText(g.kinds)}`),
      ...peopleOnly.map((r) => `• ${r.person_name}${r.metric ? (ar ? `، ${r.metric}` : `, ${r.metric}`) : ''}`),
    ];
    if (withTask.length > problems.length) {
      const more = withTask.length - problems.length;
      lines.push(ar ? `(أول ${problems.length} هنا، و${arCountOf(more, 'وحدة ثانية', 'ثنتين ثانيات', 'غيرها', 'غيرها')} في منتج ← المهام ← متأخرة)` : `(the first ${problems.length} here; ${more} more in Muntej → Tasks → Late)`);
    }
    if (fine) lines.push(ar ? `✅ ${arCountOf(fine, 'واحد ماشي تمام', 'اثنين ماشين تمام', 'ماشين تمام', 'ماشين تمام')}` : `✅ ${fine} on track`);
    const reminded = problems.filter((r) => r.auto?.now).length;
    const earlier = problems.filter((r) => r.auto && !r.auto.now).length;
    if (reminded) lines.push('', ar ? `🔔 ذكّرت ${arCountOf(reminded, 'واحد', 'اثنين', 'منهم', 'منهم')} الحين، مرة باليوم بس` : `🔔 I reminded ${reminded} of them just now (once a day at most)`);
    else if (earlier) lines.push('', ar ? `🔔 ذكّرت ${arCountOf(earlier, 'واحد', 'اثنين', 'منهم', 'منهم')} اليوم` : `🔔 I already reminded ${earlier} of them today`);
    if (!problems.length) return { lines, list: null, key: null };
    lines.push(
      '',
      ar
        ? '👇 أول مهمة جاتك تحت بأزرارها، و«➡️ التالية» تمشيك عليها كلها.\nتبي وحدة معيّنة؟ اضغط «شوف المهام» واختر.'
        : '👇 The first task is below with its buttons; «➡️ Next» walks you through them all.\nWant a specific one? Tap «See the tasks» and pick.',
    );
    const key = await pend(admin, me.id, { brief_cards: { source_id: sourceId, rows: problems } });
    const rowsWa: WaRow[] = problems.map((r, i) => ({
      id: `bc:${key}:${i}`,
      title: shortTitle({ title: r.task_title! }, 24),
      description: [r.person_name, r.metric].filter(Boolean).join(' · ').slice(0, 72) || undefined,
    }));
    const fixes = problems.filter((r) => r.action && r.manage);
    if (fixes.length > 1)
      rowsWa.push({
        id: `c:${await pend(admin, me.id, { chat: { apply_brief: { source_id: sourceId, items: fixes.map(briefItem) } } })}`,
        title: ar ? `⚡ اقتراحاتي كلها (${fixes.length})` : `⚡ All my fixes (${fixes.length})`,
        description: ar ? 'كل التأجيل والتحويل اللي في البطاقات، مرة وحدة' : 'Every new date and move from the cards, at once',
      });
    return { lines, list: { button: ar ? `📋 شوف المهام (${problems.length})` : `📋 See the tasks (${problems.length})`, rows: rowsWa }, key };
  }

  /** the people this reader can see late work for, as Saree3's own brief does: everyone below them at any depth
   *  (invited ones too), or the whole company for an admin (reviewer, 20 Nov) */
  async function teamScope() {
    const { data: self } = await admin.from('profiles').select('role, account_id').eq('id', me.id).maybeSingle();
    const { data: ppl } = await admin
      .from('profiles')
      .select('id, full_name, full_name_ar, manager_id, status')
      .eq('account_id', self?.account_id ?? '')
      .in('status', ['active', 'pending']);
    const all = (ppl ?? []) as { id: string; full_name: string; full_name_ar: string | null; manager_id: string | null; status: string }[];
    const byId = new Map(all.map((p) => [p.id, p]));
    const admin_ = self?.role === 'admin' || self?.role === 'super_admin';
    const below = (id: string) => {
      const seen = new Set<string>();
      let cur = byId.get(id)?.manager_id ?? null;
      while (cur && !seen.has(cur)) {
        if (cur === me.id) return true;
        seen.add(cur);
        cur = byId.get(cur)?.manager_id ?? null;
      }
      return false;
    };
    const team = all.filter((p) => p.id !== me.id && (admin_ || below(p.id)));
    return { all, team, byId, isAdmin: admin_, accountId: self?.account_id as string | undefined };
  }

  /** «اعطيني كل المتأخر» / «وش المتأخر؟»: straight from the data, no AI round and no question back (owner, 21 Nov:
   *  "A lot of discussion with no quick action"). The late tasks you gave or your team owns (a teammate's name narrows
   *  it; two who fit → which one), then your own; the same list and cards as the brief. `onlyId`: a picked person */
  async function lateBrief(msg: string, onlyId?: string) {
    const OPEN_ = ['assigned', 'in_progress', 'blocked', 'returned'];
    const s = await teamScope();
    const teamIds = new Set(s.team.map((p) => p.id));
    // a name in the message, matched against the whole team (not only people with late work) (reviewer, 20 Nov)
    const words = new Set(msg.replace(/[؟?،,.!:«»"]/g, ' ').split(/\s+/).filter(Boolean).map((w) => w.toLowerCase()));
    const fits = onlyId
      ? s.team.filter((p) => p.id === onlyId)
      : s.team.filter((p) => [p.full_name, p.full_name_ar].some((n) => !!n && n.split(' ')[0].length > 1 && words.has(n.split(' ')[0].toLowerCase())));
    const nameOf = (p: { full_name: string; full_name_ar: string | null }) => ((ar && p.full_name_ar) || p.full_name).split(' ')[0];
    if (fits.length > 1) {
      const rows: WaRow[] = fits.slice(0, 10).map((p) => ({ id: `ln:${p.id}`, title: ((ar && p.full_name_ar) || p.full_name).slice(0, 24) }));
      return void (await waList(from, rtl(ar ? 'تقصد مين؟' : 'Who do you mean?'), ar ? 'اختر الشخص' : 'Pick the person', rows));
    }
    const named = fits[0];
    let q = admin.from('tasks').select('id, title, translations, due_at, owner_id, assigner_id, status').in('status', OPEN_).lt('due_at', new Date().toISOString());
    if (named) q = q.eq('owner_id', named.id);
    // (tasks have no company column: an admin's company is everyone in it)
    else if (s.isAdmin && s.all.length) q = q.in('owner_id', s.all.map((p) => p.id));
    else q = q.or(`assigner_id.eq.${me.id},owner_id.eq.${me.id}${teamIds.size ? `,owner_id.in.(${[...teamIds].join(',')})` : ''}`);
    const { data: late } = await q.order('due_at').limit(40);
    const tasks = (late ?? []) as { id: string; title: string; translations: Record<string, { title?: string }> | null; due_at: string; owner_id: string | null; assigner_id: string | null; status: string }[];
    const ordered = [...tasks.filter((x) => x.owner_id !== me.id), ...tasks.filter((x) => x.owner_id === me.id)];
    if (!ordered.length)
      return void (await say(named ? (ar ? `ما عند ${nameOf(named)} شي متأخر 👌` : `Nothing late for ${nameOf(named)} 👌`) : ar ? 'ما فيه شي متأخر 👌 كل شي ماشي.' : 'Nothing is late 👌 all on track.'));
    // what I already did today on them
    const dayStart = new Date(Date.now() + 3 * 3_600_000);
    dayStart.setUTCHours(0, 0, 0, 0);
    const { data: marks } = await admin
      .from('autopilot_marks')
      .select('key, task_id, created_at')
      .in('task_id', ordered.map((x) => x.id))
      .gte('created_at', new Date(dayStart.getTime() - 3 * 3_600_000).toISOString());
    const did = new Map<string, string>();
    for (const mk of (marks ?? []) as { key: string; task_id: string; created_at: string }[]) if (/^(chase|blocked|step|brief):/.test(mk.key) && !did.has(mk.task_id)) did.set(mk.task_id, mk.created_at);
    const newDue = new Date(workingDaysAhead17(Date.now(), 2)).toISOString();
    const arDays = (d: number) => arCountOf(d, 'يوم', 'يومين', 'أيام', 'يوم');
    const rows: BriefRowWa[] = ordered.map((x) => {
      const d = Math.max(1, Math.floor((Date.now() - Date.parse(x.due_at)) / 86_400_000));
      const p = x.owner_id ? s.byId.get(x.owner_id) : undefined;
      const manage = x.owner_id !== me.id && (x.assigner_id === me.id || s.isAdmin || (!!x.owner_id && teamIds.has(x.owner_id)));
      return {
        key: `late:${x.id}`,
        status: 'late',
        person_name: x.owner_id === me.id ? (ar ? 'أنت' : 'you') : p ? nameOf(p) : null,
        task_id: x.id,
        task_title: titleIn(x as never, ar ? 'ar' : 'en'),
        owner_id: x.owner_id,
        due_at: x.due_at,
        metric: ar ? `متأخرة ${arDays(d)}` : `${d} day${d === 1 ? '' : 's'} late`,
        auto: did.has(x.id) ? { kind: 'reminded', at: did.get(x.id)!, now: false } : null,
        action: { kind: 'due', task_id: x.id, owner_id: null, to_name: null, due_at: newDue },
        manage,
      };
    });
    const n = ordered.length;
    const head = ar
      ? `⏰ ${n === 1 ? 'فيه مهمة وحدة متأخرة' : `فيه ${arCountOf(n, 'مهمة', 'مهمتين', 'مهام', 'مهمة')} متأخرة`}${named ? ` عند ${nameOf(named)}` : ''}`
      : `⏰ ${n} late task${n === 1 ? '' : 's'}${named ? ` for ${nameOf(named)}` : ''}`;
    const b = await briefList(rows, 'wa-late');
    const body = rtl([head, ...b.lines].join('\n').trim());
    if (b.list) await waList(from, body, b.list.button, b.list.rows);
    else await waText(from, body);
    // the first task right away, with its buttons: act without opening the list (owner, 21 Nov)
    if (b.key) await briefCard(b.key, 0);
  }

  /** one task of the brief: «2 من 4», what it is NOW, what I did, my suggestion, and its own 3 buttons */
  async function briefCard(key: string, i: number) {
    const b = (await pending(admin, me.id, key))?.brief_cards as { source_id: string; rows: BriefRowWa[] } | undefined;
    if (!b) return void (await say(ar ? 'هالقائمة قديمة شوي ⌛ اسألني «وش المتأخر؟» من جديد' : 'That list is a bit old ⌛ Ask me "what’s late?" again'));
    const total = b.rows.length;
    if (i >= total) return void (await say(ar ? `خلصت كلها ✅ (${total} من ${total}). أنا أتابع الباقي.` : `That’s all of them ✅ (${total} of ${total}). I’ll keep following up.`));
    const r = b.rows[i];
    // the task as it is NOW: an old card never shows or acts on what moved on (R133)
    const { data: t0 } = await admin.from('tasks').select('title, translations, status, due_at, owner_id').eq('id', r.task_id!).maybeSingle();
    // the title in the reader's language, as on the list (QA, 21 Nov: the list said it in Arabic, the card in English)
    const t = t0 ? { ...t0, title: titleIn(t0 as never, ar ? 'ar' : lang) } : null;
    const step = ar ? `${i + 1} من ${total}` : `${i + 1} of ${total}`;
    const nextBtn: WaButton = { id: `bc:${key}:${i + 1}`, title: i + 1 < total ? (ar ? `➡️ التالية` : '➡️ Next one') : ar ? '✅ خلصت' : '✅ Finished' };
    if (!t || ['done', 'cancelled'].includes(t.status as string)) {
      const why = !t ? (ar ? 'ما عادت موجودة' : 'is gone') : t.status === 'done' ? (ar ? 'خلصت ✅' : 'is done ✅') : ar ? 'ملغاة' : 'is cancelled';
      return void (await waButtons(from, rtl(`${step}\n📝 *${t?.title ?? r.task_title}* ${why}`), [nextBtn]));
    }
    const ownerNow = t.owner_id as string | null;
    // who has it now (compared with the list by name: a move shows the new person)
    let who = r.person_name;
    if (ownerNow) {
      const { data: p } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', ownerNow).maybeSingle();
      who = ownerNow === me.id ? (ar ? 'أنت' : 'you') : p ? ((ar && p.full_name_ar) || p.full_name).split(' ')[0] : who;
    } else who = null;
    const lateNow = !!t.due_at && Date.parse(t.due_at as string) < Date.now();
    // reminded since the list was made (a tap on this card, or the autopilot): no second «ذكّره» today
    if (!r.auto) {
      const d0 = new Date(Date.now() + 3 * 3_600_000);
      d0.setUTCHours(0, 0, 0, 0);
      const { data: mk } = await admin
        .from('autopilot_marks')
        .select('key, created_at')
        .eq('task_id', r.task_id!)
        .gte('created_at', new Date(d0.getTime() - 3 * 3_600_000).toISOString())
        .limit(5);
      const hit = ((mk ?? []) as { key: string; created_at: string }[]).find((x) => /^(chase|blocked|step|brief):/.test(x.key));
      if (hit) r.auto = { kind: 'reminded', at: hit.created_at, now: false };
    }
    // moved since the list (new owner, new date, sent for review): show it as it is, no stale number or suggestion.
    // Compared by id and date, never by name (reviewer, 20 Nov); rows from before this field: by the late state
    const sameDue = (a?: string | null, b?: string | null) => (!a && !b) || (!!a && !!b && Date.parse(a) === Date.parse(b));
    const changed =
      t.status === 'submitted' ||
      (r.owner_id !== undefined ? r.owner_id !== ownerNow || !sameDue(r.due_at, t.due_at as string | null) : r.status === 'late' && !lateNow);
    const lines = [
      step,
      `📝 *${t.title}*`,
      `👤 ${who ?? (ar ? 'ما لها أحد' : 'Nobody yet')}${!changed && r.metric ? ` · ${r.metric}` : ''}`,
      ...(t.due_at ? [`⏰ ${ar ? 'موعدها' : 'Due'} ${whenText(t.due_at as string, ar)}`] : []),
      ...(t.status === 'submitted' ? [ar ? '📥 خلّصها وتنتظر المراجعة' : '📥 Finished, waiting for review'] : []),
      ...(r.auto && !changed
        ? [`🔔 ${r.auto.kind === 'checked_in' ? (ar ? 'سألته وش موقفها' : 'I asked what’s blocking it') : ar ? 'ذكّرته' : 'I reminded them'} ${whenText(r.auto.at, ar).split(' · ')[1] ?? ''}`]
        : []),
      ...(r.action && !changed
        ? [
            `💡 ${ar ? 'اقتراحي' : 'My suggestion'}: ${
              r.action.kind === 'owner'
                ? `${ar ? 'حوّلها لـ' : 'give it to '}${r.action.to_name ?? '…'}${ar ? '، وقته فاضي' : ', who has time'}`
                : `${ar ? 'موعد جديد' : 'a new date,'} ${r.action.due_at ? whenText(r.action.due_at, ar) : '…'}`
            }`,
          ]
        : []),
    ];
    const buttons: WaButton[] = [];
    const after = { key, i: i + 1 };
    // your own late task: the usual check-in buttons
    if (ownerNow === me.id && t.status !== 'submitted') {
      buttons.push({ id: `h:done:${r.task_id}`, title: ar ? '✅ خلصت' : '✅ Done' }, { id: `h:need_time:${r.task_id}`, title: ar ? '⏳ أبي وقت' : '⏳ Need time' }, nextBtn);
      return void (await waButtons(from, rtl(lines.join('\n')), buttons));
    }
    if (r.action && r.manage && !changed) {
      const day = r.action.due_at
        ? new Intl.DateTimeFormat(ar ? 'ar-SA-u-ca-gregory' : 'en-GB', { weekday: 'long', timeZone: 'Asia/Riyadh' }).format(new Date(r.action.due_at))
        : '';
      const label = r.action.kind === 'owner' ? `👤 ${ar ? 'لـ' : 'To '}${r.action.to_name ?? '…'}` : ar ? `⏰ أجّلها ل${day.replace(/^ال/, 'ل')}` : `⏰ Move to ${day}`; // «للاثنين»
      buttons.push({ id: `c:${await pend(admin, me.id, { chat: { apply_brief: { source_id: b.source_id, items: [briefItem(r)] } }, next: after })}`, title: label.slice(0, 20) });
    }
    // remind only when I haven't today (a second reminder a minute later is noise), never on work sent for review
    if (r.manage && ownerNow && ownerNow !== me.id && !r.auto && t.status !== 'submitted')
      buttons.push({ id: `c:${await pend(admin, me.id, { remind: { task_id: r.task_id }, next: after })}`, title: ar ? '🔔 ذكّره الحين' : '🔔 Remind now' });
    if (r.manage) buttons.push({ id: `c:${await pend(admin, me.id, { brief_options: { key, i, title: t.title, task_id: r.task_id } })}`, title: ar ? '⋯ خيارات' : '⋯ Options' });
    if (buttons.length < 3) buttons.push(nextBtn);
    await waButtons(from, rtl(lines.join('\n')), buttons.slice(0, 3));
  }

  /** «🔔 ذكّره الحين» on a brief card: a message from the giver on their usual channel (push or WhatsApp), once a day
   *  per task, logged; says honestly whether it reached them (reviewer, 20 Nov) */
  async function remindFromBrief(a: { task_id: string }) {
    const { data: t } = await admin.from('tasks').select('id, title, owner_id, status').eq('id', a.task_id).maybeSingle();
    if (!t?.owner_id || !['assigned', 'in_progress', 'blocked', 'returned'].includes(t.status as string))
      return void (await say(ar ? 'هالمهمة ما تحتاج تذكير الحين 👍' : 'That task doesn’t need a reminder now 👍'));
    // (the button is only made on rows the reader manages: the brief checked that)
    const dayKey = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const markKey = `brief:${t.id}:${dayKey}`;
    const { data: had } = await admin.from('autopilot_marks').select('key').eq('key', markKey).maybeSingle();
    if (had) return void (await say(ar ? 'ذكّرته اليوم من قبل 👍 أكلّمه مرة ثانية بكرة لو ما تحرّكت.' : 'I already reminded them today 👍 I’ll try again tomorrow if nothing moves.'));
    const { data: mine } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', me.id).maybeSingle();
    const en = (mine?.full_name ?? '').split(' ')[0];
    const arName = (mine?.full_name_ar || mine?.full_name || '').split(' ')[0];
    // a message on the task from the giver: it reaches them like any comment (app or WhatsApp, with «رد عليه»)
    const { data: alert, error } = await admin
      .from('alerts')
      .insert({
        profile_id: t.owner_id,
        kind: 'task_comment',
        task_id: t.id,
        subject_id: me.id,
        title: `${en} asks about "${t.title}"`,
        body: 'Where is it now? If you need more time or help, reply and I’ll sort it.',
        title_ar: `${arName} يسأل عن «${t.title}»`,
        body_ar: 'وين وصلت؟ لو تحتاج وقت أو مساعدة رد علي وأنا أتصرف.',
        dedupe_key: markKey,
      })
      .select('id')
      .single();
    if (error || !alert) return void (await say(ar ? 'ما قدرت أذكّره الحين 😕 جرّب بعد شوي' : 'I couldn’t remind them right now 😕 try again shortly'));
    await admin.from('autopilot_marks').insert({ key: markKey, task_id: t.id, profile_id: t.owner_id });
    await admin.from('activity_log').insert({
      actor_type: 'muntej',
      subject_id: t.owner_id,
      task_id: t.id,
      action: 'reminded',
      summary: `Reminded the owner about "${t.title}" (${mine?.full_name ?? ''} tapped Remind on WhatsApp)`,
      summary_ar: `ذكّر صاحب «${t.title}» (${arName} ضغط ذكّره في الواتساب)`,
      reason: 'Remind button on the team brief',
      undoable: false,
    });
    // say only what really happened (reviewer, 20 Nov): reached, held for quiet hours, turned off by them, sent by the
    // every-minute job, on its way, or no way to reach them at all
    const sent = await deliverPending(admin, { only: [alert.id as string] }).catch(() => null);
    const q = quoted(t.title as string);
    let line: string;
    if (sent && sent.pushed + sent.whatsapped > 0) line = ar ? `🔔 ذكّرته الحين بـ${q}.` : `🔔 Reminded them about ${q} just now.`;
    else if (sent?.held) line = ar ? `🔔 جهّزت التذكير بـ${q}، يوصله أول ما يخلص وقت الهدوء عنده.` : `🔔 The reminder about ${q} goes out as soon as their quiet hours end.`;
    else if (sent?.off) line = ar ? `حطيت سؤالك عن ${q} في تنبيهاته 🔔 بس هو طافي هالإشعارات عنده، فما وصله شي.` : `Your question about ${q} is in their alerts 🔔 but they turned these notifications off, so nothing reached them.`;
    else {
      const { data: row } = await admin.from('alerts').select('delivered_at').eq('id', alert.id).maybeSingle();
      const [{ data: tok }, { data: ph }] = await Promise.all([
        admin.from('push_tokens').select('token').eq('profile_id', t.owner_id).limit(1),
        admin.from('profiles').select('phone').eq('id', t.owner_id).maybeSingle(),
      ]);
      const reachable = !!tok?.length || !!ph?.phone;
      line = row?.delivered_at
        ? ar ? `🔔 ذكّرته الحين بـ${q}.` : `🔔 Reminded them about ${q} just now.`
        : reachable
          ? ar ? `🔔 التذكير بـ${q} في طريقه، يوصله خلال دقيقة.` : `🔔 The reminder about ${q} is on its way, within a minute.`
          : ar ? `حطيت سؤالك عن ${q} في تنبيهاته 🔔 بس ما عنده التطبيق ولا الواتساب مربوط، فكلّمه مباشرة.` : `Your question about ${q} is in their alerts 🔔 but they have no app or WhatsApp linked, so talk to them directly.`;
    }
    await say(line);
  }

  /** cancel (xc) or keep (xk) a task as them; an old button checks the task again and says only what really happened (R133).
   *  A cancel runs as THIS seat (cancel_task_as), never the company the login last opened in the app (reviewer, 21 Nov);
   *  `undo` adds «↩️ رجّعها» under the result (R160: the result, an Undo, then the next card) */
  async function cancelOrKeep(verb: 'xc' | 'xk', taskId: string, undo = false) {
    const { data: task } = await admin.from('tasks').select('title, status, translations').eq('id', taskId).maybeSingle();
    if (!task) return void (await say(ar ? 'ما لقيت هالمهمة 🤔' : 'I couldn’t find that task 🤔'));
    const title = titleIn(task as never, ar ? 'ar' : lang);
    if (task.status === 'cancelled') return void (await say(ar ? `«${title}» ملغاة من قبل 👍` : `"${title}" is already cancelled 👍`));
    if (task.status === 'done') return void (await say(ar ? `«${title}» خلصت أصلاً ✅ ما فيه شي ينلغي` : `"${title}" is already done ✅ nothing to cancel`));
    const { data: kept, error } =
      verb === 'xc'
        ? await admin.rpc('cancel_task_as', { p_task: taskId, p_actor: me.id })
        : await userDb(await userToken(admin, me.user_id)).rpc('keep_task', { p_task: taskId });
    if (error) {
      console.error('whatsapp cancel ask', verb, error.message);
      return void (await say(
        /Only the person/.test(error.message)
          ? ar ? 'القرار فيها لللي عطاها أو مديره 🙏' : 'Only whoever gave it (or their manager) can decide 🙏'
          : ar ? 'ما قدرت أكمّلها الحين 😕 جرّب من التطبيق' : 'I couldn’t do it right now 😕 try in the app',
      ));
    }
    if (verb === 'xc' && undo) {
      return void (await waButtons(from, rtl(ar ? `تم ✕ ألغيت «${title}» ووقفت متابعتها، وبلّغته.` : `Done ✕ "${title}" is cancelled and follow-ups stopped; they're told.`), [
        { id: `c:${await pend(admin, me.id, { brief_restore: taskId })}`, title: ar ? '↩️ رجّعها' : '↩️ Bring it back' },
      ]));
    }
    await say(
      verb === 'xc'
        ? ar ? `تم ✕ ألغيت «${title}» ووقفت متابعتها، وبلّغته. تقدر ترجّعها من التطبيق.` : `Done ✕ "${title}" is cancelled and follow-ups stopped; they're told. You can bring it back in the app.`
        : Number(kept ?? 0) > 0
          ? ar ? `تمام 👍 «${title}» باقية، وقلت له يكمّل عليها.` : `OK 👍 "${title}" stays; I told them to carry on.`
          : ar ? `هالطلب انحسم من قبل 👍 «${title}» باقية.` : `That request was already settled 👍 "${title}" stays.`,
    );
  }

  /** [قفّلها ✓] / [لا، باقية] under «يبدو إن «X» خلصت» (owner, 4 Dec 2026): as THIS seat (answer_done_evidence_as, R162);
   *  the note is read again, so an old button says only what really happened (R133). A close comes with «↩️ تراجع». */
  async function answerEvidence(verb: 'evc' | 'evk', noteId: string) {
    const { data: n } = await admin.from('done_evidence').select('task:tasks(title, translations)').eq('id', noteId).maybeSingle();
    const task = (n?.task ?? null) as { title: string } | null;
    if (!task) return void (await say(ar ? 'ما لقيت هالمهمة 🤔' : 'I couldn’t find that task 🤔'));
    const title = titleIn(task as never, ar ? 'ar' : lang);
    const { data, error } = await admin.rpc('answer_done_evidence_as', { p_actor: me.id, p_note: noteId, p_answer: verb === 'evc' ? 'close' : 'keep' });
    if (error) {
      console.error('whatsapp evidence', error.message);
      return void (await say(ar ? 'ما قدرت أكمّلها الحين 😕 جرّب من التطبيق' : 'I couldn’t do it right now 😕 try in the app'));
    }
    const r = (data ?? {}) as { result?: string; log_id?: string | null; told_giver?: boolean };
    const res = r.result ?? '';
    if (res === 'not_yours') return void (await say(ar ? `«${title}» مو من مهامك 🙏` : `"${title}" isn't yours to decide 🙏`));
    if (res === 'kept') return void (await say(ar ? `تمام 👍 «${title}» باقية مفتوحة، وما راح أسألك عن هالرسالة مرة ثانية.` : `OK 👍 "${title}" stays open; I won't ask about that message again.`));
    if (res === 'rejected') return void (await say(ar ? `قلت قبل إنها باقية 👍 «${title}» مفتوحة.` : `You already said it's still open 👍 "${title}" stays.`));
    if (res === 'closed' || res === 'review' || res === 'undone' || res === 'stale' || res.startsWith('task_'))
      return void (await say(ar ? `«${title}» انحسمت من قبل 👍 ما غيّرت شي.` : `"${title}" was already settled 👍 nothing changed.`));
    if (res !== 'done' && res !== 'submitted') return void (await say(ar ? 'ما قدرت أكمّلها الحين 😕 جرّب من التطبيق' : 'I couldn’t do it right now 😕 try in the app'));
    const line =
      res === 'done'
        // «وبلّغت …» only when the database really told them (R1)
        ? ar ? `تم ✓ قفّلت «${title}»${r.told_giver ? ' وبلّغت اللي عطاها' : ''}.` : `Done ✓ "${title}" is closed${r.told_giver ? ' and whoever gave it is told' : ''}.`
        : ar ? `تم ✓ «${title}» راحت للمراجعة والرد مرفق معها.` : `Done ✓ "${title}" went for review with the reply attached.`;
    if (!r.log_id) return void (await say(line));
    await waButtons(from, rtl(line), [
      {
        // as THIS seat (undo_task_changes_as, R162): the app may be open on the other company
        id: `c:${await pend(admin, me.id, { undo_close: r.log_id, title })}`,
        title: ar ? '↩️ تراجع' : '↩️ Undo',
      },
    ]);
  }

  /** «↩️ تراجع» after «قفّلها ✓» on WhatsApp: as the seat that tapped (undo_task_changes_as), with what really happened in
   *  plain words, never the server's English error (R7, R135) */
  async function undoClose(logId: string, title: string) {
    const { error } = await admin.rpc('undo_task_changes_as', { p_actor: me.id, p_log: logId });
    if (!error) return void (await say(ar ? `رجّعتها مفتوحة ↩️ «${title}»` : `Back open ↩️ "${title}"`));
    console.error('whatsapp undo close', error.message);
    const m = error.message;
    await say(
      /moved on since/i.test(m)
        ? ar ? `ما أقدر أتراجع: «${title}» صار عليها شي من بعدها (اعتمدها أحد أو تغيّرت) 🙏` : `I can't undo it: "${title}" moved on since (someone acted on it) 🙏`
        : /Already undone/i.test(m)
          ? ar ? `«${title}» رجعت مفتوحة من قبل 👍` : `"${title}" is already back open 👍`
          : /Too late/i.test(m)
            ? ar ? 'فات وقت التراجع عنها 🙏 افتحها من التطبيق ورجّعها' : 'It’s too late to undo 🙏 open it in the app and reopen it'
            : /Nothing to undo|can.t be undone/i.test(m)
              ? ar ? 'هذي ما تقدر تتراجع عنها من هنا 🙏' : 'That can’t be undone from here 🙏'
              : ar ? 'ما قدرت أتراجع الحين 😕 جرّب من التطبيق' : 'I couldn’t undo it right now 😕 try in the app',
    );
  }

  /** «🙋 عندي» / a name under «ما لها مسؤول» (R185): as THIS seat (set_task_owner_as, R162), only someone it may give
   *  work to, then the follow-up plan the chat would build (reviewer, 3 Dec 2026) */
  async function pickOwner(taskId: string, ownerId: string) {
    const { data: task } = await admin.from('tasks').select('title, translations, assigner_id').eq('id', taskId).maybeSingle();
    if (!task) return void (await say(ar ? 'ما لقيت هالمهمة 🤔' : 'I couldn’t find that task 🤔'));
    const title = titleIn(task as never, ar ? 'ar' : lang);
    const { data: res, error } = await admin.rpc('set_task_owner_as', { p_actor: me.id, p_task: taskId, p_owner: ownerId });
    if (error) {
      console.error('whatsapp pick owner', error.message);
      return void (await say(ar ? 'ما قدرت أحددها الحين 😕 جرّب من التطبيق' : 'I couldn’t set that right now 😕 try in the app'));
    }
    if (res === 'owned') return void (await say(ar ? `«${title}» صار لها مسؤول من قبل 👍` : `"${title}" already has an owner 👍`));
    if (res === 'closed' || res === 'gone') return void (await say(ar ? `«${title}» انقفلت من قبل 👍` : `"${title}" is already closed 👍`));
    if (res === 'not_yours') return void (await say(ar ? `«${title}» مو من مهامك، القرار فيها لللي عطاها 🙏` : `"${title}" isn't yours to decide: whoever gave it does 🙏`));
    if (res === 'not_allowed') return void (await say(ar ? 'ما أقدر أعطيه هالمهمة: المهام تروح لفريقك أو لنفس مستواك 🙏' : 'I can’t give it to them: tasks go to your team or your level 🙏'));
    await planForNewOwner(admin, taskId, ownerId, me.id);
    if (ownerId === me.id) return void (await say(ar ? `تم، «${title}» صارت عندك 👍` : `Done: "${title}" is yours now 👍`));
    const { data: p } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', ownerId).maybeSingle();
    const name = ((ar && p?.full_name_ar) || p?.full_name || '').split(' ')[0];
    await say(ar ? `تم، «${title}» صارت عند ${name} وبلّغته 👍` : `Done: "${title}" is ${name}'s now; they're told 👍`);
  }

  async function onTap(id: string) {
    const [verb, ...rest] = id.split(':');
    if (verb === 'x') return void (await say(ar ? 'تمام 👍 ما غيّرت شي' : 'OK 👍 nothing changed'));
    if (verb === 'c') {
      const action = await pending(admin, me.id, rest[0]);
      if (!action) return void (await say(ar ? 'هالزر قديم شوي ⌛ قل لي وش تبي من جديد' : 'That button is a bit old ⌛ Tell me again what you need'));
      await admin.from('wa_pending').delete().eq('key', rest[0]);
      // a button on a brief card: do it, say what happened (with Undo), then the next card (owner, 21 Nov)
      const next = action.next as { key: string; i: number } | undefined;
      if (action.chat) {
        await chat(action.chat as Record<string, unknown>);
        if (next) await briefCard(next.key, next.i);
        return;
      }
      if (action.remind) {
        await remindFromBrief(action.remind as { task_id: string });
        if (next) await briefCard(next.key, next.i);
        return;
      }
      if (action.brief_cancel) {
        // «🛑 ألغها» in a brief card's options: cancel as them, then the next card (owner, 21 Nov)
        await cancelOrKeep('xc', action.brief_cancel as string, true);
        if (next) await briefCard(next.key, next.i);
        return;
      }
      if (action.brief_restore) {
        // «↩️ رجّعها» under a cancel from a brief card: back as it was, as this seat
        const { data: back, error } = await admin.rpc('restore_task_as', { p_task: action.brief_restore, p_actor: me.id });
        if (error) {
          console.error('whatsapp brief restore', error.message);
          return void (await say(/Only the person/.test(error.message) ? (ar ? 'ما يرجّعها إلا اللي عطاها أو مديره 🙏' : 'Only whoever gave it (or their manager) can bring it back 🙏') : ar ? 'ما قدرت أرجّعها الحين 😕 جرّب من التطبيق' : 'I couldn’t bring it back right now 😕 try in the app'));
        }
        return void (await say(back === 'done' ? (ar ? 'خلصت أصلاً ✅' : 'It’s already done ✅') : ar ? 'رجّعتها ↩️ ورجعت متابعتها' : 'Brought it back ↩️ and its follow-ups are on again'));
      }
      if (action.brief_options) {
        const o = action.brief_options as { key: string; i: number; title: string; task_id: string };
        // pinned to this task (never another with a similar title), then the next card (reviewer, 20 Nov)
        const ask = async (msg: string) => `c:${await pend(admin, me.id, { chat: { message: msg, focus_task_id: o.task_id }, next: { key: o.key, i: o.i + 1 } })}`;
        return void (await waList(from, rtl(`📝 *${o.title}*\n${ar ? 'وش تبي تسوي فيها؟' : 'What should I do with it?'}`), ar ? 'اختر' : 'Choose', [
          { id: await ask(ar ? `غيّر موعد «${o.title}»` : `Change the due date of "${o.title}"`), title: ar ? '📅 موعد ثاني' : '📅 Another date' },
          { id: await ask(ar ? `حوّل «${o.title}» لشخص ثاني` : `Give "${o.title}" to someone else`), title: ar ? '👤 لشخص ثاني' : '👤 Someone else' },
          { id: await ask(ar ? `«${o.title}» خلصت` : `"${o.title}" is done`), title: ar ? '✅ خلصت' : '✅ It’s done' },
          { id: `c:${await pend(admin, me.id, { brief_cancel: o.task_id, next: { key: o.key, i: o.i + 1 } })}`, title: ar ? '🛑 ألغها' : '🛑 Cancel it' },
          { id: `bc:${o.key}:${o.i + 1}`, title: ar ? '➡️ التالية' : '➡️ Next one' },
        ]));
      }
      if (action.team_apply) {
        // confirm a team drawn from the chat, as them (same as Confirm on Review your team)
        const token = await userToken(admin, me.user_id);
        const { data: draft } = await userDb(token).from('team_drafts').select('people').eq('id', action.team_apply).maybeSingle();
        if (!draft) return void (await say(ar ? 'ما لقيت هالفريق 🤔' : 'I couldn’t find that team 🤔'));
        try {
          const r = await callAs<{ created: number; updated: number; failed: { name: string; error: string }[] }>(token, 'team-import', {
            action: 'apply',
            draft_id: action.team_apply,
            people: draft.people,
          });
          return void (await say(
            (ar ? `تم ✅ فريقك جاهز: ${r.created} انضافوا، ${r.updated} تحدّثوا` : `Done ✅ Your team is in: ${r.created} added, ${r.updated} updated`) +
              (r.failed.length ? `\n${ar ? 'يحتاجون نظرة' : 'Need a look'}: ${r.failed.map((f) => f.name).join('، ')}` : '') +
              `\n${ar ? 'ادعهم من منتج ← فريقك 💌' : 'Invite them from Muntej → Team 💌'}`,
          ));
        } catch (e) {
          return void (await say(ar ? `ما قدرت أبني الفريق 😕 ${(e as Error).message}` : `I couldn’t build the team 😕 ${(e as Error).message}`));
        }
      }
      if (action.undo_close) return void (await undoClose(action.undo_close as string, String(action.title ?? '')));
      if (action.rpc) {
        const db = userDb(await userToken(admin, me.user_id));
        const { error } = await db.rpc(action.rpc as string, action.args as Record<string, unknown>);
        return void (await say(error ? (ar ? `ما قدرت 😕 ${error.message}` : `I couldn’t 😕 ${error.message}`) : (action.done as string)));
      }
      return;
    }
    if (verb === 'rep') return void (await report((rest[0] as 'daily' | 'midday' | 'evening') ?? 'auto'));
    if (verb === 'act') return void (await needsYou(10));
    // "✅ تمام" under a report: the tap itself keeps the 24 h window open
    if (verb === 'ack') return void (await say(ar ? 'تمام 👍 أنا ماسك الباقي. اسألني أي وقت عن مهامك أو فريقك.' : 'Great 👍 I’ve got the rest. Ask me anytime about your tasks or team.'));
    if (verb === 'd') return void (await decide(rest[0] as 'ok' | 'no' | 'mv', rest[1]));
    // a late-task card (escalation matrix, backlog 3.00b): its answers, a list row opening one, and the doer's snooze
    if (verb === 'es' && rest[0] && rest[1]) return void (await answerEscalation(rest[0], rest[1]));
    if (verb === 'ec' && rest[0]) return void (await openEscalation(rest[0]));
    // «🙋 اطلبها من مديري» (owner, 8 Dec 2026): ✋ آخذها / 👤 أعطيها لـ… / ✖️ لا، مع السبب, and the person picked
    if (verb === 'ma' && rest[0] && rest[1]) return void (await managerAskTap(rest[0], rest[1]));
    if (verb === 'mw' && rest[0] && rest[1]) return void (await managerAskAnswer(rest[0], 'give', rest[1]));
    if (verb === 'mam' && rest[0]) return void (await managerAskMore(rest[0]));
    if (verb === 'ecm' && rest[0]) return void (await moreEscalations(rest[0]));
    if (verb === 'sz' && rest[0] && rest[1]) return void (await snoozeTap(rest[0], rest[1]));
    if (verb === 'r') return void (await review(rest[0] as 'ok' | 'back', rest[1]));
    // «💬 رد عليه» under a question / comment / call for help: the next message is the answer (N17)
    if (verb === 'cm' && rest[0]) {
      await admin.from('wa_pending').upsert({ key: `cm:${me.id}`, profile_id: me.id, body: { task_id: rest[0] }, created_at: new Date().toISOString() });
      return void (await say(ar ? 'اكتب ردك ✍️ أو سجّله صوت، وأوصله له على طول' : 'Type your answer ✍️ or say it, and I’ll pass it on right away'));
    }
    // a task tapped in «📋 شوف المهام» under Saree3's team brief (owner, 21 Nov, option 1)
    if (verb === 'bc' && rest[0]) return void (await briefCard(rest[0], Number(rest[1] ?? 0)));
    // «تقصد مين؟» under «المتأخر عند …» when two people fit the name
    if (verb === 'ln' && rest[0]) return void (await lateBrief('', rest[0]));
    // a late reminder's template or list row: that one task's card with its buttons (owner, 1 Dec 2026)
    if ((verb === 'lt' || verb === 'lm') && rest[0]) {
      // any seat on this number (a login in two companies gets each company's late tasks on the one number)
      const seats = (people ?? [me]).map((p) => p.id);
      const OPEN_LATE = ['assigned', 'in_progress', 'blocked', 'returned'];
      let ids = [rest[0]];
      if (verb === 'lm') {
        const { data: pe } = await admin.from('wa_pending').select('body').eq('key', rest[0]).in('profile_id', seats).maybeSingle();
        ids = ((pe?.body as { late_ids?: string[] } | null)?.late_ids ?? []).slice(0, 10);
      }
      const { data: found } = ids.length
        ? await admin.from('tasks').select('id, title, translations, due_at, owner_id, assigner_id, status').in('id', ids).in('owner_id', seats)
        : { data: [] };
      if (!found?.length) return void (await say(ar ? 'ما لقيت هالمهمة عندك 🤔 افتحها من التطبيق.' : "I couldn't find that task for you 🤔 open it in the app."));
      const open = found.filter((t) => OPEN_LATE.includes(t.status as string) && !!t.due_at);
      if (!open.length) return void (await say(ar ? 'هذي خلصت أو انقفلت 👌' : 'That one is done or closed 👌'));
      const lang = ar ? 'ar' : 'en';
      if (open.length === 1) {
        const t = open[0];
        const seat = t.owner_id as string;
        const self = !t.assigner_id || t.assigner_id === seat;
        const w = lateNowText(t.due_at as string, self);
        // from the 2nd reminder: «🔕 ذكّرني بعدين» too (escalation matrix)
        const snooze = !self && ((await admin.rpc('snooze_state_for', { p_task: t.id, p_profile: seat })).data as { allowed?: boolean } | null)?.allowed === true;
        const sent = await lateCardWa(admin, seat, t.id as string, titleIn(t as never, lang), ar ? w.message_ar : w.message, ar, self, snooze);
        if (sent !== 'sent') await say(ar ? 'ما قدرت أفتحها هنا، افتحها من التطبيق.' : 'I could not open it here, open it in the app.');
        return;
      }
      const rows: WaRow[] = open.map((t) => ({
        id: `lt:${t.id}`,
        title: shortTitle({ title: titleIn(t as never, lang) }, 24),
        description: `${ar ? 'فات موعدها' : 'Due'} ${dueText(t.due_at as string, ar)}`.slice(0, 72),
      }));
      return void (await waList(from, rtl(ar ? 'اختر وحدة وقل لي: خلصت، تبي وقت، ولا تحتاج مساعدة' : 'Pick one and tell me: done, need time, or need help'), ar ? 'المهام المتأخرة' : 'Late tasks', rows));
    }
    // a task tapped in the tools list, or «شوف الباقي» (owner, 10 Nov, option 2)
    if (verb === 'tc' && rest[0]) return void (await toolRow(rest[0], Number(rest[1] ?? 0)));
    if (verb === 'tl') return void (await toolPage(Number(rest[0] ?? 0)));
    // «✍️ جاوب» under a question: the next message fills it on the task (owner, 10 Nov)
    if (verb === 'da' && rest[0] && rest[1]) return void (await askAnswer(rest[0], rest[1] as What));
    // a quick date under «متى الموعد؟»
    if (verb === 'dd' && rest[0] && rest[1]) return void (await setAnswer(rest[0], 'due', { due: new Date(Number(rest[1]) * 1000).toISOString() }));
    if (verb === 'h') return void (await checkin(rest[0], rest[1]));
    // «📅 موعد جديد» under a late reminder of your own task: you pick the date, Saree3 never moves it (owner, 30 Nov 2026)
    if (verb === 'nd' && rest[0]) {
      await admin.from('wa_pending').upsert({ key: `da:${me.id}`, profile_id: me.id, body: { task_id: rest[0], what: 'due' }, created_at: new Date().toISOString() });
      return void (await dueChoices(rest[0], false));
    }
    // [ألغها] / [خلّها] under «X يقول … ما عاد لها داعي — تلغيها؟», as them (owner, 10 Nov; reviewer: settled right there)
    if ((verb === 'xc' || verb === 'xk') && rest[0]) return void (await cancelOrKeep(verb, rest[0]));
    // [قفّلها ✓] / [لا، باقية] under «يبدو إن «X» خلصت» (owner, 4 Dec 2026), as this seat (R162)
    if ((verb === 'evc' || verb === 'evk') && rest[0]) return void (await answerEvidence(verb, rest[0]));
    // «🙋 عندي» / a name under «ما لها مسؤول» (owner, 3 Dec 2026, R185): who does it, set as them
    if (verb === 'om' && rest[0] && rest[1]) return void (await pickOwner(rest[0], rest[1] === 'me' ? me.id : rest[1]));
    if (verb === 'ok' || verb === 'no') return void (await suggestion(verb, rest[0], Number(rest[1])));
    // a found task's other choices (owner, 11 Nov: "I need to have multiple actions on it")
    if (rest[0] && ['tg', 'tw', 'tn', 'tx', 'td', 'tt', 'tu', 'tv', 'tf', 'tz'].includes(verb)) {
      const [item, i, extra] = [rest[0], Number(rest[1] ?? 0), rest[2]];
      // «سجّلها خلصت ✓» under «✓ يبان إنها خلصت» (and its undo) is for whoever sees the note (owner, 4 Dec 2026)
      if ((verb === 'td' || verb === 'tz') && (await foundTask(item, i))?.s.looks_done)
        return void (await (verb === 'td' ? toolDone(item, i) : toolUndo(item, i)));
      // testers first (found_task_choices); an old button for someone not in it yet says so
      if (!(await choicesOnFor(admin, me.id))) return void (await say(ar ? 'هالخيار لسه ما وصلك 🙏 اعتمدها أو تجاهلها من منتج ← أدواتك' : 'That choice isn’t on for you yet 🙏 Approve or ignore it in Muntej → Your tools'));
      if (verb === 'tg') return void (await giveList(item, i));
      if (verb === 'tw' && extra) return void (await giveTo(item, i, extra));
      if (verb === 'tx') return void (await toolOptions(item, i));
      if (verb === 'td') return void (await toolDone(item, i));
      if (verb === 'tt') return void (await toolDueChoices(item, i));
      if (verb === 'tu' && extra) return void (await toolSetDue(item, i, new Date(Number(extra) * 1000).toISOString()));
      if (verb === 'tf') return void (await toolFull(item, i));
      if (verb === 'tz') return void (await toolUndo(item, i));
      if (verb === 'tn' || verb === 'tv') {
        if (!(await foundTask(item, i))) return void (await notFound());
        await admin.from('wa_pending').upsert({ key: `${verb}:${me.id}`, profile_id: me.id, body: { item, index: i }, created_at: new Date().toISOString() });
        return void (await say(verb === 'tn' ? (ar ? 'اكتب اسمه ✍️' : 'Type their name ✍️') : ar ? 'اكتب الموعد ✍️ (بكرة الساعة 3، الخميس…)' : 'Type the date ✍️ (tomorrow at 3, Thursday…)'));
      }
    }
    // the setup on WhatsApp: right / something's wrong / remind my team
    if (verb === 'ob') {
      if (rest[0] === 'ok') return void (await obOk());
      if (rest[0] === 'remind') return void (await obRemind());
      if (rest[0] === 'fix') {
        await admin.from('wa_pending').upsert({ key: `obfix:${me.id}`, profile_id: me.id, body: {}, created_at: new Date().toISOString() });
        const f = await setupFacts();
        return void (await say(
          ar ? `وش الغلط؟ اكتبه وأوصله لـ${f.boss ?? 'مديرك'} يعدّله ✍️` : `What’s wrong? Type it and I’ll pass it to ${f.boss ?? 'your manager'} to fix ✍️`,
        ));
      }
    }
    // under the numbered list: all, none, or "type the numbers"
    if (verb === 'ta' || verb === 'ti') {
      if (!(await toolList())) return void (await say(ar ? 'هالقائمة قديمة شوي ⌛ قل «وش يحتاجني» وأرسلها لك من جديد' : 'That list is a bit old ⌛ Say "what needs me" and I’ll send it again'));
      return void (await applyPick({ all: verb === 'ta' ? 'approve' : 'ignore' }));
    }
    if (verb === 'tp')
      return void (await say(
        ar
          ? 'اكتب أرقام اللي تبي أعتمدها، مثل: 1 3 5 أو 1-4 ✍️\nوالباقي أتجاهله.\nأو اكتب «تجاهل 2 6» وأعتمد الباقي.'
          : 'Type the numbers to approve, e.g. 1 3 5 or 1-4 ✍️\nI’ll ignore the rest.\nOr type "ignore 2 6" and I’ll approve the rest.',
      ));
  }

  /** a wa_pending row for this key, younger than `minutes` */
  async function pendingKey(key: string, minutes: number) {
    const { data } = await admin.from('wa_pending').select('key').eq('key', key).gte('created_at', new Date(Date.now() - minutes * 60_000).toISOString()).maybeSingle();
    return !!data;
  }

  // ── the setup on WhatsApp (onboarding release 3): the same as the app's member chat ──
  async function setupFacts() {
    const first = (p: { full_name: string; full_name_ar: string | null } | null | undefined) => (p ? ((ar && p.full_name_ar) || p.full_name).split(' ')[0] : null);
    const { data: p } = await admin.from('profiles').select('manager_id, title, role, full_name, full_name_ar').eq('id', me.id).maybeSingle();
    const [{ data: boss }, { data: reports }, { data: acc }] = await Promise.all([
      p?.manager_id ? admin.from('profiles').select('full_name, full_name_ar').eq('id', p.manager_id).maybeSingle() : Promise.resolve({ data: null }),
      admin.from('profiles').select('id, full_name, full_name_ar, user_id, phone, email').eq('manager_id', me.id).neq('status', 'deleted').eq('hidden', false),
      admin.from('accounts').select('name').eq('id', me.account_id).maybeSingle(),
    ]);
    const team = (reports ?? []) as { id: string; full_name: string; full_name_ar: string | null; user_id: string | null; phone: string | null; email: string | null }[];
    return {
      name: first(p as never) ?? '',
      title: (p?.title as string | null) ?? null,
      manager: p?.role !== 'employee' || team.length > 0,
      boss: first(boss as never),
      company: (acc?.name as string | undefined) ?? (ar ? 'شركتك' : 'your company'),
      team,
      first,
    };
  }
  async function obWelcome() {
    const f = await setupFacts();
    await admin.from('wa_pending').upsert({ key: `obw:${me.id}`, profile_id: me.id, body: {}, created_at: new Date().toISOString() });
    const names = f.team.map((x) => f.first(x)).join('، ');
    const hello = f.manager
      ? ar
        ? `أهلاً ${f.name}! ${f.boss ? `${f.boss} ضافك في ${f.company}` : `انضميت لـ${f.company}`}، ودورك: ${f.title ?? 'مدير'}.${names ? `\nفريقك: ${names}.` : ''}`
        : `Hi ${f.name}! ${f.boss ? `${f.boss} added you to ${f.company}` : `You joined ${f.company}`}. Your role: ${f.title ?? 'manager'}.${names ? `\nYour team: ${names}.` : ''}`
      : ar
        ? `أهلاً ${f.name}! أنت في ${f.company}${f.boss ? `، في فريق ${f.boss}` : ''}.`
        : `Hi ${f.name}! You’re in ${f.company}${f.boss ? `, on ${f.boss}’s team` : ''}.`;
    await phCapture([{ distinctId: me.id, event: 'setup_chat_open', properties: { role: f.manager ? 'manager' : 'employee', channel: 'whatsapp' } }]);
    await waButtons(
      from,
      rtl(`${hello}\n\n${ar ? 'أنا سريع: أوصلك شغلك هنا، وأذكّرك، وأوصل ردودك، كلها بضغطة. صح؟' : 'I’m Saree3: I bring you your work here, remind you and pass on your answers, all with one tap. Right?'}`),
      [
        { id: 'ob:ok', title: ar ? '✅ صح' : '✅ Right' },
        { id: 'ob:fix', title: ar ? '✏️ فيه غلط' : '✏️ Something’s wrong' },
      ],
    );
  }
  async function obOk() {
    await admin.from('onboarding').update({ account_named: true, finished_at: new Date().toISOString() }).eq('profile_id', me.id);
    // set up on WhatsApp: reached here (an existing choice of theirs is kept, only WhatsApp is switched on)
    const { data: np } = await admin.from('notification_prefs').select('channels').eq('profile_id', me.id).maybeSingle();
    if (np) await admin.from('notification_prefs').update({ channels: { ...((np.channels as Record<string, boolean>) ?? {}), whatsapp: true } }).eq('profile_id', me.id);
    await admin.from('activity_log').insert({
      actor_type: 'muntej',
      subject_id: me.id,
      action: 'setup_done_whatsapp',
      summary: 'Set up on WhatsApp: details confirmed, reached on WhatsApp',
      summary_ar: 'جهّز حسابه في الواتساب: أكّد بياناته، والتنبيهات توصله بالواتساب',
      reason: 'setup chat on WhatsApp',
      undoable: false,
    });
    await phCapture([{ distinctId: me.id, event: 'setup_chat_done', properties: { channel: 'whatsapp' } }]);
    await say(ar ? 'تمام 👍 أوصلك كل شي هنا في الواتساب، وفي التطبيق لو نزّلته.' : 'Great 👍 I’ll bring you everything here on WhatsApp, and in the app if you install it.');
    const f = await setupFacts();
    // work already waiting for them, with its buttons (Got it / Need time / Need help)
    const { data: t } = await admin
      .from('tasks')
      .select('id, title, translations, due_at, assigner_id')
      .eq('owner_id', me.id)
      .eq('status', 'assigned')
      .neq('assigner_id', me.id)
      .order('created_at')
      .limit(1)
      .maybeSingle();
    if (t) {
      const giver = t.assigner_id ? await nameOf(t.assigner_id as string) : null;
      await waButtons(
        from,
        rtl(`${ar ? 'وهذي أول مهمة' : 'Your first task'}${giver ? (ar ? ` من ${giver.split(' ')[0]}` : ` from ${giver.split(' ')[0]}`) : ''}:\n📝 *${titleIn(t as never, me.locale)}*${t.due_at ? `\n⏰ ${whenText(t.due_at as string, ar)}` : ''}`),
        [
          { id: `h:got_it:${t.id}`, title: ar ? '✅ وصلت' : '✅ Got it' },
          { id: `h:need_time:${t.id}`, title: ar ? '⏳ أحتاج وقت' : '⏳ Need time' },
          { id: `h:blocked:${t.id}`, title: ar ? '🆘 مساعدة' : '🆘 Need help' },
        ],
      );
    }
    const waiting = f.team.filter((x) => !x.user_id);
    if (f.manager && waiting.length)
      return void (await waButtons(
        from,
        rtl(ar ? `فريقك: ${waiting.map((x) => f.first(x)).join('، ')} ما دخلوا للحين.` : `Your team: ${waiting.map((x) => f.first(x)).join(', ')} haven’t joined yet.`),
        [{ id: 'ob:remind', title: ar ? '🔔 ذكّرهم الحين' : '🔔 Remind them now' }],
      ));
    if (!t) await say(ar ? 'أول ما يجيك شغل أوصله لك هنا. وكلّمني أي وقت: قل «وش يحتاجني» أو عطني مهمة بصوتك 🎤' : 'When work comes in, I’ll bring it here. Talk to me any time: say "what needs me" or give me a task by voice 🎤');
  }
  async function obRemind() {
    const f = await setupFacts();
    const ids = f.team.filter((x) => !x.user_id && (x.phone || x.email)).map((x) => x.id);
    let sent = 0;
    if (ids.length) {
      try {
        const out = await callAs<{ results: { whatsapp?: string; email?: string }[] }>(await userToken(admin, me.user_id), 'invite', { send: { person_ids: ids, channel: 'auto' } });
        sent = (out.results ?? []).filter((r) => r.whatsapp === 'sent' || r.email === 'invited').length;
      } catch (e) {
        console.warn('whatsapp remind', String(e));
      }
    }
    await say(
      sent
        ? ar ? `أرسلت لهم تذكير (${sent}) 🔔 وأبلّغك أول ما يدخلون.` : `Sent them a reminder (${sent}) 🔔 I’ll tell you when they join.`
        : ar ? 'ما قدرت أذكّرهم: ما عندهم جوال ولا إيميل يوصلهم. أضفها لهم من منتج ← فريقك.' : 'I couldn’t remind them: no phone or email reaches them yet. Add one in Muntej → Team.',
    );
  }

  /** the numbered list I sent last (within a day): which suggestion each number is */
  async function toolList(): Promise<{ item: string; index: number }[] | null> {
    const { data } = await admin
      .from('wa_pending')
      .select('body')
      .eq('key', `tools:${me.id}`)
      .gte('created_at', new Date(Date.now() - 24 * 3_600_000).toISOString())
      .maybeSingle();
    const refs = (data?.body as { refs?: { item: string; index: number }[] } | undefined)?.refs;
    return refs?.length ? refs : null;
  }

  /** approve / ignore the numbered tasks in one go, then one line back (same as Approve / Ignore on each card) */
  async function applyPick(p: Pick) {
    const refs = (await toolList()) ?? [];
    const chosen = new Set('nums' in p ? p.nums : []);
    const wrong = [...chosen].filter((n) => n < 1 || n > refs.length);
    const { data: rows } = await admin.from('incoming_items').select('*').eq('owner_id', me.id).in('id', [...new Set(refs.map((r) => r.item))]);
    const items = new Map(((rows ?? []) as Item[]).map((it) => [it.id, it]));
    const touched = new Set<string>();
    let added = 0;
    let ignored = 0;
    let before = 0;
    let noOwner = 0;
    const failed: string[] = [];
    for (const [n, r] of refs.entries()) {
      const item = items.get(r.item);
      const s = item?.suggestions[r.index];
      if (!item || !s) continue;
      if (s.state !== 'new') {
        before++;
        continue;
      }
      const listed = chosen.has(n + 1);
      // "approve all" and "the rest" leave out what is already a task
      const approve = 'all' in p ? p.all === 'approve' && !s.duplicate_of : p.approve ? listed : !listed && !s.duplicate_of;
      touched.add(item.id);
      if (!approve) {
        s.state = 'ignored';
        ignored++;
        continue;
      }
      try {
        s.task_id = await createFromSuggestion(admin, me.id, item, s, creator());
        s.state = 'accepted';
        added++;
        if (!s.owner_id) noOwner++;
      } catch (e) {
        console.warn('pick add failed', (e as Error).message);
        failed.push(s.title);
      }
    }
    for (const id of touched) await saveItem(admin, items.get(id)!);
    await admin.from('wa_pending').delete().eq('key', `tools:${me.id}`);
    const lines = [
      ar ? `تم ✅ اعتمدت ${added} وتجاهلت ${ignored}` : `Done ✅ Approved ${added}, ignored ${ignored}`,
      ...(noOwner ? [ar ? `👤 ${noOwner} منها ما لها أحد للحين، اختر لها شخص من منتج` : `👤 ${noOwner} have nobody yet, pick someone in Muntej`] : []),
      ...(before ? [ar ? `✓ ${before} كانت محسومة قبل` : `✓ ${before} were already handled`] : []),
      ...(wrong.length ? [ar ? `🤔 ما فيه رقم ${wrong.join('، ')} في القائمة` : `🤔 No number ${wrong.join(', ')} in the list`] : []),
      ...(failed.length ? [ar ? `😕 ما قدرت أضيف: ${failed.join('، ')}` : `😕 Couldn’t add: ${failed.join(', ')}`] : []),
    ];
    await say(lines.join('\n'));
  }

  /** tasks found in tools: one numbered message + all / none / choose (the numbers are kept for the reply) */
  async function sendToolList(found: WaCard[]) {
    // tasks found before Muntej wrote short names get them now, so no row is cut mid-word (owner, 11 Nov, option B)
    let tools = found;
    const ids = [...new Set(found.slice(0, MAX_LIST).map((c) => c.ref?.item).filter((x): x is string => !!x))];
    const seatOf = (await admin.from('incoming_items').select('owner_id').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])).data ?? [];
    let named = 0;
    for (const seat of new Set(seatOf.map((r) => r.owner_id as string))) named += await fillShortTitles(admin, seat, ids).catch(() => 0);
    if (named) {
      const fresh = await toolCardsFor(admin, ids, ar);
      tools = found.map((c) => fresh.find((x) => x.ref?.item === c.ref?.item && x.ref?.index === c.ref?.index) ?? c);
    }
    const refs = tools.slice(0, MAX_LIST).map((c) => c.ref!).filter(Boolean);
    await admin.from('wa_pending').upsert({ key: `tools:${me.id}`, profile_id: me.id, body: { refs }, created_at: new Date().toISOString() });
    // WhatsApp's drop-down list: one row per task (who · when · due), a row opens its card (owner, 10 Nov, option 2);
    // the numbered text stays for numbers typed back («1 3 5», «تجاهل 2») and is still what «اعتمد الكل» covers
    // only what the saved numbers cover (MAX_LIST); the rest are counted and live in the app (reviewer, 10 Nov)
    const listed = tools.slice(0, MAX_LIST);
    const btn = ar ? '📋 شوف المهام' : '📋 See tasks';
    await waList(from, toolListIntro(listed, ar, btn, tools.length - listed.length), btn, toolListRows(listed, ar), ar ? 'أو اكتب الأرقام: 1 3 5' : 'Or type the numbers: 1 3 5');
    const b = toolListButtons(ar);
    await waButtons(from, b.body, b.buttons);
  }

  /** a row tapped in the tools list: that task's full card (only an item of one of this number's seats) */
  async function toolRow(itemId: string, index: number) {
    const { data: own } = await admin.from('incoming_items').select('id').eq('id', itemId).in('owner_id', (people ?? []).map((p) => p.id)).maybeSingle();
    const card = own ? (await toolCardsFor(admin, [itemId], ar)).find((c) => c.ref?.index === index) : undefined;
    if (!card) return void (await say(ar ? 'هذي انحسمت قبل ✓' : 'That one was already handled ✓'));
    await waButtons(from, card.body, card.buttons);
  }

  /** «شوف الباقي»: the next page of the SAME list — its saved numbers, handled ones left out (reviewer, 10 Nov: a
   *  list rebuilt fresh renumbered the rows, so a typed «10» approved another task) */
  async function toolPage(afterNum: number) {
    const saved = await toolList();
    // the saved list ran out (a day old) or was cleared: a fresh list, new numbers (reviewer, 10 Nov)
    if (!saved) {
      const tools = (await needsYouCards(admin, me.id, ar)).filter((c) => c.kind === 'tool' && c.ref);
      if (!tools.length) return void (await say(ar ? 'ما فيه شي ينتظرك من أدواتك 👌' : 'Nothing from your tools is waiting 👌'));
      return void (await sendToolList(tools));
    }
    const refs = saved;
    const cards = await toolCardsFor(admin, [...new Set(refs.map((r) => r.item))], ar);
    const entries = refs
      .map((r, k) => ({ num: k + 1, card: cards.find((c) => c.ref?.item === r.item && c.ref?.index === r.index) }))
      .filter((e): e is { num: number; card: WaCard } => !!e.card && e.num > afterNum);
    if (!entries.length) return void (await say(ar ? 'هذي كلها 👌' : "That's all of them 👌"));
    const btn = ar ? '📋 شوف الباقي' : '📋 See the rest';
    await waList(
      from,
      toolListIntro(entries.map((e) => e.card), ar, btn),
      btn,
      toolListRows(entries.map((e) => e.card), ar, 0, entries.map((e) => e.num)),
    );
  }

  async function needsYou(max: number) {
    const [cards, late] = await Promise.all([needsYouCards(admin, me.id, ar), lateTeamLines(admin, me.id, ar)]);
    // the team's late work: not a decision for them (Saree3 chases it), but never hidden behind "nothing needs you"
    const lateText = () =>
      [
        ar
          ? late.count === 1 ? 'فيه مهمة متأخرة عند فريقك، وأنا أتابعها:' : `فيه ${late.count} مهام متأخرة عند فريقك، وأنا أتابعهم:`
          : `${late.count} task${late.count > 1 ? 's are' : ' is'} late with your team. I’m following up:`,
        ...late.lines,
        ...(late.count > late.lines.length ? [ar ? `و${late.count - late.lines.length} غيرها في منتج` : `+${late.count - late.lines.length} more in Muntej`] : []),
      ].join('\n');
    if (!cards.length) {
      if (!late.count) return void (await say(ar ? 'ما فيه شي يحتاجك الحين 👌 أنا ماسك الباقي' : 'Nothing needs you right now 👌 I’ve got the rest'));
      return void (await say(`${ar ? 'ما فيه قرار ينتظرك 👌' : 'No decision needs you 👌'}\n\n${lateText()}`));
    }
    const tools = cards.filter((c) => c.kind === 'tool' && c.ref);
    // one «يحتاجك» (owner, 11 Nov, option 2): the same count as the app, what waits on you first, then your tools, then
    // your own tasks today (not in the count)
    const one = await needsYouList(admin, me.id);
    if (one) {
      const waits = cards.filter((c) => c.kind !== 'mine' && c.kind !== 'tool');
      const mine = cards.filter((c) => c.kind === 'mine');
      const line = waitingLine(one, ar);
      if (line) await say(line);
      if (waits.length) await sendCards(from, ar, waits, max);
      if (tools.length) await sendToolList(tools);
      if (mine.length) {
        await say(ar ? 'ومهامك اليوم:' : 'And your tasks today:');
        await sendCards(from, ar, mine, 3);
      }
      if (late.count) await say(lateText());
      return;
    }
    await say(ar ? (cards.length === 1 ? 'فيه شي واحد يحتاجك 👇' : cards.length === 2 ? 'فيه شيئين يحتاجونك 👇' : cards.length <= 10 ? `فيه ${cards.length} أشياء تحتاجك 👇` : `فيه ${cards.length} شي يحتاجك 👇`) : `${cards.length} thing${cards.length > 1 ? 's' : ''} need${cards.length > 1 ? '' : 's'} you 👇`);
    // decisions, reviews and your own work stay one card each (each needs its own answer); tasks found in tools
    // come as one numbered list
    const others = cards.filter((c) => !(c.kind === 'tool' && c.ref));
    if (others.length) await sendCards(from, ar, others, max);
    if (tools.length) await sendToolList(tools);
    if (late.count) await say(lateText());
  }

  /** their report now, on WhatsApp only (the right one for the time of day, or the one the template button names) */
  async function report(kind: 'daily' | 'midday' | 'evening' | 'auto') {
    try {
      const token = await userToken(admin, me.user_id);
      const out = await callAs<{ sent?: string[]; skipped?: string; preview?: string }>(token, 'daily-summary', { test: true, kind, only: 'whatsapp', dry });
      if (dry) return void capture.out.push({ report: out });
      if (!out.sent?.includes('whatsapp')) await say(ar ? 'ما فيه شي جديد يستاهل تقرير الحين 👌 كل شي ماشي' : 'Nothing new worth a report right now 👌 all moving');
    } catch (e) {
      await say(ar ? `ما قدرت أجهّز التقرير 😕 ${String((e as Error).message ?? e).slice(0, 120)}` : `I couldn’t make the report 😕 ${String((e as Error).message ?? e).slice(0, 120)}`);
    }
  }

  /** a late-task card's answer (escalation matrix, backlog 3.00b), as the seat the card went to (R162): the same
   *  answer_escalation the app calls, which re-reads the card and the task first (R133); the reply says what the server
   *  really did (R1) */
  async function answerEscalation(code: string, decisionId: string) {
    const CHOICE: Record<string, string> = { mt: 'more_time', mv: 'move', up: 'escalate', me: 'mine', ak: 'ask', cl: 'close', cy: 'cancel' };
    const seats = (people ?? [me]).map((p) => p.id);
    // «📋 المزيد…»: the card's other answers as one list (WhatsApp allows 3 buttons — owner, 10 Dec 2026)
    if (code === 'mo') {
      const [c] = await escalationCardsFor(admin, [decisionId], seats, ar);
      if (!c) return void (await say(ar ? 'هالمهمة المتأخرة انجاوبت أو خلصت ✓' : 'That late task is already answered or done ✓'));
      const rows = (c.more ?? []).map((b) => ({ id: b.id, title: b.title.slice(0, 24) }));
      if (!rows.length) return void (await waButtons(from, c.body, c.buttons));
      return void (await waList(from, rtl(ar ? `وش تبي في ${c.taskTitle ? `«${c.taskTitle}»` : 'هالمهمة'}؟` : `What should I do with ${c.taskTitle ? `"${c.taskTitle}"` : 'this task'}?`), ar ? '📋 الخيارات' : '📋 Options', rows));
    }
    // «✕ ألغ المهمة» asks first (as the app does): [إيه، ألغها] [لا، خلّها]
    if (code === 'cn' || code === 'ck') {
      const { data: d0 } = await admin.from('decisions').select('id, manager_id, status, task:tasks(title, translations)').eq('id', decisionId).maybeSingle();
      if (!d0 || !seats.includes(d0.manager_id as string)) return void (await say(ar ? 'ما لقيت هالبطاقة عندك 🤔' : 'I couldn’t find that card for you 🤔'));
      const tk0 = (d0 as { task?: unknown }).task;
      const q0 = tk0 ? (ar ? `«${titleIn(tk0 as never, 'ar')}»` : `"${titleIn(tk0 as never, 'en')}"`) : ar ? 'هالمهمة' : 'this task';
      if (code === 'ck') return void (await say(ar ? `تمام 👍 ${q0} باقية.` : `OK 👍 ${q0} stays.`));
      if (d0.status !== 'pending') return void (await say(ar ? `البطاقة عن ${q0} انجاوبت من قبل ✓` : `The card about ${q0} was already answered ✓`));
      return void (await waButtons(from, rtl(ar ? `تلغي ${q0}؟ تطلع من القوائم وتوقف متابعتها.` : `Cancel ${q0}? It leaves the lists and the follow-ups stop.`), [
        { id: `es:cy:${decisionId}`, title: ar ? '✕ إيه، ألغها' : '✕ Yes, cancel it' },
        { id: `es:ck:${decisionId}`, title: ar ? 'لا، خلّها' : 'No, keep it' },
      ]));
    }
    const choice = CHOICE[code];
    if (!choice) return void (await say(ar ? 'ما فهمت هالزر 🤔' : 'I didn’t get that button 🤔'));
    const { data: d } = await admin.from('decisions').select('id, manager_id, task:tasks(title, translations)').eq('id', decisionId).maybeSingle();
    if (!d || !seats.includes(d.manager_id as string)) return void (await say(ar ? 'ما لقيت هالبطاقة عندك 🤔' : 'I couldn’t find that card for you 🤔'));
    // every reply names the task (owner, 5 Dec 2026: clear for anyone reading)
    const tk = (d as { task?: unknown }).task;
    const q = tk ? (ar ? `«${titleIn(tk as never, 'ar')}»` : `"${titleIn(tk as never, 'en')}"`) : ar ? 'هالمهمة' : 'this task';
    const { data, error } = await admin.rpc('answer_escalation_as', { p_actor: d.manager_id, p_decision: decisionId, p_choice: choice });
    if (error) {
      console.error('whatsapp escalation', error.message);
      return void (await say(ar ? 'ما قدرت أحفظها الحين 😕 جرّب من منتج ← يحتاجك' : 'I couldn’t save it right now 😕 Try in Muntej → Needs you'));
    }
    const r = (data ?? {}) as { result?: string; due_at?: string; to?: string | null; at?: string; alert_id?: string | null; log_id?: string | null; told?: boolean };
    // «✓ خلصت، قفّلها» / «✕ إيه، ألغها»: the result names the task and who was told (only when really told, R1), then
    // «↩️ تراجع» / «↩️ رجّعها» as THIS seat (R160, R162)
    if (r.result === 'closed_now' || r.result === 'review' || r.result === 'cancelled') {
      const { data: dd } = await admin.from('decisions').select('task_id, details').eq('id', decisionId).maybeSingle();
      const ownerId = String(((dd?.details as Record<string, unknown> | null)?.escalation as Record<string, unknown> | undefined)?.owner_id ?? '');
      const { data: op } = ownerId ? await admin.from('profiles').select('full_name, full_name_ar').eq('id', ownerId).maybeSingle() : { data: null };
      const doer = op ? (((ar && op.full_name_ar) || op.full_name) as string).split(' ')[0] : '';
      const title = tk ? titleIn(tk as never, ar ? 'ar' : 'en') : '';
      const line =
        r.result === 'cancelled'
          ? ar ? `تم ✕ ألغيت ${q} ووقفت متابعتها${doer ? `، وبلّغت ${doer}` : ''}.` : `Done ✕ ${q} is cancelled and its follow-ups stopped${doer ? `; ${doer} is told` : ''}.`
          : r.result === 'review'
            ? ar ? `تم ✓ ${q} راحت للمراجعة والإثبات مرفق معها.` : `Done ✓ ${q} went for review with the proof attached.`
            : ar ? `تم ✓ قفّلت ${q}${r.told && doer ? ` وبلّغت ${doer}` : ''}.` : `Done ✓ ${q} is closed${r.told && doer ? ` and ${doer} is told` : ''}.`;
      const back =
        r.result === 'cancelled'
          ? dd?.task_id ? { id: `c:${await pend(admin, me.id, { brief_restore: dd.task_id })}`, title: ar ? '↩️ رجّعها' : '↩️ Bring it back' } : null
          : r.log_id ? { id: `c:${await pend(admin, me.id, { undo_close: r.log_id, title })}`, title: ar ? '↩️ تراجع' : '↩️ Undo' } : null;
      return void (back ? await waButtons(from, rtl(line), [back]) : await say(line));
    }
    // «💬 اسأله عني»: the question goes out now, and the reply says what really reached them (R1, R171)
    if (r.result === 'asked') {
      if (r.alert_id) await deliverPending(admin, { only: [r.alert_id] }).catch((e) => console.error('ask delivery', String(e)));
      const { data: a } = r.alert_id ? await admin.from('alerts').select('sent_push, sent_whatsapp, delivered_at, deliver_after').eq('id', r.alert_id).maybeSingle() : { data: null };
      const how = [a?.sent_push ? (ar ? 'إشعار' : 'a notification') : null, a?.sent_whatsapp ? (ar ? 'واتساب' : 'WhatsApp') : null].filter(Boolean).join(ar ? ' و' : ' and ');
      return void (await say(
        how
          ? ar ? `تم. سألت ${r.to} وين وصلت ${q} (وصله ${how}). يقدر يرد: خلصت، أو يحتاج وقت، أو يحتاج مساعدة.` : `Done. I asked ${r.to} where ${q} is (sent by ${how}). They can answer: done, need more time, or need help.`
          : a && !a.delivered_at && a.deliver_after
            ? ar ? `سؤالك عن ${q} يوصل ${r.to} ${whenText(a.deliver_after as string, ar)}، لأنه الحين في وقت راحته.` : `Your question about ${q} reaches ${r.to} ${whenText(a.deliver_after as string, ar)}, because it’s their quiet hours now.`
            : ar ? `سؤالك عن ${q} صار في تنبيهات ${r.to} داخل التطبيق، بس ما وصله إشعار ولا واتساب الحين. كلّمه مباشرة.` : `Your question about ${q} is in ${r.to}'s alerts in the app, but no notification or WhatsApp reached them now. Please call them.`
      ));
    }
    // Level 2 already went: to whom and when, from task_escalations; nothing changed (R1)
    if (r.result === 'already_up')
      return void (await say(ar ? `سبق وبلّغت ${r.to} عن ${q} ${r.at ? whenText(r.at, ar) : ''}. ما تغيّر شي.`.replace(/\s+\./, '.') : `I already told ${r.to} about ${q}${r.at ? ` on ${whenText(r.at, ar)}` : ''}. Nothing changed.`));
    const when = r.due_at ? whenText(r.due_at, ar) : '';
    let name = '';
    if (r.result === 'moved' && r.to) {
      const { data: p } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', r.to).maybeSingle();
      name = p ? (((ar && p.full_name_ar) || p.full_name) as string).split(' ')[0] : '';
    }
    const lines: Record<string, [string, string]> = {
      more_time: [`تم. ${q} موعدها الجديد ${when}. بلّغته، وتذكيراته انتقلت للموعد الجديد.`, `Done. ${q} is now due ${when}. I told them, and their reminders moved to the new date.`],
      moved: [`تم. ${q} صارت عند ${name}، وموعدها ${when}. بلّغت كل المعنيين.`, `Done. ${name} has ${q} now, due ${when}. I told everyone involved.`],
      escalate: [
        r.to ? `تمام. أبلّغ ${r.to} الحين إن ${q} متأخرة.` : `ما فيه أحد فوقه أبلّغه عن ${q}. تقدر تعطيه وقت زيادة أو تنقل المهمة لشخص ثاني.`,
        r.to ? `OK. I’m telling ${r.to} now that ${q} is late.` : `There’s nobody above them to tell about ${q}. You can give more time or move the task to someone else.`,
      ],
      mine: [`تمام. أنت تتابع ${q} بنفسك، فما أبلّغ أحد أعلى منك.`, `OK. You’re following up ${q} yourself, so I won’t tell anyone higher.`],
      nobody_above: [`ما فيه أحد فوقه أبلّغه عن ${q}. البطاقة تبقى مفتوحة: تقدر تعطيه وقت زيادة أو تنقل المهمة لشخص ثاني.`, `There’s nobody above them to tell about ${q}. The card stays open: you can give more time or move the task to someone else.`],
      closed: [`${q} خلصت أو انقفلت. ما يحتاج شي.`, `${q} is already done or closed. Nothing to do.`],
      stale: [`${q} تغيّرت بعد هالبطاقة (موعد جديد أو شخص جديد)، فما غيّرت شي.`, `${q} changed since this card (a new date or a new person), so I didn’t change anything.`],
      already: [`البطاقة عن ${q} انجاوبت من قبل ✓`, `The card about ${q} was already answered ✓`],
      same: [`${q} أصلاً عند هالشخص.`, `That person already has ${q}.`],
      not_allowed: [`ما تقدر تعطي ${q} لهالشخص. افتح المهمة في منتج واختر غيره.`, `You can’t give ${q} to that person. Open the task in Muntej and pick someone else.`],
    };
    const line = lines[r.result ?? ''];
    await say(line ? (ar ? line[0] : line[1]) : ar ? 'ما قدرت أحفظها الحين 😕' : 'I couldn’t save it right now 😕');
  }

  /** «📋 شوف الباقي» under a grouped late-task list: the rest of THAT list, from its saved ids (R122) */
  async function moreEscalations(key: string) {
    const seats = (people ?? [me]).map((p) => p.id);
    const { data: pe } = await admin.from('wa_pending').select('body, profile_id').eq('key', key).in('profile_id', seats).maybeSingle();
    const ids = ((pe?.body as { esc_ids?: string[] } | null)?.esc_ids ?? []).filter(Boolean);
    const cards = await escalationCardsFor(admin, ids, seats, ar);
    if (!cards.length) return void (await say(ar ? 'كل المهام المتأخرة في هالقائمة انجاوبت أو خلصت ✓' : 'All the late tasks in this list are answered or done ✓'));
    if (cards.length === 1) return void (await waButtons(from, cards[0].body, cards[0].buttons));
    const rows = await escalationListRows(admin, (pe?.profile_id as string | undefined) ?? me.id, cards, ar);
    await waList(from, rtl(ar ? `⬆️ باقي ${arTasks(cards.length)} ${cards.length === 2 ? 'متأخرتين' : 'متأخرة'} تحتاج قرارك. اختر وحدة تشوف تفاصيلها` : `⬆️ ${cards.length} more late tasks need your decision. Pick one to see it`), ar ? '📋 المهام' : '📋 Tasks', rows);
  }

  /** a row of the grouped late-task list: that card with its buttons (R121) */
  async function openEscalation(decisionId: string) {
    const seats = (people ?? [me]).map((p) => p.id);
    const [c] = await escalationCardsFor(admin, [decisionId], seats, ar);
    if (!c) return void (await say(ar ? 'هالمهمة المتأخرة انجاوبت أو خلصت ✓' : 'That late task is already answered or done ✓'));
    await waButtons(from, c.body, c.buttons);
  }

  /** «🙋 طلب من أروى: تاخذ «X»» (owner, 8 Dec 2026): as the seat it went to (R43); the server re-reads the task and the
   *  card first (R133), and the reply says what it returned (R1) */
  async function askOf(decisionId: string) {
    const seats = (people ?? [me]).map((p) => p.id);
    const { data: d } = await admin
      .from('decisions')
      .select('id, manager_id, task_id, status, details, task:tasks(title, translations)')
      .eq('id', decisionId)
      .maybeSingle();
    const det = (d?.details ?? null) as Record<string, string> | null;
    if (!d || !det?.task_ask || !seats.includes(d.manager_id as string)) return null;
    const tk = (d as { task?: unknown }).task;
    const q = tk ? (ar ? `«${titleIn(tk as never, 'ar')}»` : `"${titleIn(tk as never, 'en')}"`) : ar ? 'هالمهمة' : 'this task';
    return { d, det, q, asker: (ar ? det.asker_ar : det.asker_en) ?? '' };
  }
  async function managerAskTap(code: string, decisionId: string) {
    const a = await askOf(decisionId);
    if (!a) return void (await say(ar ? 'ما لقيت هالطلب عندك 🤔' : 'I couldn’t find that request for you 🤔'));
    if (a.d.status !== 'pending') return void (await say(ar ? `الطلب عن ${a.q} انجاوب أو انقفل من قبل ✓` : `The request about ${a.q} was already answered or closed ✓`));
    if (code === 't') return void (await managerAskAnswer(decisionId, 'take'));
    if (code === 'n') {
      await admin.from('wa_pending').upsert({ key: `mano:${a.d.manager_id}`, profile_id: a.d.manager_id, body: { decision: decisionId }, created_at: new Date().toISOString() });
      return void (await say(ar ? `اكتب السبب باختصار ✍️ يوصل ${a.asker} بكلامك.` : `Type a short reason ✍️ ${a.asker} gets your words.`));
    }
    if (code !== 'g') return void (await say(ar ? 'ما فهمت هالزر 🤔' : 'I didn’t get that button 🤔'));
    // the people this seat may give work to (the same rule the server checks again)
    const { data: ids } = await admin.rpc('assignable_for', { p_actor: a.d.manager_id });
    const allowed = ((ids ?? []) as unknown[])
      .map((x) => (typeof x === 'string' ? x : (x as Record<string, string>).assignable_for))
      .filter((x) => !!x && x !== a.d.manager_id && x !== a.det.owner_id);
    if (!allowed.length) return void (await say(ar ? 'ما فيه أحد تقدر تعطيه المهمة. تقدر تاخذها أو تقول لا مع السبب.' : 'There’s nobody you can give it to. You can take it, or say no with a reason.'));
    await managerAskPeople(decisionId, a.d.manager_id as string, allowed, a.q);
  }
  /** «👤 أعطيها لـ…»: one row per person (its own id, R123); more than 10 → 9 rows and «📋 شوف الباقي (N)» that opens the
   *  rest of THIS list from its saved ids (R121, R122) */
  async function managerAskPeople(decisionId: string, seat: string, ids: string[], q: string) {
    const { data: ppl } = await admin.from('profiles').select('id, full_name, full_name_ar, title').in('id', ids);
    const all = ((ppl ?? []) as { id: string; full_name: string; full_name_ar: string | null; title: string | null }[])
      .sort((x, y) => ((ar && x.full_name_ar) || x.full_name).localeCompare((ar && y.full_name_ar) || y.full_name));
    const row = (p: (typeof all)[number]): WaRow => ({
      id: `mw:${decisionId}:${p.id}`,
      title: ((ar && p.full_name_ar) || p.full_name).slice(0, 24),
      description: (p.title ?? '').slice(0, 72) || undefined,
    });
    let rows: WaRow[] = all.map(row);
    if (all.length > 10) {
      const rest = all.slice(9);
      const key = await pend(admin, seat, { mask_decision: decisionId, mask_ids: rest.map((p) => p.id) });
      rows = [...all.slice(0, 9).map(row), { id: `mam:${key}`, title: ar ? `📋 شوف الباقي (${rest.length})` : `📋 See the rest (${rest.length})` }];
    }
    await waList(from, rtl(ar ? `مين يسوي ${q}؟` : `Who should do ${q}?`), ar ? '👤 اختر' : '👤 Pick', rows);
  }
  /** «📋 شوف الباقي» under the give list: the rest of THAT list, from its saved ids (R122) */
  async function managerAskMore(key: string) {
    const seats = (people ?? [me]).map((p) => p.id);
    const { data: pe } = await admin.from('wa_pending').select('body, profile_id').eq('key', key).in('profile_id', seats).maybeSingle();
    const body = (pe?.body ?? null) as { mask_decision?: string; mask_ids?: string[] } | null;
    if (!body?.mask_decision) return void (await say(ar ? 'هالقائمة قديمة، اضغط «👤 أعطيها لـ…» مرة ثانية.' : 'That list is old. Tap «👤 Give it to…» again.'));
    const a = await askOf(body.mask_decision);
    if (!a) return void (await say(ar ? 'ما لقيت هالطلب عندك 🤔' : 'I couldn’t find that request for you 🤔'));
    if (a.d.status !== 'pending') return void (await say(ar ? `الطلب عن ${a.q} انجاوب أو انقفل من قبل ✓` : `The request about ${a.q} was already answered or closed ✓`));
    await managerAskPeople(body.mask_decision, a.d.manager_id as string, (body.mask_ids ?? []).filter(Boolean), a.q);
  }
  async function managerAskAnswer(decisionId: string, choice: 'take' | 'give' | 'decline', owner: string | null = null, reason: string | null = null) {
    const a = await askOf(decisionId);
    if (!a) return void (await say(ar ? 'ما لقيت هالطلب عندك 🤔' : 'I couldn’t find that request for you 🤔'));
    const { data, error } = await admin.rpc('answer_manager_ask_as', { p_actor: a.d.manager_id, p_decision: decisionId, p_choice: choice, p_owner: owner, p_reason: reason });
    if (error) {
      console.error('whatsapp manager ask', error.message);
      return void (await say(ar ? 'ما قدرت أحفظها الحين 😕 جرّب من منتج ← يحتاجك' : 'I couldn’t save it right now 😕 Try in Muntej → Needs you'));
    }
    const r = (data ?? {}) as { result?: string; owner_id?: string };
    let to = '';
    if (r.result === 'given' && r.owner_id) {
      const { data: p } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', r.owner_id).maybeSingle();
      to = p ? (((ar && p.full_name_ar) || p.full_name) as string).split(' ')[0] : '';
    }
    const lines: Record<string, [string, string]> = {
      taken: [`تم ✅ ${a.q} صارت عندك، وبلّغت ${a.asker}.`, `Done ✅ ${a.q} is yours now. ${a.asker} is told.`],
      given: [`تم ✅ ${a.q} صارت عند ${to}، وبلّغت ${a.asker}.`, `Done ✅ ${to} has ${a.q} now. ${a.asker} is told.`],
      declined: [`تمام 👍 وصل ${a.asker} سببك، و${a.q} باقية عنده.`, `OK 👍 ${a.asker} got your reason, and ${a.q} stays with them.`],
      already: [`الطلب عن ${a.q} انجاوب من قبل ✓`, `The request about ${a.q} was already answered ✓`],
      closed: [`${a.q} خلصت أو انقفلت. ما يحتاج شي.`, `${a.q} is already done or closed. Nothing to do.`],
      stale: [`${a.q} تغيّرت بعد الطلب (صارت عند غيره)، فما غيّرت شي.`, `${a.q} changed since the request (someone else has it now), so nothing changed.`],
      same: [`${a.q} أصلاً عند هالشخص.`, `That person already has ${a.q}.`],
      not_allowed: [`ما تقدر تعطي ${a.q} لهالشخص. اختر غيره.`, `You can’t give ${a.q} to that person. Pick someone else.`],
      need_reason: [`اكتب السبب باختصار ✍️`, `Please type a short reason ✍️`],
    };
    const line = lines[r.result ?? ''];
    await say(line ? (ar ? line[0] : line[1]) : ar ? 'ما قدرت أحفظها الحين 😕' : 'I couldn’t save it right now 😕');
  }

  /** «🔕 ذكّرني بعدين» (2 hours / the next working morning 8:00), as the seat doing the task; the escalation keeps its
   *  days, and the reply says so (owner, 2 Dec 2026: a snooze never stops it) */
  async function snoozeTap(code: string, taskId: string) {
    const seats = (people ?? [me]).map((p) => p.id);
    const { data: t } = await admin.from('tasks').select('owner_id, title, translations').eq('id', taskId).maybeSingle();
    if (!t || !seats.includes(t.owner_id as string)) return void (await say(ar ? 'ما لقيت هالمهمة عندك 🤔' : 'I couldn’t find that task for you 🤔'));
    const q = ar ? `«${titleIn(t as never, 'ar')}»` : `"${titleIn(t as never, 'en')}"`;
    const { data, error } = await admin.rpc('snooze_task_as', { p_actor: t.owner_id, p_task: taskId, p_choice: code === 'tm' ? 'tomorrow' : '2h' });
    if (error) {
      console.error('whatsapp snooze', error.message);
      return void (await say(ar ? 'ما قدرت أأجّلها الحين 😕' : 'I couldn’t snooze it right now 😕'));
    }
    const r = (data ?? {}) as { result?: string; until?: string; left?: number };
    if (r.result === 'snoozed')
      return void (await say(
        ar
          ? `تمام 🔕 أذكّرك بـ${q} ${whenText(r.until!, ar)}.${r.left ? ` باقي لك تأجيل واحد اليوم.` : ' هذا آخر تأجيل اليوم.'}\nتأجيل التذكير ما يوقف التبليغ عن التأخير، يمشي في يومه المعتاد.`
          : `OK 🔕 I’ll remind you about ${q} ${whenText(r.until!, ar)}.${r.left ? ' You can push it once more today.' : ' That was the last time you can push it today.'}\nThis doesn’t stop the late-task alerts; they still go on the usual day.`,
      ));
    if (r.result === 'limit')
      return void (await say(ar ? `أجّلت تذكير ${q} مرتين اليوم، وهذا الحد. تحتاج وقت أطول؟ اضغط «⏳ أحتاج وقت زيادة» واللي عطاك المهمة يقرر.` : `You already pushed the reminder for ${q} twice today, and that’s the limit. Need longer? Tap «⏳ Need more time» and whoever gave you the task decides.`));
    if (r.result === 'closed') return void (await say(ar ? `${q} خلصت أو انقفلت 👌` : `${q} is already done or closed 👌`));
    await say(ar ? `زر «ذكّرني بعدين» يطلع من التذكير الثاني، و${q} لسه ما وصلت له.` : `"Remind me later" shows from the second reminder; ${q} isn’t there yet.`);
  }

  /** a decision, exactly like the Decisions screen (useResolveDecision): optional move, resolve, new date, log */
  async function decide(how: 'ok' | 'no' | 'mv', decisionId: string) {
    const db = userDb(await userToken(admin, me.user_id));
    // a request from a message is read with the service client and checked against THIS number's seats (the user
    // session only sees the seat last opened in the app — reviewer, 11 Nov); everything else as before
    const { data: asReq } = await admin.from('decisions').select('*, task:tasks(title, owner_id)').eq('id', decisionId).eq('type', 'task_request').maybeSingle();
    const mine = !!asReq && (people ?? []).some((p) => p.id === asReq.manager_id);
    const { data: d } = mine ? { data: asReq } : await db.from('decisions').select('*, task:tasks(title, owner_id)').eq('id', decisionId).maybeSingle();
    if (!d) return void (await say(ar ? 'ما لقيت هالقرار 🤔' : 'I couldn’t find that decision 🤔'));
    if (d.status !== 'pending') return void (await say(ar ? 'سبق وانحسم هالقرار ✓' : 'That decision is already made ✓'));
    // a late-task card (escalation matrix) is never answered by a generic yes / no (R92): its own card instead
    if ((d.details as { escalation?: unknown } | null)?.escalation) return void (await openEscalation(decisionId));
    // «🙋 اطلبها من مديري»: never a generic yes / no either (R200): its own card
    if ((d.details as { task_ask?: unknown } | null)?.task_ask) {
      const c = managerAskCard(d as never, ar);
      return void (await waButtons(from, c.body, c.buttons));
    }
    // an ask someone couldn't give directly (owner, 11 Nov): «أضفها» makes it yours, «تجاهل» tells them no
    if (d.type === 'task_request') {
      // as the seat it went to (two company seats, R136); «👤 لـ X» gives it to the person who was asked
      const det = (d.details ?? {}) as Record<string, string>;
      const { error } = await admin.rpc('answer_task_request_as', {
        p_actor: d.manager_id,
        p_decision: decisionId,
        p_ok: how !== 'no',
        p_owner: how === 'mv' ? det.asked_of ?? null : null,
      });
      if (error) {
        console.error('whatsapp task request', error.message);
        return void (await say(ar ? 'ما قدرت أحفظها الحين 😕 جرّب من منتج ← يحتاجك' : 'I couldn’t save it right now 😕 Try in Muntej → Needs you'));
      }
      const ttl = det.title ?? d.title;
      return void (await say(
        how === 'no'
          ? ar ? 'تمام 👍 ما أخذتها، وبلّغت صاحب الطلب' : 'OK 👍 Not taken; whoever asked is told'
          : how === 'mv'
            ? ar ? `تم ✅ «${ttl}» راحت للي انطلبت منه، وبلّغت صاحب الطلب` : `Done ✅ "${ttl}" went to the person asked; whoever asked is told`
            : ar ? `تم ✅ «${ttl}» صارت عندك، وبلّغت صاحب الطلب` : `Done ✅ "${ttl}" is yours now; whoever asked is told`,
      ));
    }
    const det = (d.details ?? {}) as Record<string, unknown>;
    const task = d.task as { title: string; owner_id: string | null } | null;
    const outcome = how === 'no' ? 'declined' : 'approved';
    const fail = async (e: { message: string } | null) => (e ? (await say(ar ? `ما قدرت 😕 ${e.message}` : `I couldn’t 😕 ${e.message}`), true) : false);
    let moveTo: { id: string; full_name: string; full_name_ar: string | null } | null = null;
    if (how === 'mv' && d.task_id && typeof det.suggested_owner_id === 'string') {
      const { data: p } = await db.from('profiles').select('id, full_name, full_name_ar').eq('id', det.suggested_owner_id).maybeSingle();
      moveTo = p;
      if (moveTo) {
        if (await fail((await db.from('tasks').update({ owner_id: moveTo.id }).eq('id', d.task_id)).error)) return;
        await db.from('tasks').update({ status: 'assigned' }).eq('id', d.task_id).eq('status', 'draft');
      }
    }
    if (await fail((await db.from('decisions').update({ status: outcome, resolved_by: me.id, resolved_at: new Date().toISOString() }).eq('id', d.id)).error)) return;
    const newDue = typeof det.new_due_at === 'string' ? det.new_due_at : null;
    if (outcome === 'approved' && !moveTo && d.task_id && newDue) await db.from('tasks').update({ due_at: newDue, expected_close_at: newDue }).eq('id', d.task_id);
    const taskTitle = task?.title ?? d.title;
    await db.from('activity_log').insert({
      actor_type: 'user',
      actor_id: me.id,
      subject_id: d.requested_by ?? task?.owner_id ?? null,
      task_id: d.task_id,
      action: outcome === 'approved' ? 'decision_approved' : 'decision_declined',
      summary: moveTo ? `Moved “${taskTitle}” to ${moveTo.full_name.split(' ')[0]} (WhatsApp)` : `${outcome === 'approved' ? 'Approved' : 'Declined'}: ${d.title} (WhatsApp)`,
      summary_ar: moveTo
        ? `حوّلت «${taskTitle}» لـ${(moveTo.full_name_ar ?? moveTo.full_name).split(' ')[0]} (واتساب)`
        : `${outcome === 'approved' ? 'وافقت' : 'رفضت'}: ${d.title_ar ?? d.title} (واتساب)`,
      reason: d.recommendation_reason,
      undoable: !!moveTo,
      undo_payload: moveTo ? { task_id: d.task_id, owner_id: task?.owner_id ?? null, decision_id: d.id } : null,
    });
    await say(
      moveTo
        ? ar
          ? `تم 👤 حوّلتها لـ${(moveTo.full_name_ar ?? moveTo.full_name).split(' ')[0]}، وأبلّغه وأتابع معه`
          : `Done 👤 Moved to ${moveTo.full_name.split(' ')[0]}. I’ll tell them and follow up`
        : outcome === 'approved'
          ? ar
            ? `تم ✅ وافقت${newDue ? ` والموعد صار ${whenText(newDue, ar)}` : ''}، وأبلّغهم`
            : `Done ✅ Approved${newDue ? `, new due ${whenText(newDue, ar)}` : ''}. I’ll let them know`
          : ar
            ? 'تمام ✖️ رفضته، وأبلّغهم'
            : 'OK ✖️ Declined. I’ll let them know',
    );
  }

  /** «💬 رد عليه» / «↩️ رجّعها»: this message is the answer the tap asked for. Saving it calls no AI, so a typed one goes
   *  through before the AI check (reviewer, 10 Nov: a seat without AI consent lost the reason again). True when handled. */
  async function pendingAnswer(text: string): Promise<boolean> {
    // «✖️ لا، مع السبب» on «🙋 طلب من …»: this message is the reason, word for word (owner, 8 Dec 2026)
    // (the seat that tapped it, whichever seat on this number is picked for typing — R98)
    const { data: noRows } = await admin
      .from('wa_pending')
      .select('key, body')
      .in('key', (people ?? [me]).map((p) => `mano:${p.id}`))
      .gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1);
    const no = noRows?.[0];
    if (no) {
      await admin.from('wa_pending').delete().eq('key', no.key as string);
      await managerAskAnswer((no.body as { decision: string }).decision, 'decline', null, text);
      return true;
    }
    // «✍️ جاوب»: the answer to a question, saved on the task itself (owner, 10 Nov)
    const { data: q } = await admin
      .from('wa_pending')
      .select('body')
      .eq('key', `da:${me.id}`)
      .gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .maybeSingle();
    if (q) {
      const { task_id, what } = q.body as { task_id: string; what: What };
      // "there's none" (budget / definition of done): the question closes and they're told
      if (what !== 'due' && NONE.test(text.trim())) {
        await admin.from('wa_pending').delete().eq('key', `da:${me.id}`);
        await setAnswer(task_id, what, { none: true });
        return true;
      }
      if (what !== 'due') {
        await admin.from('wa_pending').delete().eq('key', `da:${me.id}`);
        await setAnswer(task_id, what, { text });
        return true;
      }
      // a date in their own words (AI, for those who allowed it); unclear → quick choices, and the question stays open
      const due = (await aiAllowed(me.id, admin)) ? await readWhen(text).catch(() => null) : null;
      if (due) {
        await admin.from('wa_pending').delete().eq('key', `da:${me.id}`);
        await setAnswer(task_id, 'due', { due });
      } else await dueChoices(task_id, true);
      return true;
    }
    // «💬 رد عليه»: this message is the answer, a comment on the task to the other side (N17)
    const { data: answer } = await admin
      .from('wa_pending')
      .select('body')
      .eq('key', `cm:${me.id}`)
      .gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .maybeSingle();
    if (answer) {
      await admin.from('wa_pending').delete().eq('key', `cm:${me.id}`);
      const taskId = (answer.body as { task_id: string }).task_id;
      const db = userDb(await userToken(admin, me.user_id));
      const { error } = await db.rpc('add_task_comment', { p_task: taskId, p_body: text });
      await say(
        error
          ? (ar ? `ما قدرت أوصله 😕 ${error.message}` : `I couldn’t pass it on 😕 ${error.message}`)
          : ar
            ? 'وصل ✓ يشوفه في صفحة المهمة، وجاه تنبيه 👍'
            : 'Sent ✓ They see it on the task page and got an alert 👍',
      );
      return true;
    }

    // «✍️ اكتب اسمه» / «✍️ اكتب التاريخ» under a found task (owner, 11 Nov)
    for (const verb of ['tn', 'tv'] as const) {
      const { data: p } = await admin
        .from('wa_pending')
        .select('body')
        .eq('key', `${verb}:${me.id}`)
        .gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
        .maybeSingle();
      if (!p) continue;
      const { item, index } = p.body as { item: string; index: number };
      const f = await foundTask(item, index);
      if (!f) {
        await admin.from('wa_pending').delete().eq('key', `${verb}:${me.id}`);
        await notFound();
        return true;
      }
      if (verb === 'tn') {
        // whole words only, «و / ل / ال» stripped (R112: «مها» never matches inside «مهامي»)
        const words = (s: string) =>
          s
            .toLowerCase()
            .replace(/[.,،!؟?]/g, ' ')
            .split(/\s+/)
            .map((w) => w.replace(/^(و|ل|ال|لل)(?=\S{2,})/, ''))
            .filter((w) => w.length >= 2);
        const said = words(text);
        const team = await teamOf(f.seat);
        const hits = said.length ? team.filter((x) => [x.full_name, x.full_name_ar].some((n) => !!n && words(n).some((w) => said.includes(w)))) : [];
        if (hits.length === 1) {
          await admin.from('wa_pending').delete().eq('key', `tn:${me.id}`);
          await giveTo(item, index, hits[0].id);
        } else if (hits.length > 1) {
          // a few fit: pick one (the wait stays open for another try)
          await waList(from, rtl(ar ? 'أكثر من واحد بهالاسم، مين؟' : 'More than one by that name, who?'), ar ? '👤 اختر' : '👤 Pick', hits.slice(0, 10).map((x) => ({ id: `tw:${item}:${index}:${x.id}`, title: personName(x).slice(0, 24), description: (x.title ?? '').slice(0, 72) || undefined })));
        } else await say(ar ? 'ما لقيت أحد بهالاسم في فريقك 🤔 اكتبه مرة ثانية' : 'No one by that name in your team 🤔 Try again');
        return true;
      }
      // a date in their own words (AI, for those who allowed it); unclear → the quick choices again
      const due = (await aiAllowed(me.id, admin)) ? await readWhen(text).catch(() => null) : null;
      if (due) {
        await admin.from('wa_pending').delete().eq('key', `tv:${me.id}`);
        await toolSetDue(item, index, due);
      } else await toolDueChoices(item, index, true);
      return true;
    }

    // "send it back": the next message is what needs changing
    const { data: note } = await admin
      .from('wa_pending')
      .select('body')
      .eq('key', `note:${me.id}`)
      .gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .maybeSingle();
    if (note) {
      await admin.from('wa_pending').delete().eq('key', `note:${me.id}`);
      const taskId = (note.body as { task_id: string }).task_id;
      const db = userDb(await userToken(admin, me.user_id));
      const { error } = await db.rpc('set_task_status', { p_task: taskId, p_status: 'returned', p_note: text });
      await say(
        error
          ? (ar ? `ما قدرت أرجّعها 😕 ${error.message}` : `I couldn’t send it back 😕 ${error.message}`)
          : ar
            ? 'تم ↩️ رجّعتها له مع ملاحظتك، وأتابع معه لين يعدّلها 💪'
            : 'Done ↩️ Sent back with your note. I’ll follow up until it’s fixed 💪',
      );
      return true;
    }
    return false;
  }

  /** «✍️ جاوب»: already set → say so; else ask for it (a date: in their words, with quick choices to tap) */
  async function askAnswer(taskId: string, what: What) {
    if (!['due', 'doneDef', 'budget'].includes(what)) return;
    const { data: t } = await admin.from('tasks').select('title, due_at, definition_of_done, budget').eq('id', taskId).maybeSingle();
    if (!t) return void (await say(ar ? 'ما لقيت المهمة 🤔' : 'I couldn’t find that task 🤔'));
    const have = what === 'due' ? (t.due_at ? whenText(t.due_at as string, ar) : null) : what === 'doneDef' ? (t.definition_of_done as string | null) : (t.budget as string | null);
    // filled in the app meanwhile (owner's checklist, item 7): nothing to ask
    if (have)
      return void (await say(
        ar ? `محطوط ✓ ${WHAT_AR[what]}: ${have}\nتبي تغيّره؟ افتح المهمة في منتج.` : `Already set ✓ ${WHAT_EN[what]}: ${have}\nWant to change it? Open the task in Muntej.`,
      ));
    await admin.from('wa_pending').upsert({ key: `da:${me.id}`, profile_id: me.id, body: { task_id: taskId, what }, created_at: new Date().toISOString() });
    if (what === 'due') return void (await dueChoices(taskId, false));
    await say(
      what === 'doneDef'
        ? ar ? `متى تعتبر «${t.title}» خالصة؟ ✍️ اكتبها أو قلها بصوتك` : `When does “${t.title}” count as done? ✍️ Type it or say it`
        : ar ? `كم ميزانية «${t.title}»؟ ✍️ (أو «ما فيه ميزانية»)` : `What’s the budget for “${t.title}”? ✍️ (or “no budget”)`,
    );
  }

  /** "when is it due?": in their words, or one tap */
  async function dueChoices(taskId: string, again: boolean) {
    const ask = again
      ? ar ? 'ما فهمت التاريخ 🤔 اختر واحد، أو اكتبه بطريقة ثانية (مثل: الخميس الساعة 3)' : 'I didn’t get the date 🤔 Pick one, or write it another way (e.g. Thursday at 3)'
      : ar ? 'متى الموعد؟ ✍️ اكتبه أو قله بصوتك (بكرة، الخميس الساعة 3…)، أو اختر:' : 'When is it due? ✍️ Type it or say it (tomorrow, Thursday at 3…), or pick:';
    const labels = { tomorrow: ar ? 'بكرة' : 'Tomorrow', in3: ar ? 'بعد 3 أيام' : 'In 3 days', sunday: ar ? 'الأحد الجاي' : 'Next Sunday', week: ar ? 'بعد أسبوع' : 'In a week' };
    await waButtons(from, rtl(ask), quickDates().map((d) => ({ id: `dd:${taskId}:${Math.floor(Date.parse(d.at) / 1000)}`, title: labels[d.key] })));
  }

  /** saves the answer on the task (answer_task_detail: rights, the asker's alert, the question cleared) */
  async function setAnswer(taskId: string, what: What, v: { text?: string; due?: string; none?: boolean }) {
    await admin.from('wa_pending').delete().eq('key', `da:${me.id}`);
    // as this seat, never the company the login last opened in the app (R162)
    const { error } = await admin.rpc('answer_task_detail_as', { p_actor: me.id, p_task: taskId, p_what: what, p_text: v.text ?? null, p_due: v.due ?? null, p_none: !!v.none });
    // the database's reasons in plain words, never its raw message (reviewer, 10 Nov, R7)
    if (error) {
      const m = error.message;
      console.warn('answer_task_detail', what, v.none ? 'none' : '', m);
      const why = /Only who gave/.test(m)
        ? ar ? 'بس اللي عطى المهمة يقدر يجاوب على هذا 🙏' : 'Only whoever gave the task can answer that 🙏'
        : /Task not found/.test(m)
          ? ar ? 'ما لقيت المهمة، يمكن انحذفت 🤔' : 'I couldn’t find that task, maybe it was deleted 🤔'
          : /Which date|needs a due date/.test(m)
            ? ar ? 'أحتاج تاريخ واضح 📅 اكتبه مرة ثانية، مثل: الخميس الساعة 3' : 'I need a clear date 📅 Write it again, e.g. Thursday at 3'
            : /Nothing to save/.test(m)
              ? ar ? 'ما وصلني شي أحفظه ✍️ اكتبه مرة ثانية' : 'Nothing came through to save ✍️ Write it again'
              : ar ? 'ما قدرت أحفظها الحين 😕 جرّب مرة ثانية أو افتح المهمة في منتج' : 'I couldn’t save it just now 😕 Try again, or open the task in Muntej';
      return void (await say(why));
    }
    const shown = v.none ? (ar ? 'ما فيه' : 'none') : what === 'due' ? whenText(v.due!, ar) : v.text!.slice(0, 120);
    // your own task's new date (from a late reminder): nobody asked, so say when I'll remind you
    const { data: own } = what === 'due' ? await admin.from('tasks').select('owner_id').eq('id', taskId).maybeSingle() : { data: null };
    if (own?.owner_id === me.id)
      return void (await say(ar ? `تم ✓ موعدها ${shown}، وأذكّرك لو فات` : `Done ✓ it's due ${shown}; I'll remind you if it passes`));
    await say(
      ar
        ? `حطّيت ${WHAT_AR[what]}: ${shown} ✓ وبلّغت اللي سأل 👍`
        : `Set the ${WHAT_EN[what]}: ${shown} ✓ I told whoever asked 👍`,
    );
  }

  async function review(how: 'ok' | 'back', taskId: string) {
    if (how === 'back') {
      await admin.from('wa_pending').upsert({ key: `note:${me.id}`, profile_id: me.id, body: { task_id: taskId }, created_at: new Date().toISOString() });
      return void (await say(ar ? 'وش اللي يحتاج تعديل؟ ✍️ اكتبه أو سجّله صوت، وأرجّعها له معه' : 'What needs changing? ✍️ Type it or say it, and I’ll send it back with your note'));
    }
    const db = userDb(await userToken(admin, me.user_id));
    const { error } = await db.rpc('set_task_status', { p_task: taskId, p_status: 'done', p_note: null });
    await say(error ? (ar ? `ما قدرت أعتمدها 😕 ${error.message}` : `I couldn’t approve it 😕 ${error.message}`) : ar ? 'تم ✅ اعتمدتها وقفلتها، وأشكره عنك 🌟' : 'Done ✅ Approved and closed. I’ll thank them for you 🌟');
  }

  async function checkin(reply: string, taskId: string) {
    const db = userDb(await userToken(admin, me.user_id));
    const { data, error } = await db.rpc('checkin_reply', { p_task: taskId, p_reply: reply, p_note: null });
    if (error) return void (await say(ar ? `ما قدرت 😕 ${error.message}` : `I couldn’t 😕 ${error.message}`));
    const said: Record<string, [string, string]> = {
      done: ['يا حلوك 🎉 سجّلتها خالصة', 'Nice 🎉 marked as done'],
      submitted: ['تمام 📥 وصلت للمراجعة، وأبلّغك أول ما يعتمدونها', 'Great 📥 sent for review, I’ll tell you when it’s approved'],
      need_time: ['وصلت ⏳ طلبت لك يوم زيادة من مديرك، وأرجع لك بقراره', 'Got it ⏳ I asked your manager for one more day, I’ll tell you what they decide'],
      blocked: ['وصلت 🆘 بلّغت مديرك إنك تحتاج مساعدة', 'Got it 🆘 I told your manager you need help'],
      busy: ['وصلت ✓ قلت لمديرك إنك مضغوط', 'Got it ✓ I told your manager you’re swamped'],
      got_it: ['وصلت 👍 عرفوا إنك شفتها. لما تخلص قل لي هنا.', 'Got it 👍 They know you’ve seen it. Tell me here when it’s done.'],
    };
    const s = said[String(data)] ?? said[reply] ?? ['تمام 👍', 'OK 👍'];
    await say(ar ? s[0] : s[1]);
  }

  /** a found task of ANY of this number's seats (owner, 11 Nov: the card opened, but its buttons only looked at the seat
   *  WhatsApp picked and said «ما لقيت هالمهمة»): the item, the suggestion, and the seat it belongs to */
  async function foundTask(itemId: string, idx: number) {
    const seats = (people ?? []).map((p) => p.id);
    const { data: row } = await admin.from('incoming_items').select('*').eq('id', itemId).in('owner_id', seats.length ? seats : [me.id]).maybeSingle();
    const item = row as Item | null;
    const s = item?.suggestions[idx];
    return item && s ? { item, s, seat: item.owner_id } : null;
  }
  function notFound() {
    return say(ar ? 'ما لقيت هالمهمة 🤔 شيّك عليها في منتج ← أدواتك' : 'I couldn’t find that task 🤔 Check Muntej → Your tools');
  }
  function handled(s: { state: string; title: string }) {
    return say(ar ? `سبق وتعاملنا معها ✓ (${s.state === 'accepted' ? 'معتمدة' : 'متجاهلة'})\n📝 ${s.title}` : `Already handled ✓ (${s.state})\n📝 ${s.title}`);
  }

  /** how many found tasks still wait in the list I sent (or, without one, at all) */
  async function toolsLeft() {
    const refs = await toolList();
    if (!refs) return (await needsYouCards(admin, me.id, ar)).filter((c) => c.kind === 'tool').length;
    const cards = await toolCardsFor(admin, [...new Set(refs.map((r) => r.item))], ar);
    return refs.filter((r) => cards.some((c) => c.ref?.item === r.item && c.ref?.index === r.index)).length;
  }
  /** what really happened, then «↩️ تراجع» and «📋 الباقي (n)» (owner, 11 Nov: every tap was final, and the next task
   *  meant scrolling back up) */
  async function afterTool(text: string, itemId: string, idx: number) {
    const left = await toolsLeft();
    await waButtons(from, rtl(text), [
      { id: `tz:${itemId}:${idx}`, title: ar ? '↩️ تراجع' : '↩️ Undo' },
      ...(left > 0 ? [{ id: 'tl:0', title: ar ? `📋 الباقي (${left})` : `📋 The rest (${left})` }] : []),
    ]);
  }

  /** «✅ اعتمدها لي» / «✅ لـ فيصل» / «✖️ مو مهمة» under a found task: same as in the app (Your tools) */
  async function suggestion(verb: 'ok' | 'no', itemId: string, idx: number) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    const { item, s, seat } = f;
    if (s.state !== 'new') return void (await handled(s));
    if (verb === 'no') {
      s.state = 'ignored';
      await saveItem(admin, item);
      return void (await afterTool(ar ? `تجاهلتها 👍\n📝 ${s.title}` : `Ignored 👍\n📝 ${s.title}`, itemId, idx));
    }
    // the button said «اعتمدها لي» when nobody was named: it's yours
    if (!s.owner_id) s.owner_id = seat;
    await approveFound(item, s, seat, itemId, idx);
  }
  async function approveFound(item: Item, s: Item['suggestions'][number], seat: string, itemId: string, idx: number) {
    // someone this seat may not give work to (above them, another team): their manager gets it as a request
    if (s.owner_id && s.owner_id !== seat) {
      const allowed = await assignableIds(admin, seat);
      const asksOn = (await admin.rpc('feature_on_for', { p_key: 'ask_up_requests', p_profile: seat })).data === true;
      if (asksOn && !allowed.includes(s.owner_id) && (await requestFromManager(admin, seat, item, s, idx).catch(() => false))) {
        await saveItem(admin, item);
        const { data: mgr } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', s.request_to ?? '').maybeSingle();
        const name = mgr ? personName(mgr as { full_name: string; full_name_ar: string | null }).split(' ')[0] : ar ? 'مديرك' : 'your manager';
        return void (await say(
          ar ? `«${s.title}» ما تقدر تعطيها لهم مباشرة، فأرسلتها لـ${name} يقرر 📨 وأقول لك وش قال.` : `You can’t give "${s.title}" to them directly, so I sent it to ${name} to decide 📨 I’ll tell you the answer.`,
        ));
      }
    }
    try {
      s.task_id = await createFromSuggestion(admin, seat, item, s, creator(seat));
    } catch (e) {
      console.error('whatsapp approve found', (e as Error).message);
      return void (await say(ar ? 'ما قدرت أضيفها الحين 😕 جرّب من منتج ← أدواتك' : 'I couldn’t add it right now 😕 Try in Muntej → Your tools'));
    }
    s.state = 'accepted';
    await saveItem(admin, item);
    const who = s.owner_id && s.owner_id !== seat ? await nameOf(s.owner_id) : null;
    await afterTool(
      ar
        ? who ? `تم ✅ «${s.title}» وصلت لـ${who.split(' ')[0]}، وأتابع معه لين يخلص 💪` : `تم ✅ «${s.title}» عندك، وأذكّرك قبل الموعد ⏰`
        : who ? `Done ✅ "${s.title}" went to ${who.split(' ')[0]}; I’ll follow up until it’s done 💪` : `Done ✅ "${s.title}" is yours; I’ll remind you before it’s due ⏰`,
      itemId,
      idx,
    );
  }

  /** who this seat may give work to, by the app's own rule (assignable_for = can_assign_to; reviewer, 11 Nov: never the
   *  whole company), invited people too, the seat itself left out */
  async function teamOf(seat: string) {
    const allowed = (await assignableIds(admin, seat)).filter((x) => x !== seat);
    if (!allowed.length) return [];
    const { data } = await admin.from('profiles').select('id, full_name, full_name_ar, title').in('id', allowed).order('full_name');
    return (data ?? []) as { id: string; full_name: string; full_name_ar: string | null; title: string | null }[];
  }
  // a function, not a const: taps can run before this line of handle() (QA, 11 Nov: «Cannot access before initialization»)
  function personName(p: { full_name: string; full_name_ar: string | null }) {
    return (ar && p.full_name_ar) || p.full_name;
  }

  /** «👤 لغيري»: pick who does it */
  async function giveList(itemId: string, idx: number) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    if (f.s.state !== 'new') return void (await handled(f.s));
    const team = await teamOf(f.seat);
    const sorted = [...team.filter((p) => p.id === f.s.owner_id), ...team.filter((p) => p.id !== f.s.owner_id)].slice(0, 9);
    const rows: WaRow[] = [
      ...sorted.map((p) => ({ id: `tw:${itemId}:${idx}:${p.id}`, title: personName(p).slice(0, 24), description: (p.title ?? '').slice(0, 72) || undefined })),
      { id: `tn:${itemId}:${idx}`, title: ar ? '✍️ اكتب اسمه' : '✍️ Type a name' },
    ];
    await waList(from, rtl(ar ? `مين يسوي «${f.s.title}»؟` : `Who should do "${f.s.title}"?`), ar ? '👤 اختر' : '👤 Pick', rows);
  }
  async function giveTo(itemId: string, idx: number, personId: string) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    if (f.s.state !== 'new') return void (await handled(f.s));
    const team = await teamOf(f.seat);
    if (!team.some((p) => p.id === personId)) return void (await say(ar ? 'ما لقيت هالشخص في فريقك 🤔' : 'I couldn’t find that person in your team 🤔'));
    f.s.owner_id = personId;
    f.s.outside = false;
    await approveFound(f.item, f.s, f.seat, itemId, idx);
  }

  /** «⋯ خيارات»: everything else to do with it */
  async function toolOptions(itemId: string, idx: number) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    if (f.s.state !== 'new') return void (await handled(f.s));
    const rows: WaRow[] = [
      { id: `no:${itemId}:${idx}`, title: ar ? '✖️ مو مهمة، تجاهلها' : '✖️ Not a task, ignore' },
      { id: `td:${itemId}:${idx}`, title: ar ? '✔️ خلصتها قبل' : '✔️ Already done' },
      { id: `tt:${itemId}:${idx}`, title: ar ? '⏰ غيّر الموعد' : '⏰ Change the date' },
      { id: `tf:${itemId}:${idx}`, title: ar ? '📄 الرسالة كاملة' : '📄 The full message' },
    ];
    await waList(from, rtl(ar ? `وش تبي تسوي بـ«${f.s.title}»؟` : `What should I do with "${f.s.title}"?`), ar ? '⋯ خيارات' : '⋯ More', rows);
  }
  /** «✔️ خلصتها قبل»: on the record as done, nothing to follow up */
  async function toolDone(itemId: string, idx: number) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    if (f.s.state !== 'new') return void (await handled(f.s));
    let status = '';
    try {
      // closed the normal way, as THIS seat (who may close it; a review when it goes to their manager): never the seat
      // the person last opened in the app (reviewer, 11 Nov)
      status = await doneBefore(admin, f.seat, f.item, f.s, creator(f.seat), async (taskId) => {
        const { data, error } = await admin.rpc('set_task_status_as', { p_task: taskId, p_status: 'done', p_actor: f.seat });
        if (error) throw new Error(error.message);
        return String(data ?? 'done');
      });
    } catch (e) {
      console.error('whatsapp done before', (e as Error).message);
      return void (await say(ar ? 'ما قدرت أسجّلها الحين 😕 جرّب من منتج ← أدواتك' : 'I couldn’t save it right now 😕 Try in Muntej → Your tools'));
    }
    await saveItem(admin, f.item);
    await afterTool(
      status === 'submitted'
        ? ar ? `تمام ✔️ «${f.s.title}» سجّلتها خلصت، وراحت لمديرك يعتمدها` : `OK ✔️ "${f.s.title}" is marked done and went to your manager to approve`
        : ar ? `تمام ✔️ سجّلت «${f.s.title}» إنها خلصت قبل` : `OK ✔️ "${f.s.title}" is on the record as already done`,
      itemId,
      idx,
    );
  }
  /** «⏰ غيّر الموعد»: a quick date, or one typed in their words */
  async function toolDueChoices(itemId: string, idx: number, again = false) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    if (f.s.state !== 'new') return void (await handled(f.s));
    const labels = { tomorrow: ar ? 'بكرة' : 'Tomorrow', in3: ar ? 'بعد 3 أيام' : 'In 3 days', sunday: ar ? 'الأحد الجاي' : 'Next Sunday', week: ar ? 'بعد أسبوع' : 'In a week' };
    const rows: WaRow[] = [
      ...quickDates().map((d) => ({ id: `tu:${itemId}:${idx}:${Math.floor(Date.parse(d.at) / 1000)}`, title: labels[d.key], description: whenText(d.at, ar) })),
      { id: `tv:${itemId}:${idx}`, title: ar ? '✍️ اكتب التاريخ' : '✍️ Type the date' },
    ];
    await waList(
      from,
      rtl(again ? (ar ? 'ما فهمت التاريخ 🤔 اختر واحد، أو اكتبه بطريقة ثانية (مثل: الخميس الساعة 3)' : 'I didn’t get the date 🤔 Pick one, or write it another way (e.g. Thursday at 3)') : ar ? `متى تبي «${f.s.title}»؟` : `When is "${f.s.title}" due?`),
      ar ? '⏰ اختر' : '⏰ Pick',
      rows,
    );
  }
  async function toolSetDue(itemId: string, idx: number, iso: string) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    if (f.s.state !== 'new') return void (await handled(f.s));
    f.s.due_at = iso;
    await saveItem(admin, f.item);
    await say(ar ? `✓ الموعد صار ${whenText(iso, ar)}` : `✓ Now due ${whenText(iso, ar)}`);
    await toolRow(itemId, idx);
  }
  /** «📄 الرسالة كاملة»: what they wrote, with the same three buttons under it */
  async function toolFull(itemId: string, idx: number) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    if (f.s.state !== 'new') return void (await handled(f.s));
    const head = [f.item.sender, f.item.subject].filter(Boolean).join(' · ');
    const body = f.item.body.replace(/\n{3,}/g, '\n\n').trim();
    await waButtons(from, rtl(`📄 ${head ? `*${head.slice(0, 120)}*\n` : ''}${body.length > 880 ? `${body.slice(0, 879)}…` : body}`), toolButtons(f.item, idx, f.s, ar));
  }
  /** «↩️ تراجع»: ignored → back in the list; approved or done → the task is cancelled the normal way (who got it is told) */
  async function toolUndo(itemId: string, idx: number) {
    const f = await foundTask(itemId, idx);
    if (!f) return void (await notFound());
    const { item, s, seat } = f;
    if (s.state === 'new') return void (await say(ar ? 'هي في قائمتك للحين 👍' : 'It’s still in your list 👍'));
    if (s.state === 'accepted' && s.task_id) {
      // only what this tap did, in the last 5 minutes, untouched since (undo_found_core; reviewer, 11 Nov): the doer is
      // told the normal way; anything else stays as it is
      const { error } = await admin.rpc('undo_found_core', { p_task: s.task_id, p_actor: seat });
      if (error) {
        console.error('whatsapp tool undo', error.message);
        return void (await say(
          /moved_on/.test(error.message)
            ? ar ? `«${s.title}» مشت من بعدها، ما أقدر أتراجع عنها 🙏 لو تبي تلغيها: من صفحة المهمة` : `"${s.title}" has moved on since, so I can’t undo it 🙏 To cancel it, use the task page`
            : ar ? 'ما قدرت أتراجع عنها الحين 😕 جرّب من منتج' : 'I couldn’t undo it right now 😕 Try in Muntej',
        ));
      }
    } else if (s.state !== 'ignored') return void (await handled(s));
    s.state = 'new';
    s.task_id = null;
    s.done_before = false;
    await saveItem(admin, item);
    await say(ar ? `رجعت ↩️ «${s.title}» في قائمتك` : `Back ↩️ "${s.title}" is in your list again`);
    await toolRow(itemId, idx);
  }

  function creator(actor: string = me.id): Creator {
    return async (p) => {
      const { data, error } = await admin.rpc('create_task_as', { p, actor });
      if (error) throw new Error(error.message);
      return data as string;
    };
  }

  async function nameOf(id: string) {
    const { data: p } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', id).maybeSingle();
    return p ? (ar && p.full_name_ar) || p.full_name : null;
  }

  /** a forwarded message: the reader finds the tasks in it and each waits for Approve / Ignore */
  async function ingestForwarded(text: string) {
    const { data: team } = await admin
      .from('profiles')
      .select('id, full_name, full_name_ar, title, skills')
      .eq('account_id', me.account_id)
      .eq('status', 'active')
      .eq('hidden', false);
    const label = (id: string | null) => {
      const p = (team ?? []).find((x) => x.id === id);
      return p ? (p.id === me.id ? (ar ? 'أنت' : 'You') : (ar && p.full_name_ar) || p.full_name) : null;
    };
    const ids = (team ?? []).map((p) => p.id as string);
    const { data: open } = await admin
      .from('tasks')
      .select('id, title, owner_id')
      .in('status', OPEN)
      .in('owner_id', ids.length ? ids : [me.id]);
    // their last forwarded request from the past 30 minutes that still waits: this message may only change it
    const { data: prev } = await admin
      .from('incoming_items')
      .select('*')
      .eq('owner_id', me.id)
      .eq('source', 'whatsapp')
      .eq('status', 'new')
      .gte('received_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .order('received_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const earlier = prev as Item | null;
    const earlierOpen = (earlier?.suggestions ?? []).filter((s) => s.state === 'new');
    const item = await ingestMessage(admin, {
      delegating: true,
      earlier: earlier && earlierOpen.length ? { text: earlier.body, tasks: earlierOpen.map((s) => ({ title: s.title, owner_id: s.owner_id, due_at: s.due_at })) } : null,
      profileId: me.id,
      text,
      source: 'whatsapp',
      externalId: `wa:${m.id}`,
      sender: me.full_name,
      receivedAt: m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : null,
      team: team ?? [],
      open: open ?? [],
      create: creator(),
      confirmFirst: true,
    });
    if (item.duplicate_message) return;
    const n = item.suggestions.length;
    const amended = !!earlier && earlierOpen.length > 0 && item.suggestions.some((s) => s.amends_earlier);
    if (amended) {
      for (const s of earlier!.suggestions) if (s.state === 'new') s.state = 'ignored';
      await saveItem(admin, earlier!);
    }
    const PROOF: Record<string, [string, string]> = { file: ['ملف', 'a file'], image: ['صورة', 'a photo'], link: ['رابط', 'a link'], any: ['أي إثبات', 'any proof'] };
    const card = (s: (typeof item.suggestions)[number]) => {
      const proof = PROOF[s.proof_required ?? 'none'];
      return [
        `📝 *${s.title}*`,
        `👤 ${ar ? 'لـ' : 'For'}: ${label(s.owner_id) ?? (ar ? 'ما حددت أحد، اختره من منتج' : 'Nobody yet, pick them in Muntej')}`,
        `⏰ ${ar ? 'الموعد' : 'Due'}: ${s.due_at ? whenText(s.due_at, ar) : ar ? 'بدون موعد' : 'No deadline'}`,
        ...(proof ? [`📎 ${ar ? 'يرسل لك' : 'Sends you'}: ${ar ? proof[0] : proof[1]}`] : []),
      ].join('\n');
    };
    const count = ar ? (n === 1 ? 'مهمة جديدة' : n === 2 ? 'مهمتين' : `${n} مهام`) : `${n} new task${n > 1 ? 's' : ''}`;
    if (!n) return void (await say(ar ? 'قريتها ✓ بس ما لقيت فيها مهمة 🤔' : 'Got it ✓ but I didn’t find a task in it 🤔'));
    const head = amended ? (ar ? 'تمام ✏️ عدّلتها، هذي النسخة الجديدة' : 'Done ✏️ I updated it, here’s the new version') : ar ? `تمام ✅ لقيت ${count}` : `Done ✅ I found ${count}`;
    if (n > 1) await say(ar ? `${head}، كل وحدة تحتها أزرارها 👇` : `${head}, each with its own buttons 👇`);
    for (const [i, s] of item.suggestions.entries())
      await waButtons(
        from,
        rtl(n === 1 ? `${head}:\n\n${card(s)}` : card(s)),
        [
          { id: `ok:${item.id}:${i}`, title: ar ? '✅ اعتمد' : '✅ Approve' },
          { id: `no:${item.id}:${i}`, title: ar ? '✖️ تجاهل' : '✖️ Ignore' },
        ],
        ar ? 'وأنا أتابع الباقي 💪' : 'I’ll handle the rest 💪',
      );
  }
}

function helpText(ar: boolean) {
  return ar
    ? [
        'أنا سريع 👋 كلّمني هنا مثل التطبيق بالضبط، بالكتابة أو بالصوت:',
        '• «وش المتأخر؟» أو «كيف فريقي اليوم؟»',
        '• «خل فيصل يسلّم التقرير بكرة الساعة ٣»',
        '• «أجّل مهمة العرض لبكرة» أو «حوّلها لنورة»',
        '• «وش يحتاجني» للقرارات والمراجعات',
        '• «تقرير» وأرسل لك تقريرك الحين',
        '• حوّل لي رسالة أحد، وأطلع لك المهام اللي فيها',
        '',
        'وأرسل لك ٣ تقارير باليوم: الصبح ☀️ الظهر 🌤️ وآخر الدوام 🌙',
      ].join('\n')
    : [
        'I’m Saree3 👋 Talk to me here just like in the app, by text or voice:',
        '• "What’s late?" or "How’s my team today?"',
        '• "Have Faisal hand in the report tomorrow at 3"',
        '• "Move the deck task to tomorrow" or "Give it to Noura"',
        '• "What needs me" for decisions and reviews',
        '• "Report" and I send your report now',
        '• Forward me someone’s message and I’ll pull out the tasks',
        '',
        'You also get 3 reports a day: morning ☀️ midday 🌤️ and end of day 🌙',
      ].join('\n');
}

/** a WhatsApp voice note → text (Meta media download, then the same speech model as the app) */
async function transcribe(mediaId: string, ar: boolean): Promise<string> {
  const token = Deno.env.get('WHATSAPP_TOKEN') ?? '';
  const meta = await fetch(`${GRAPH}/${mediaId}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!meta.ok) throw new Error(`media ${meta.status}`);
  const { url, mime_type } = (await meta.json()) as { url: string; mime_type?: string };
  const audio = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!audio.ok) throw new Error(`media download ${audio.status}`);
  const form = new FormData();
  form.append('file', new File([await audio.arrayBuffer()], 'voice.ogg', { type: mime_type ?? 'audio/ogg' }));
  form.append('model', Deno.env.get('STT_MODEL') ?? 'gpt-4o-transcribe');
  if (ar) form.append('language', 'ar');
  form.append('prompt', 'Saudi dialect. A work voice note about tasks.');
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('OPENAI_API_KEY') ?? ''}` },
    body: form,
  });
  if (!res.ok) throw new Error(`stt ${res.status}`);
  return (((await res.json()) as { text?: string }).text ?? '').trim();
}
