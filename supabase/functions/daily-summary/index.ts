// daily-summary — three reports a day for every person (push · email · WhatsApp), owner's request (26 Oct):
//   ☀️ morning (08:00)   the day ahead: risks, what needs you, your tasks, what I handled since yesterday, wins yesterday
//   🌤️ midday (13:00)    what's done so far today, new risks, what still needs you
//   🌙 end of day (17:30) today's wins, what's still open or late, what still needs you before tomorrow
// Each has its own rule in Alerts (daily_summary / midday_report / evening_report: on/off, time, channels). No report
// on Friday/Saturday (Saudi weekend), and midday / end of day are skipped when there's nothing worth saying.
// WhatsApp: inside the 24 h window one short message (counts + up to 3 things that need you, with a "What needs me"
// button for the cards); outside it the approved "report" template (counts + a "Show me" button). Email has it all.
//
// Called every 15 minutes by pg_cron (x-cron-secret), or by a signed-in user with {"test": true, kind?, only?} to get
// theirs now ("Send me today's summary", or "report" on WhatsApp with only: 'whatsapp').
// Email goes through Resend (RESEND_API_KEY, RESEND_FROM).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { titleIn } from '../_shared/task-text.ts';
import { HttpError, getCaller, json, serve } from '../_shared/http.ts';
import { adminClient, companyTags, sendPush } from '../_shared/push.ts';
import { loadPrefs, type Prefs } from '../_shared/notify.ts';
import { inWindow, REPORT_TEMPLATE, rtl, waButtons, waConfigured, waTemplate } from '../_shared/wa.ts';
import { needsYouCards, needsYouList, waProfileFor } from '../_shared/wa-actions.ts';
import { escalationDecisionIds } from '../_shared/escalation.ts';
import { arTasks } from '../_shared/late-now.ts';
import { phCapture } from '../_shared/posthog.ts';

type Lang = 'en' | 'ar';
type Kind = 'daily' | 'midday' | 'evening';
type Person = {
  id: string;
  full_name: string;
  full_name_ar: string | null;
  role: string;
  manager_id: string | null;
  status: string;
  locale: string;
  email: string | null;
  phone: string | null;
  whatsapp_connected: boolean | null;
  wa_last_inbound_at: string | null;
  weekly_capacity_hours: number | null;
};
type Task = {
  translations?: Record<string, { title?: string }> | null;
  id: string;
  title: string;
  owner_id: string | null;
  assigner_id: string | null;
  status: string;
  due_at: string | null;
  closed_at: string | null;
  estimate_hours: number | null;
};
type Rule = { enabled?: boolean; channels?: string[]; time?: string };
type Section = { key: 'risks' | 'wins' | 'needs' | 'support' | 'yours' | 'handled' | 'waiting' | 'new' | 'since' | 'unreached' | 'owner' | 'evidence' | 'escalation'; title: string; items: string[] };
type Summary = {
  subject: string;
  hello: string;
  headline: string;
  sections: Section[];
  short: string;
  /** for the WhatsApp template: the push's own line, so both channels show the same numbers (set in sendOne) */
  counts?: string;
  /** the company, when the person has seats in two ("T2") */
  company?: string;
};

const PERSON_COLS =
  'id, full_name, full_name_ar, role, manager_id, status, locale, email, phone, whatsapp_connected, wa_last_inbound_at, weekly_capacity_hours';
const OPEN = ['assigned', 'in_progress', 'blocked', 'returned'];
const RIYADH_MS = 3 * 3_600_000;
const DAY = 86_400_000;
const KINDS: Kind[] = ['daily', 'midday', 'evening'];
const RULE_KEY: Record<Kind, string> = { daily: 'daily_summary', midday: 'midday_report', evening: 'evening_report' };
const DEFAULT_RULE: Record<Kind, Required<Rule>> = {
  daily: { enabled: true, channels: ['push', 'email'], time: '08:00' },
  midday: { enabled: true, channels: ['push', 'whatsapp'], time: '13:00' },
  evening: { enabled: true, channels: ['push', 'whatsapp'], time: '17:30' },
};
/** a missed run still sends within this window after the chosen time, never later */
const WINDOW_MS: Record<Kind, number> = { daily: 2 * 3_600_000, midday: 3_600_000, evening: 3_600_000 };

// ─── words ────────────────────────────────────────────────────────────────────

const W = {
  en: {
    subject_daily: 'Your morning · {date}',
    subject_midday: 'Your midday check · {date}',
    subject_evening: 'Your day’s wrap-up · {date}',
    hello_daily: 'Good morning {name} ☀️',
    hello_midday: 'Hi {name} 🌤️ halfway through the day',
    hello_evening: 'Good evening {name} 🌙',
    pulse_daily: '{working} in progress · {late} late · {done} done yesterday',
    pulse_midday: '{done} done so far today · {late} late · {needs} need you',
    pulse_evening: '{done} done today · {open} still open · {late} late',
    emp_daily: '{today} due today · {late} late · {back} sent back',
    emp_midday: '{done} done so far · {today} still due today · {late} late',
    emp_evening: '{done} done today · {late} late · {tomorrow} due tomorrow',
    risks: '⚠️ Risks',
    wins: '✅ Achievements',
    needs: '📌 Needs you',
    support: '🤝 Needs your support',
    yours: '📝 Your tasks',
    teamNeeds: '📌 Your team needs you',
    yoursOwn: '📝 Your own tasks',
    handled: '🤖 I handled it for you',
    waiting: '⏳ Waiting for review',
    handledMoved: 'moved {n} of your late tasks to the next working day',
    handledNudged: 'sent {n} follow-ups to your team',
    decision: 'Decision: {title}',
    review: '{name} finished "{title}" · waiting for your review',
    tools: '{n} tasks from your tools waiting for your OK',
    notReached: '{n} tasks you gave haven’t reached their person (no notifications, no WhatsApp): open one and send them a link',
    unreached: '📭 Didn’t reach anyone',
    late: '"{title}" · {name} · was due {when}',
    lateDone: '"{title}" · {name} · was due {when}, but it looks done ({where}, {day}). Close it?',
    blocked: '"{title}" · {name} · stuck, needs help',
    dueToday: '"{title}" · {name} · due today, not started',
    won: '"{title}" · {name}',
    wonMine: '"{title}"',
    due: '"{title}" · due {when}',
    lateMine: '"{title}" · late since {when}',
    back: '"{title}" · sent back for changes',
    waitingN: '{n} finished, waiting for review',
    winsWeek: '{n} done this week. Keep going! 💪',
    supLate: '{n} late',
    supBlocked: '{n} blocked',
    supBack: '{n} sent back',
    supOver: 'booked {n}% this week',
    more: '+{n} more in the app',
    open: 'Open the Muntej app to act on these.',
    footer: 'Sent by Muntej at the time you chose in Alerts.',
    label_daily: '☀️ Morning report',
    label_midday: '🌤️ Midday report',
    label_evening: '🌙 End-of-day report',
    logSummary: 'Sent your {label} ({via})',
    logReason: '{label} at {time}, as set in Alerts',
    newFor: '✨ New for you',
    allClear: 'All {n} tasks are moving. Nothing needs you today, enjoy your coffee ☕',
    since: '🔔 Since yesterday',
    sinceN: '{n} small updates in the app, whenever you like',
    below: 'What needs you, with buttons 👇',
  },
  ar: {
    subject_daily: 'صباحك · {date}',
    subject_midday: 'نص يومك · {date}',
    subject_evening: 'حصيلة يومك · {date}',
    hello_daily: 'صباح الخير يا {name} ☀️',
    hello_midday: 'هلا {name} 🌤️ وصلنا نص اليوم',
    hello_evening: 'مساء الخير يا {name} 🌙',
    pulse_daily: '{working} شغالين عليها · {late} متأخرة · {done} خلصت أمس',
    pulse_midday: '{done} خلصت لين الحين · {late} متأخرة · {needs} تحتاجك',
    pulse_evening: '{done} خلصت اليوم · {open} باقية · {late} متأخرة',
    emp_daily: '{today} مطلوبة اليوم · {late} متأخرة · {back} راجعة للتعديل',
    emp_midday: '{done} خلصتها لين الحين · {today} باقية اليوم · {late} متأخرة',
    emp_evening: '{done} خلصتها اليوم · {late} متأخرة · {tomorrow} مطلوبة بكرة',
    risks: '⚠️ المخاطر',
    wins: '✅ الإنجازات',
    needs: '📌 يحتاجك',
    support: '🤝 يحتاجون دعمك',
    yours: '📝 مهامك',
    teamNeeds: '📌 فريقك يحتاجك',
    yoursOwn: '📝 مهامك أنت',
    handled: '🤖 تكفّلت فيها عنك',
    waiting: '⏳ تنتظر المراجعة',
    handledMoved: 'أجّلت {n} من مهامك المتأخرة ليوم العمل الجاي',
    handledNudged: 'تابعت فريقك {n} مرات',
    decision: 'قرار: {title}',
    review: '{name} خلّص «{title}» · تنتظر مراجعتك',
    tools: '{n} مهام من أدواتك تنتظر موافقتك',
    notReached: '{n} مهام عطيتها ما وصلت لأصحابها (ما عندهم تنبيهات ولا واتساب): افتح وحدة وأرسل لهم رابط',
    unreached: '📭 ما وصلت لأحد',
    late: '«{title}» · {name} · كانت {when}',
    lateDone: '«{title}» · {name} · كانت {when}، بس يبان إنها خلصت ({where}، {day}). نقفّلها؟',
    blocked: '«{title}» · {name} · واقفة ويحتاج مساعدة',
    dueToday: '«{title}» · {name} · مطلوبة اليوم وما بدأ فيها',
    won: '«{title}» · {name}',
    wonMine: '«{title}»',
    due: '«{title}» · مطلوبة {when}',
    lateMine: '«{title}» · متأخرة من {when}',
    back: '«{title}» · راجعة للتعديل',
    waitingN: '{n} خلصتها وتنتظر المراجعة',
    winsWeek: 'خلّصت {n} هالأسبوع. يا حلوك 💪',
    supLate: '{n} متأخرة',
    supBlocked: '{n} واقفة',
    supBack: '{n} راجعة للتعديل',
    supOver: 'محجوز {n}٪ هالأسبوع',
    more: '+{n} زيادة في التطبيق',
    open: 'افتح منتج وخلّصها بضغطة.',
    footer: 'أرسلتها لك بالوقت اللي اخترته. تقدر تغيّره من التنبيهات.',
    label_daily: '☀️ تقرير الصباح',
    label_midday: '🌤️ تقرير الظهر',
    label_evening: '🌙 تقرير آخر اليوم',
    logSummary: 'أرسل {label} ({via})',
    logReason: '{label} الساعة {time} حسب إعدادات التنبيهات',
    newFor: '✨ جديد لك',
    allClear: 'كل المهام ماشية ({n}). ما فيه شي يحتاجك اليوم، روح اشرب قهوتك ☕',
    since: '🔔 من أمس',
    sinceN: '{n} تحديثات صغيرة في التطبيق، على راحتك',
    below: 'اللي يحتاجك، وتحت كل وحدة أزرارها 👇',
  },
} as const;

type Key = keyof (typeof W)['en'];
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
const say = (lang: Lang, key: Key, v: Record<string, string | number> = {}) => fill(W[lang][key], v);

/** the push's numbers on their own line, clearly apart: "10 done today  |  0 late  |  4 need you" */
const pushLine = (short: string) => short.replace(/ · /g, '  |  ');
// 0-9 in both languages (owner, 26 Oct: Arabic-Indic digits next to the · separators were unclear, ٠ looked like a dot)
const num = (n: number, _lang: Lang) => n.toLocaleString('en-US');
const firstName = (p: Person | undefined, lang: Lang) => ((lang === 'ar' && p?.full_name_ar) || p?.full_name || '').split(' ')[0];
const when = (iso: string, lang: Lang) =>
  new Date(iso).toLocaleDateString(lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { timeZone: 'Asia/Riyadh', weekday: 'short', day: 'numeric', month: 'short' });

// ─── time (Riyadh, UTC+3, no DST) ─────────────────────────────────────────────

const riyadh = (d: Date) => new Date(d.getTime() + RIYADH_MS); // read with getUTC*
const riyadhDay = (d: Date) => riyadh(d).toISOString().slice(0, 10);
const riyadhMidnightUtc = (d: Date) => Date.parse(`${riyadhDay(d)}T00:00:00Z`) - RIYADH_MS;
function chosenTimeUtc(d: Date, hhmm: string) {
  const [h, m] = hhmm.split(':').map((x) => Number(x) || 0);
  return riyadhMidnightUtc(d) + (h * 60 + m) * 60_000;
}
/** the report that fits the time of day ("report" on WhatsApp) */
function kindNow(d: Date): Kind {
  const h = riyadh(d).getUTCHours();
  return h < 11 ? 'daily' : h < 15 ? 'midday' : 'evening';
}

// ─── building the reports ─────────────────────────────────────────────────────

type World = {
  people: Map<string, Person>;
  tasks: Task[];
  decisions: { manager_id: string; title: string; title_ar: string | null }[];
  reviews: { task_id: string; reviewer_id: string | null }[];
  /** suggestions found in each person's tools still waiting for their OK */
  toolsWaiting: Map<string, number>;
  /** late tasks Muntej found proof of being done (the open note: where and when — owner, 10 Dec 2026) */
  looksDone: Map<string, { where_en: string; where_ar: string; day_en: string; day_ar: string }>;
  /** who the late card's proof is on for (features.late_card_close, as feature_on_for): null = everyone */
  lateCardOn: Set<string> | null;
  /** what Saree3 did quietly in the last day (quiet Saree3: it shows here instead of as pushes) */
  quiet: { movedFor: Map<string, number>; nudgedFor: Map<string, number> };
  /** open tasks each person gave that their doer hasn't opened and can't be reached (no push, no WhatsApp) */
  notReached: Map<string, number>;
};

const top = (items: string[], lang: Lang, max = 3) =>
  items.length > max ? [...items.slice(0, max), say(lang, 'more', { n: num(items.length - max, lang) })] : items;

/** the time span whose finished work counts as "achievements" */
function winsSpan(kind: Kind, now: Date): [number, number] {
  const today = riyadhMidnightUtc(now);
  return kind === 'daily' ? [today - DAY, today] : [today, now.getTime() + 1];
}

/** needsCount: how many things «وش يحتاجني» lists for them right now (the same cards), so the report and WhatsApp
 *  never disagree (owner, 10 Nov: «1 تحتاجك» in the report, «فيه 23 شي يحتاجك» a tap later) */
function managerReport(me: Person, w: World, now: Date, lang: Lang, kind: Kind, needsCount?: number): Summary | null {
  const reports = [...w.people.values()].filter((p) => p.manager_id === me.id && p.status === 'active');
  const reportIds = new Set(reports.map((p) => p.id));
  const name = (id: string | null) => firstName(id ? w.people.get(id) : undefined, lang) || '…';
  const t = now.getTime();
  const endToday = riyadhMidnightUtc(now) + DAY;
  // the app's rule (isLateOpen): sent in for review is not late, it waits for the reviewer
  const isLate = (x: Task) => OPEN.includes(x.status) && x.status !== 'submitted' && !!x.due_at && Date.parse(x.due_at) < t;
  const team = w.tasks.filter((x) => x.owner_id !== me.id && ((x.owner_id && reportIds.has(x.owner_id)) || x.assigner_id === me.id));
  const late = team.filter(isLate).sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!));
  const blocked = team.filter((x) => x.status === 'blocked' && !isLate(x));
  const notStarted = team.filter((x) => (x.status === 'assigned' || x.status === 'returned') && x.due_at && Date.parse(x.due_at) >= t && Date.parse(x.due_at) < endToday);
  const working = team.filter((x) => OPEN.includes(x.status) && !isLate(x));
  const [from, to] = winsSpan(kind, now);
  const won = [...team, ...w.tasks.filter((x) => x.owner_id === me.id)].filter(
    (x) => x.status === 'done' && x.closed_at && Date.parse(x.closed_at) >= from && Date.parse(x.closed_at) < to,
  );

  const decisions = w.decisions.filter((d) => d.manager_id === me.id);
  const reviewTaskIds = new Set(w.reviews.filter((r) => r.reviewer_id === me.id).map((r) => r.task_id));
  const reviews = w.tasks.filter((x) => x.status === 'submitted' && (reviewTaskIds.has(x.id) || x.assigner_id === me.id) && x.owner_id !== me.id);
  const tools = w.toolsWaiting.get(me.id) ?? 0;

  // «يبان إنها خلصت» on a late line: testers first until the live release (features.late_card_close, R69)
  const lateOn = w.lateCardOn === null || w.lateCardOn.has(me.id);
  const risks = [
    ...late.map((x) => {
      const ld = lateOn ? w.looksDone.get(x.id) : undefined;
      const ar = lang === 'ar';
      return ld
        ? say(lang, 'lateDone', { title: titleIn(x, lang), name: name(x.owner_id), when: when(x.due_at!, lang), where: ar ? ld.where_ar : ld.where_en, day: ar ? ld.day_ar : ld.day_en }).replace(/[,،] \)/, ')')
        : say(lang, 'late', { title: titleIn(x, lang), name: name(x.owner_id), when: when(x.due_at!, lang) });
    }),
    ...blocked.map((x) => say(lang, 'blocked', { title: titleIn(x, lang), name: name(x.owner_id) })),
    ...notStarted.map((x) => say(lang, 'dueToday', { title: titleIn(x, lang), name: name(x.owner_id) })),
  ];
  const needs = [
    ...decisions.map((d) => say(lang, 'decision', { title: (lang === 'ar' && d.title_ar) || d.title })),
    ...reviews.map((x) => say(lang, 'review', { name: name(x.owner_id), title: titleIn(x, lang) })),
    ...(tools ? [say(lang, 'tools', { n: num(tools, lang) })] : []),
  ];
  const wins = won.map((x) => (x.owner_id === me.id ? say(lang, 'wonMine', { title: titleIn(x, lang) }) : say(lang, 'won', { title: titleIn(x, lang), name: name(x.owner_id) })));

  // people who look stuck (same signals as the Home "Needs your support" block): the morning only
  const weekEnd = riyadhMidnightUtc(now) + 7 * DAY;
  const support =
    kind !== 'daily'
      ? []
      : reports
          .map((p) => {
            const open = w.tasks.filter((x) => x.owner_id === p.id && OPEN.includes(x.status));
            const l = open.filter(isLate).length;
            const b = open.filter((x) => x.status === 'blocked').length;
            const r = open.filter((x) => x.status === 'returned').length;
            const hours = open.filter((x) => x.due_at && Date.parse(x.due_at) < weekEnd).reduce((s, x) => s + (x.estimate_hours ?? 0), 0);
            const pct = Math.round((hours / (p.weekly_capacity_hours && p.weekly_capacity_hours > 0 ? p.weekly_capacity_hours : 40)) * 100);
            const score = l * 3 + b * 2 + r + (pct > 100 ? 2 : 0);
            const why = [
              l && say(lang, 'supLate', { n: num(l, lang) }),
              b && say(lang, 'supBlocked', { n: num(b, lang) }),
              r && say(lang, 'supBack', { n: num(r, lang) }),
              pct > 100 && say(lang, 'supOver', { n: num(pct, lang) }),
            ].filter(Boolean);
            return { score, line: `${firstName(p, lang)}: ${why.join(' · ')}` };
          })
          .filter((s) => s.score > 0)
          .sort((a, b) => b.score - a.score)
          .map((s) => s.line);

  const mine = ownWork(me, w, now, lang, kind);
  const moved = kind === 'daily' ? (w.quiet.movedFor.get(me.id) ?? 0) : 0;
  const nudged = kind === 'daily' ? (w.quiet.nudgedFor.get(me.id) ?? 0) : 0;
  const handled = [
    moved && say(lang, 'handledMoved', { n: num(moved, lang) }),
    nudged && say(lang, 'handledNudged', { n: num(nudged, lang) }),
  ].filter(Boolean) as string[];

  // quiet Saree3: midday / end of day only when there's something worth saying
  // waiting things count as the WhatsApp list counts them (questions too), so a quiet report never hides them (R106)
  const needsNow = needsCount ?? needs.length;
  const unreached = unreachedLine(me, w, lang, kind);
  if (kind !== 'daily' && !risks.length && !needsNow && !wins.length && !mine.length) return null;
  if (kind === 'daily' && !risks.length && !needsNow && !support.length && !mine.length && !working.length && !wins.length && !unreached.length) return null;

  const date = when(now.toISOString(), lang);
  const base = { subject: say(lang, `subject_${kind}`, { date }), hello: say(lang, `hello_${kind}`, { name: firstName(me, lang) }) };
  // nothing needs them in the morning: one line, counted not listed (BRD v1.2 FR-BRF-04)
  if (kind === 'daily' && !risks.length && !needsNow && !support.length && !mine.length && !unreached.length)
    return {
      ...base,
      headline: say(lang, 'allClear', { n: num(working.length, lang) }),
      sections: [
        { key: 'wins' as const, title: say(lang, 'wins'), items: top(wins, lang) },
        { key: 'handled' as const, title: say(lang, 'handled'), items: handled },
      ].filter((s) => s.items.length),
      short: say(lang, 'allClear', { n: num(working.length, lang) }),
    };
  const v = {
    working: num(working.length, lang),
    // the same number as Home's "Late" tile: the team's and your own (owner, 4 Nov: report said 1, Home 2)
    late: num(late.length + w.tasks.filter((x) => x.owner_id === me.id && isLate(x)).length, lang),
    done: num(kind === 'daily' ? wins.length : won.length, lang),
    needs: num(needsCount ?? needs.length, lang),
    open: num(working.length + late.length, lang),
    reviews: num(reviews.length, lang),
    decisions: num(decisions.length, lang),
  };
  return {
    ...base,
    headline: say(lang, `pulse_${kind}`, v),
    sections: (
      [
        // two parts for a manager with work of their own too (owner, 10 Nov): the team's, then theirs
        { key: 'needs', title: say(lang, 'teamNeeds'), items: top(needs, lang, 5) },
        // given tasks that reached nobody (owner, 30 Nov 2026): its own part, outside the «needs you» count
        { key: 'unreached', title: say(lang, 'unreached'), items: unreached },
        { key: 'risks', title: say(lang, 'risks'), items: top(risks, lang, 5) },
        { key: 'wins', title: say(lang, 'wins'), items: top(wins, lang, kind === 'evening' ? 6 : 3) },
        { key: 'support', title: say(lang, 'support'), items: top(support, lang) },
        { key: 'yours', title: say(lang, 'yoursOwn'), items: top(mine, lang) },
        { key: 'handled', title: say(lang, 'handled'), items: handled },
      ] as Section[]
    ).filter((s) => s.items.length),
    // the push and WhatsApp start with the same line and the same numbers (owner, 10 Nov: «0 late» vs «2 late»)
    short: say(lang, `pulse_${kind}`, v),
  };
}

/** The person's own open work worth a mention: late, due today (and tomorrow at the end of the day), sent back. */
function ownWork(me: Person, w: World, now: Date, lang: Lang, kind: Kind): string[] {
  const t = now.getTime();
  const endToday = riyadhMidnightUtc(now) + DAY;
  const until = kind === 'evening' ? endToday + DAY : endToday;
  const mine = w.tasks.filter((x) => x.owner_id === me.id && OPEN.includes(x.status));
  const late = mine.filter((x) => x.status !== 'submitted' && x.due_at && Date.parse(x.due_at) < t).sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!));
  const soon = mine.filter((x) => x.due_at && Date.parse(x.due_at) >= t && Date.parse(x.due_at) < until).sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!));
  const back = mine.filter((x) => x.status === 'returned' && !late.includes(x) && !soon.includes(x));
  return [
    ...late.map((x) => say(lang, 'lateMine', { title: titleIn(x, lang), when: when(x.due_at!, lang) })),
    ...soon.map((x) => say(lang, 'due', { title: titleIn(x, lang), when: when(x.due_at!, lang) })),
    ...back.map((x) => say(lang, 'back', { title: titleIn(x, lang) })),
  ];
}

function employeeReport(me: Person, w: World, now: Date, lang: Lang, kind: Kind): Summary | null {
  const t = now.getTime();
  const endToday = riyadhMidnightUtc(now) + DAY;
  const mine = w.tasks.filter((x) => x.owner_id === me.id);
  const open = mine.filter((x) => OPEN.includes(x.status));
  const late = open.filter((x) => x.due_at && Date.parse(x.due_at) < t).length;
  const today = open.filter((x) => x.due_at && Date.parse(x.due_at) >= t && Date.parse(x.due_at) < endToday).length;
  const tomorrow = open.filter((x) => x.due_at && Date.parse(x.due_at) >= endToday && Date.parse(x.due_at) < endToday + DAY).length;
  const back = open.filter((x) => x.status === 'returned').length;
  const waiting = mine.filter((x) => x.status === 'submitted').length;
  const [from, to] = winsSpan(kind, now);
  const won = mine.filter((x) => (x.status === 'done' || x.status === 'submitted') && x.closed_at && Date.parse(x.closed_at) >= from && Date.parse(x.closed_at) < to);
  const weekStart = riyadhMidnightUtc(now) - riyadh(now).getUTCDay() * DAY; // Sunday
  const week = mine.filter((x) => x.status === 'done' && x.closed_at && Date.parse(x.closed_at) >= weekStart).length + waiting;

  const work = ownWork(me, w, now, lang, kind);
  const wins = won.map((x) => say(lang, 'wonMine', { title: titleIn(x, lang) }));
  const unreached = unreachedLine(me, w, lang, kind);
  if (kind === 'daily' ? !work.length && !waiting && !unreached.length : !work.length && !wins.length) return null;
  const v = { today: num(today, lang), late: num(late, lang), back: num(back, lang), done: num(won.length, lang), tomorrow: num(tomorrow, lang) };
  return {
    subject: say(lang, `subject_${kind}`, { date: when(now.toISOString(), lang) }),
    hello: say(lang, `hello_${kind}`, { name: firstName(me, lang) }),
    headline: say(lang, kind === 'daily' ? 'emp_daily' : kind === 'midday' ? 'emp_midday' : 'emp_evening', v),
    sections: (
      [
        { key: 'yours', title: say(lang, 'yours'), items: top(work, lang, 5) },
        { key: 'wins', title: say(lang, 'wins'), items: kind === 'daily' ? (week ? [say(lang, 'winsWeek', { n: num(week, lang) })] : []) : top(wins, lang, 5) },
        { key: 'waiting', title: say(lang, 'waiting'), items: waiting ? [say(lang, 'waitingN', { n: num(waiting, lang) })] : [] },
        { key: 'unreached', title: say(lang, 'unreached'), items: unreached },
      ] as Section[]
    ).filter((s) => s.items.length),
    short: say(lang, kind === 'daily' ? 'emp_daily' : kind === 'midday' ? 'emp_midday' : 'emp_evening', v),
  };
}

/** the morning line for tasks this person gave that reached nobody (none when the check couldn't run) */
function unreachedLine(me: Person, w: World, lang: Lang, kind: Kind): string[] {
  const n = kind === 'daily' ? (w.notReached.get(me.id) ?? 0) : 0;
  return n ? [say(lang, 'notReached', { n: num(n, lang) })] : [];
}

function isManager(p: Person, w: World) {
  return p.role !== 'employee' || [...w.people.values()].some((x) => x.manager_id === p.id && x.status === 'active');
}

// ─── channels ─────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** the white wordmark, served by the public `brand` function (mail apps need an https image) */
const LOGO_URL = `${Deno.env.get('SUPABASE_URL') ?? ''}/functions/v1/brand?f=wordmark-white`;
/** thin purple → yellow line under the header, like the logo's arrow (solid purple where gradients aren't supported) */
const BRAND_LINE =
  '<tr><td style="height:4px;line-height:4px;font-size:0;background-color:#C13BF0;background-image:linear-gradient(90deg,#5B3BFF,#C13BF0,#FF4FA0,#FF9F1C,#FFD60A)">&nbsp;</td></tr>';

function emailHtml(s: Summary, hello: string, lang: Lang) {
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  const align = lang === 'ar' ? 'right' : 'left';
  const sections = s.sections
    .map(
      (sec) => `
      <tr><td style="padding:18px 24px 4px;font:700 15px Arial,sans-serif;color:#0B1A33;text-align:${align}">${esc(sec.title)}</td></tr>
      <tr><td style="padding:0 24px 4px;text-align:${align}">
        ${sec.items.map((i) => `<div style="font:14px/1.5 Arial,sans-serif;color:#33415C;padding:6px 0;border-bottom:1px solid #EEF2F8">${esc(i)}</div>`).join('')}
      </td></tr>`,
    )
    .join('');
  return `<!doctype html><html dir="${dir}" lang="${lang}"><body style="margin:0;background:#F3F6FB">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F6FB;padding:24px 0"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:18px;overflow:hidden" dir="${dir}">
      <tr><td style="background:#1F6FEB;padding:22px 24px;text-align:${align}">
        <img src="${LOGO_URL}" width="110" height="37" alt="Muntej · منتج" style="display:block;border:0;width:110px;height:auto;font:700 13px Arial,sans-serif;color:#CFE0FF${lang === 'ar' ? ';margin-left:auto' : ''}">
        <div style="font:700 22px Arial,sans-serif;color:#FFFFFF;padding-top:4px">${esc(hello)}</div>
        <div style="font:14px Arial,sans-serif;color:#E6EEFF;padding-top:6px">${esc(s.headline)}</div>
      </td></tr>
      ${BRAND_LINE}
      ${sections}
      <tr><td style="padding:18px 24px 6px;font:700 14px Arial,sans-serif;color:#1F6FEB;text-align:${align}">${esc(say(lang, 'open'))}</td></tr>
      <tr><td style="padding:4px 24px 22px;font:12px Arial,sans-serif;color:#8A97AD;text-align:${align}">${esc(say(lang, 'footer'))}</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

function plainText(s: Summary, hello: string, lang: Lang) {
  return [hello, s.headline, '', ...s.sections.flatMap((sec) => [sec.title, ...sec.items.map((i) => `• ${i}`), '']), say(lang, 'open')].join('\n');
}

async function sendEmail(to: string, subject: string, html: string, text: string): Promise<boolean> {
  const key = Deno.env.get('RESEND_API_KEY');
  if (!key) return false;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: Deno.env.get('RESEND_FROM') ?? 'Muntej <onboarding@resend.dev>', to: [to], subject, html, text }),
  });
  if (!res.ok) console.error('Resend error', res.status, (await res.text()).slice(0, 300));
  return res.ok;
}

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** WhatsApp, short on purpose (owner, 28 Oct: "very big, needs to be smaller"): hello, the counts line, and at most
 *  3 things that need them, one short line each. The full report stays in the email and the app. */
function whatsappText(s: Summary, lang: Lang) {
  const needs = s.sections.find((sec) => sec.key === 'needs') ?? s.sections.find((sec) => sec.key === 'yours');
  const items = (needs?.items ?? []).filter((i) => !i.startsWith('+'));
  const lines = [`*${s.company ? `${s.company} · ` : ''}${s.hello}*`, s.headline];
  if (items.length) {
    lines.push('', `*${needs!.title}*`, ...items.slice(0, 3).map((i) => `• ${clip(i)}`));
    if (items.length > 3) lines.push(say(lang, 'more', { n: num(items.length - 3, lang) }));
  }
  // tasks they gave that reached nobody (owner, 30 Nov 2026): on WhatsApp too, outside the counted items
  const unreached = s.sections.find((sec) => sec.key === 'unreached');
  if (unreached?.items.length) lines.push('', `*${unreached.title}*`, ...unreached.items.map((i) => `• ${i}`));
  return rtl(lang === 'ar', lines.join('\n'));
}

/** inside the 24 h window: one short message with two buttons ("What needs me" brings the cards on demand);
 *  outside it: the approved template */
async function sendWhatsAppReport(me: Person, lang: Lang, s: Summary, kind: Kind): Promise<boolean> {
  if (!me.phone) return false;
  if (!inWindow(me.wa_last_inbound_at))
    return await waTemplate(me.phone, REPORT_TEMPLATE(), lang, [firstName(me, lang), s.counts ?? s.short], `rep:${kind}`);
  // a tap on either button also keeps WhatsApp's 24 h window open for the next report
  const ar = lang === 'ar';
  return await waButtons(me.phone, whatsappText(s, lang), [
    { id: 'act:', title: ar ? '📌 وش يحتاجني' : '📌 What needs me' },
    { id: 'ack:', title: ar ? '✅ تمام' : '✅ OK' },
  ]);
}

// ─── run ──────────────────────────────────────────────────────────────────────

async function loadWorld(admin: SupabaseClient): Promise<World> {
  const since = new Date(Date.now() - 14 * DAY).toISOString();
  const dayAgo = new Date(Date.now() - DAY).toISOString();
  const [peopleRes, tasksRes, decRes, revRes, movedRes, nudgedRes, itemsRes, unseenRes] = await Promise.all([
    // hidden = the super admin's viewing seat in an account: never part of the work
    admin.from('profiles').select(PERSON_COLS).neq('status', 'deleted').eq('hidden', false),
    admin
      .from('tasks')
      .select('id, title, translations, owner_id, assigner_id, status, due_at, closed_at, estimate_hours')
      .or(`status.in.(${[...OPEN, 'submitted'].join(',')}),closed_at.gte.${since}`),
    admin.from('decisions').select('manager_id, title, title_ar').eq('status', 'pending'),
    admin.from('reviews').select('task_id, reviewer_id').is('decision', null),
    admin.from('activity_log').select('subject_id').eq('action', 'due_moved').gte('created_at', dayAgo),
    admin.from('followups').select('task:tasks(assigner_id, owner_id)').in('status', ['sent', 'replied']).gte('sent_at', dayAgo),
    admin.from('incoming_items').select('owner_id, suggestions').eq('status', 'new').gte('received_at', since),
    admin.from('tasks').select('owner_id, assigner_id').in('status', OPEN).is('seen_at', null).not('owner_id', 'is', null).not('assigner_id', 'is', null).lt('created_at', dayAgo),
  ]);
  const looksDone = new Map<string, { where_en: string; where_ar: string; day_en: string; day_ar: string }>();
  {
    // only the late open tasks' notes, 200 ids a call, with evidence_where / evidence_day's own words (R205, R75)
    const now = Date.now();
    const lateIds = ((tasksRes.data ?? []) as Task[]).filter((x) => OPEN.includes(x.status) && x.due_at && Date.parse(x.due_at) < now).map((x) => x.id);
    for (let i = 0; i < lateIds.length; i += 200) {
      const { data: rows, error: nErr } = await admin.rpc('open_evidence_for', { p_tasks: lateIds.slice(i, i + 200) });
      if (nErr) {
        console.error('looksDone skipped', nErr.message);
        break;
      }
      for (const r of (rows ?? []) as { task_id: string; where_en: string; where_ar: string; day_en: string; day_ar: string }[]) looksDone.set(r.task_id, r);
    }
  }
  // testers first (features.late_card_close): a tester is the login, any of its seats with the flag (feature_on_for)
  let lateCardOn: Set<string> | null = null;
  {
    const { data: fr } = await admin.from('features').select('testing').eq('key', 'late_card_close').maybeSingle();
    if (fr?.testing) {
      const { data: tp } = await admin.from('profiles').select('id, user_id').eq('tester', true).neq('status', 'deleted');
      const users = new Set(((tp ?? []) as { user_id: string | null }[]).map((p) => p.user_id).filter(Boolean));
      lateCardOn = new Set(((tp ?? []) as { id: string }[]).map((p) => p.id));
      if (users.size) {
        const { data: seats } = await admin.from('profiles').select('id').in('user_id', [...users]);
        for (const s of (seats ?? []) as { id: string }[]) lateCardOn.add(s.id);
      }
    }
  }
  const notReached = await unreachedByGiver(admin, unseenRes).catch((e) => {
    // a failed read never claims a task "didn't reach" someone (reviewer, 30 Nov 2026): the line is left out
    console.error('notReached skipped', String(e));
    return new Map<string, number>();
  });
  for (const r of [peopleRes, tasksRes, decRes, revRes]) if (r.error) throw r.error;
  const toolsWaiting = new Map<string, number>();
  for (const it of (itemsRes.data ?? []) as { owner_id: string; suggestions: { state: string }[] | null }[]) {
    const n = (it.suggestions ?? []).filter((s) => s.state === 'new').length;
    if (n) toolsWaiting.set(it.owner_id, (toolsWaiting.get(it.owner_id) ?? 0) + n);
  }
  return {
    people: new Map(((peopleRes.data ?? []) as Person[]).map((p) => [p.id, p])),
    tasks: ((tasksRes.data ?? []) as Task[]).filter((x) => x.status !== 'cancelled'),
    decisions: decRes.data ?? [],
    reviews: revRes.data ?? [],
    toolsWaiting,
    looksDone,
    lateCardOn,
    notReached,
    quiet: {
      movedFor: count(((movedRes.data ?? []) as { subject_id: string | null }[]).map((r) => r.subject_id)),
      // reminders Saree3 sent on a manager's behalf (to the people they gave work to)
      nudgedFor: count(
        ((nudgedRes.data ?? []) as unknown as { task: { assigner_id: string | null; owner_id: string | null } | null }[])
          .filter((r) => r.task && r.task.assigner_id && r.task.assigner_id !== r.task.owner_id)
          .map((r) => r.task!.assigner_id),
      ),
    },
  };
}

/** open tasks each giver handed out that the doer hasn't opened and can't be reached (no push token on any seat of
 *  their login, no WhatsApp). Reads only those doers; any failed read throws, so nothing is claimed on half the data. */
async function unreachedByGiver(admin: SupabaseClient, unseenRes: { data: unknown; error: unknown }): Promise<Map<string, number>> {
  if (unseenRes.error) throw unseenRes.error;
  const unseen = ((unseenRes.data ?? []) as { owner_id: string; assigner_id: string }[]).filter((x) => x.owner_id !== x.assigner_id);
  if (!unseen.length) return new Map();
  const owners = [...new Set(unseen.map((x) => x.owner_id))];
  const { data: who, error: e1 } = await admin.from('profiles').select('id, user_id, whatsapp_connected').in('id', owners);
  if (e1) throw e1;
  const logins = [...new Set((who ?? []).map((x) => x.user_id as string | null).filter((x): x is string => !!x))];
  const { data: seats, error: e2 } = logins.length ? await admin.from('profiles').select('id, user_id').in('user_id', logins) : { data: [], error: null };
  if (e2) throw e2;
  const allSeats = [...new Set([...owners, ...(seats ?? []).map((x) => x.id as string)])];
  const { data: tokens, error: e3 } = await admin.from('push_tokens').select('profile_id').in('profile_id', allSeats);
  if (e3) throw e3;
  const withToken = new Set((tokens ?? []).map((x) => x.profile_id as string));
  const loginOf = new Map((seats ?? []).map((x) => [x.id as string, x.user_id as string]));
  const loginsWithToken = new Set([...withToken].map((id) => loginOf.get(id)).filter((x): x is string => !!x));
  const person = new Map((who ?? []).map((x) => [x.id as string, x as { id: string; user_id: string | null; whatsapp_connected: boolean | null }]));
  const reachable = (id: string) => {
    const x = person.get(id);
    return withToken.has(id) || (!!x?.user_id && loginsWithToken.has(x.user_id)) || !!x?.whatsapp_connected;
  };
  return count(unseen.filter((x) => !reachable(x.owner_id)).map((x) => x.assigner_id));
}

function count(ids: (string | null)[]) {
  const m = new Map<string, number>();
  for (const id of ids) if (id) m.set(id, (m.get(id) ?? 0) + 1);
  return m;
}

function ruleOf(p: Prefs | undefined, kind: Kind, me: Person): Required<Rule> {
  const r = (p?.rules?.[RULE_KEY[kind]] ?? {}) as Rule;
  const d = DEFAULT_RULE[kind];
  // WhatsApp for everyone with a mobile (owner, 28 Oct), unless WhatsApp is switched off in Alerts (checked later)
  const base = r.channels ?? d.channels;
  const channels = me.phone && !base.includes('whatsapp') ? [...base, 'whatsapp'] : base;
  return { enabled: r.enabled ?? d.enabled, channels, time: r.time ?? d.time };
}

async function sendOne(
  admin: SupabaseClient,
  me: Person,
  w: World,
  prefs: Prefs | undefined,
  now: Date,
  kind: Kind,
  opts: { test: boolean; only?: string; dry?: boolean },
) {
  // the super admin's console seat gets no report on any channel: its dashboard has it (owner, 10 Nov)
  if (me.role === 'super_admin') return { profile: me.id, kind, sent: [] as string[], skipped: 'console seat: see the dashboard' };
  const lang: Lang = me.locale === 'ar' ? 'ar' : 'en';
  const rule = ruleOf(prefs, kind, me);
  const mgr = isManager(me, w);
  // the count «وش يحتاجني» gives (each waiting tools task, decision, review, question and today's own work), not lines
  // one «يحتاجك» (owner, 11 Nov): only what waits on them — not your tools, not their own work — like the app and the
  // «عندك N تنتظرك» line
  const one = mgr ? await needsYouList(admin, me.id).catch(() => null) : null;
  const needsCount = !mgr ? undefined : one ? one.length : (await needsYouCards(admin, me.id, lang === 'ar').catch(() => null))?.length;
  const s = mgr ? managerReport(me, w, now, lang, kind, needsCount) : employeeReport(me, w, now, lang, kind);
  if (!s) return { profile: me.id, kind, sent: [] as string[], skipped: 'nothing to say' };
  // seats in two companies: every channel says which company this report is about ("T2 · صباح الخير…")
  const company = (await companyTags(admin, [me.id])).get(me.id);
  // (the push gets it in its title from sendPush; WhatsApp here)
  if (company) s.company = company;
  // the WhatsApp template (outside the 24 h window, the usual case at 8:00) carries the push's very line (reviewer,
  // 10 Nov: the template said "risks · need you · wins" while the push said "in progress · late · done")
  s.counts = [company, `${say(lang, `label_${kind}`)}: ${s.short}`].filter(Boolean).join(' · ');

  if (kind === 'daily') {
    // tasks they made with nobody on them yet (owner, 3 Dec 2026, R185): named, so they don't get lost
    const noOwner = (one ?? []).filter((i) => i.kind === 'owner' && i.task_id).map((i) => i.task_id as string);
    if (noOwner.length) {
      const { data: rows } = await admin.from('tasks').select('title, translations').in('id', noOwner.slice(0, 3));
      const titles = (rows ?? []).map((r) => titleIn(r as never, lang));
      s.sections.push({
        key: 'owner',
        title:
          lang === 'ar'
            ? noOwner.length === 1 ? 'مهمة بدون مسؤول' : noOwner.length === 2 ? 'مهمتين بدون مسؤول' : `${noOwner.length} مهام بدون مسؤول`
            : (lang as string) === 'hi'
              ? `${noOwner.length} बिना ज़िम्मेदार`
              : `${noOwner.length} with no owner`,
        items: titles,
      });
    }
    // «٢ يبان إنها خلصت» (owner, 4 Dec 2026): the notes waiting on them, named, here because outside the 24 h window
    // WhatsApp gets no new template for them. The same two sides as needs_you_items: the seat doing it, or the one
    // the message was found for
    const NOTE_COLS = 'task_id, task:tasks!inner(title, translations, status, owner_id)';
    const [{ data: doing }, { data: foundFor }] = await Promise.all([
      admin.from('done_evidence').select(NOTE_COLS).eq('state', 'open').eq('task.owner_id', me.id).limit(10),
      admin.from('done_evidence').select(NOTE_COLS).eq('state', 'open').eq('profile_id', me.id).limit(10),
    ]);
    const OPEN_NOW = ['assigned', 'in_progress', 'blocked', 'returned'];
    const looks = new Map<string, string>();
    const both = [...(doing ?? []), ...(foundFor ?? [])] as unknown as { task_id: string; task: { title: string; status: string } }[];
    // a task whose late card waits on me shows its proof on that card (one item per task, as needs_you_items)
    const noteTasks = [...new Set(both.map((n) => n.task_id))];
    // (only where the late card shows the proof: testers first, as needs_you_items — R209)
    const cardShowsIt = w.lateCardOn === null || w.lateCardOn.has(me.id);
    const { data: carded } = cardShowsIt && noteTasks.length
      ? await admin.from('decisions').select('task_id').eq('manager_id', me.id).eq('status', 'pending').not('details->escalation', 'is', null).in('task_id', noteTasks)
      : { data: [] };
    const onCard = new Set(((carded ?? []) as { task_id: string }[]).map((d) => d.task_id));
    for (const n of both)
      if (OPEN_NOW.includes(n.task?.status ?? '') && !looks.has(n.task_id) && !onCard.has(n.task_id)) looks.set(n.task_id, titleIn(n.task as never, lang));
    if (looks.size)
      s.sections.push({
        key: 'evidence',
        title:
          lang === 'ar'
            ? looks.size === 1 ? 'وحدة يبان إنها خلصت' : `${num(looks.size, lang)} يبان إنها خلصت`
            : (lang as string) === 'hi'
              ? `${looks.size} पूरे लगते हैं`
              : `${looks.size} look${looks.size === 1 ? 's' : ''} done`,
        items: [...looks.values()].slice(0, 3),
      });
    // late-task cards that climbed to them and still wait on them (escalation matrix, backlog 3.00b): outside the 24 h
    // window WhatsApp gets no template for them, so the morning report names them (owner, 2 Dec 2026). Only cards still
    // pending count, one per card (R1, R106); «بلّغت…» and «خلّص ✓» lines are not decisions and stay in Alerts
    const { data: climbed } = await admin
      .from('alerts')
      .select('dedupe_key')
      .eq('profile_id', me.id)
      .eq('kind', 'escalation')
      .eq('whatsapp_status', 'outside_window')
      .like('dedupe_key', 'escd:%')
      .gte('created_at', new Date(now.getTime() - DAY).toISOString())
      .limit(20);
    const cardIds = [...new Set((climbed ?? []).flatMap((a) => escalationDecisionIds(a.dedupe_key as string)))];
    const { data: waiting } = cardIds.length
      ? await admin.from('decisions').select('id, task:tasks(title, translations)').in('id', cardIds).eq('manager_id', me.id).eq('status', 'pending')
      : { data: [] };
    const n = (waiting ?? []).length;
    if (n)
      s.sections.push({
        key: 'escalation',
        title:
          lang === 'ar'
            ? `⬆️ ${arTasks(n)} ${n === 2 ? 'متأخرتين تنتظر' : 'متأخرة تنتظر'} قرارك`
            : (lang as string) === 'hi'
              ? `⬆️ ${n} देर वाले काम आपके फ़ैसले के इंतज़ार में`
              : `⬆️ ${n} late task${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} your decision`,
        items: ((waiting ?? []) as unknown as { task: { title: string } | null }[]).filter((w) => !!w.task).slice(0, 3).map((w) => titleIn(w.task as never, lang)),
      });
    // "New for you": up to two features from the last 2 weeks this person hasn't tried (or turned down) yet
    const { data: feats } = await admin.from('features').select('key, audience, released_at, title, title_ar, benefit, benefit_ar').eq('testing', false).order('sort');
    const { data: mine } = await admin.from('feature_events').select('feature_key, state').eq('profile_id', me.id);
    const done = new Set(
      (mine ?? []).filter((e) => ['tried', 'adopted', 'not_interested'].includes(e.state as string)).map((e) => e.feature_key as string),
    );
    const fresh = (feats ?? []).filter(
      (f) =>
        Date.now() - Date.parse(f.released_at as string) <= 14 * DAY &&
        !done.has(f.key as string) &&
        (f.audience === 'all' ||
          (f.audience === 'manager' && mgr) ||
          (f.audience === 'employee' && !mgr) ||
          (f.audience === 'admin' && (me.role === 'admin' || me.role === 'super_admin'))),
    );
    if (fresh.length)
      s.sections.push({
        key: 'new',
        title: say(lang, 'newFor'),
        items: fresh.slice(0, 2).map((f) => (lang === 'ar' ? `${f.title_ar}: ${f.benefit_ar}` : `${f.title}: ${f.benefit}`)),
      });

    // the everyday updates the notification budget kept quiet since yesterday (whatsapp_status 'batched'): counted here
    const { data: quiet } = await admin
      .from('alerts')
      .select('title, title_ar')
      .eq('profile_id', me.id)
      .eq('whatsapp_status', 'batched')
      .is('read_at', null)
      .gte('created_at', new Date(now.getTime() - DAY).toISOString())
      .order('created_at', { ascending: false });
    if (quiet?.length)
      s.sections.push({
        key: 'since',
        title: say(lang, 'since'),
        items: [say(lang, 'sinceN', { n: num(quiet.length, lang) }), ...quiet.slice(0, 3).map((a) => ((lang === 'ar' && a.title_ar) || a.title) as string)],
      });
  }

  const allowed = (c: string) => rule.channels.includes(c) && prefs?.channels?.[c] !== false;
  let channels = opts.dry
    ? []
    : opts.only
    ? [opts.only]
    : opts.test
      ? [...new Set([...rule.channels, 'push', 'email'])].filter((c) => prefs?.channels?.[c] !== false)
      : rule.channels.filter(allowed);
  // the owner, 5 Nov: only invitations go by email for now; the secret REPORT_EMAILS = on brings reports back
  if (Deno.env.get('REPORT_EMAILS') !== 'on') channels = channels.filter((c) => c !== 'email');
  const sent: string[] = [];

  if (channels.includes('push')) {
    // Thursday (end of the Saudi week): the morning report opens the week's receipt
    const receipt = kind === 'daily' && riyadh(now).getUTCDay() === 4;
    const pushed = await sendPush(
      [me.id],
      receipt
        ? {
            title: s.subject,
            body: `${s.hello}\n${pushLine(s.short)}\n${lang === 'ar' ? '🧾 إيصال أسبوعك جاهز' : '🧾 Your week’s receipt is ready'}`,
            data: { screen: '/32-receipt' },
          }
        : { title: s.subject, body: `${s.hello}\n${pushLine(s.short)}`, data: { screen: '/' } },
      admin,
    );
    if (pushed > 0) sent.push('push');
  }
  if (channels.includes('email') && me.email && (await sendEmail(me.email, s.subject, emailHtml(s, s.hello, lang), plainText(s, s.hello, lang))))
    sent.push('email');
  // a number on several accounts gets one WhatsApp report: the account they work in now, the one the chat answers as
  // (owner, 28 Oct: two reports came, and "What needs me" answered for the other account)
  if (
    channels.includes('whatsapp') &&
    waConfigured() &&
    me.phone &&
    (opts.only === 'whatsapp' || (await waProfileFor(admin, me.phone)) === me.id) &&
    (await sendWhatsAppReport(me, lang, s, kind))
  )
    sent.push('whatsapp');

  if (!opts.test) await admin.from('daily_summaries').upsert({ profile_id: me.id, day: riyadhDay(now), kind, channels: sent });
  if (!opts.dry && sent.length)
    await phCapture([{ distinctId: me.id, event: 'report_sent', properties: { kind, channels: sent.join(','), manager: mgr, asked: opts.test } }]);
  if (sent.length) {
    const via = sent.join(', ');
    await admin.from('activity_log').insert({
      actor_type: 'muntej',
      subject_id: me.id,
      action: 'daily_summary_sent',
      summary: say('en', 'logSummary', { via, label: say('en', `label_${kind}`) }),
      summary_ar: say('ar', 'logSummary', { via, label: say('ar', `label_${kind}`) }),
      reason: say(lang, 'logReason', { time: rule.time, label: say(lang, `label_${kind}`) }),
      undoable: false,
    });
  }
  return { profile: me.id, kind, sent, tried: opts.test ? channels : undefined, preview: opts.test ? (opts.dry ? whatsappText(s, lang) : plainText(s, s.hello, lang)) : undefined, plain: opts.test && opts.dry ? plainText(s, s.hello, lang) : undefined };
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'POST only');
  const body = (await req.json().catch(() => ({}))) as { test?: boolean; kind?: string; only?: string; dry?: boolean };
  const admin = adminClient();
  const now = new Date();

  // ── "Send me today's summary" from the Alerts screen, or "report" on WhatsApp (only: 'whatsapp') ──
  if (body.test) {
    const { profileId } = await getCaller(req);
    const w = await loadWorld(admin);
    const me = w.people.get(profileId);
    if (!me) throw new HttpError(404, 'No profile');
    const prefs = (await loadPrefs(admin, [me.id])).get(me.id);
    const kind = KINDS.includes(body.kind as Kind) ? (body.kind as Kind) : kindNow(now);
    return json(await sendOne(admin, me, w, prefs, now, kind, { test: true, only: body.only === 'whatsapp' ? 'whatsapp' : undefined, dry: !!body.dry }));
  }

  // ── cron run ──
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) throw new HttpError(401, 'Not allowed');

  const weekday = riyadh(now).getUTCDay(); // 5 Friday, 6 Saturday
  if (weekday === 5 || weekday === 6) return json({ skipped: 'weekend' });
  const nudged = await setupNudges(admin, now);

  const active = await (async () => {
    const { data } = await admin.from('profiles').select('id').eq('status', 'active').eq('hidden', false).neq('role', 'super_admin');
    return (data ?? []).map((p) => p.id as string);
  })();
  const prefs = await loadPrefs(admin, active);
  const { data: done, error } = await admin.from('daily_summaries').select('profile_id, kind').eq('day', riyadhDay(now)).in('kind', KINDS);
  if (error) throw error;
  const already = new Set((done ?? []).map((r) => `${r.profile_id}:${r.kind}`));

  let w: World | null = null;
  const results = [];
  for (const kind of KINDS) {
    const due = active.filter((id) => {
      if (already.has(`${id}:${kind}`)) return false;
      const r = (prefs.get(id)?.rules?.[RULE_KEY[kind]] ?? {}) as Rule;
      const at = chosenTimeUtc(now, r.time ?? DEFAULT_RULE[kind].time);
      return (r.enabled ?? DEFAULT_RULE[kind].enabled) && now.getTime() >= at && now.getTime() < at + WINDOW_MS[kind];
    });
    if (!due.length) continue;
    w ??= await loadWorld(admin);
    for (const id of due) {
      const me = w.people.get(id);
      if (me) results.push(await sendOne(admin, me, w, prefs.get(id), now, kind, { test: false }));
    }
  }
  return json({ results, nudged });
});

// Setup left halfway (owner's request: "if the user missed anything, Saree3 helps them continue"): once a day at 10:00
// Riyadh, for at most 3 days, a friendly push that opens Saree3's setup guide at the next missing item. Only for people
// whose setup isn't finished, started 20+ hours ago, not on a coffee break; each day's nudge is remembered in
// coach_moments (setup_nudge_<day>) so it never repeats.
async function setupNudges(admin: SupabaseClient, now: Date): Promise<number> {
  const r = riyadh(now);
  if (r.getUTCHours() !== 10 || r.getUTCMinutes() >= 15) return 0;
  const day = riyadhDay(now);
  const { data: rows } = await admin
    .from('onboarding')
    .select('profile_id, started_at, profile:profiles!inner(locale, status, full_name, full_name_ar)')
    .is('finished_at', null)
    .lt('started_at', new Date(now.getTime() - 20 * 3_600_000).toISOString());
  let sent = 0;
  for (const row of rows ?? []) {
    const p = row.profile as unknown as { locale: string; status: string; full_name: string; full_name_ar: string | null };
    if (p.status !== 'active') continue;
    const { data: seen } = await admin.from('coach_moments').select('key').eq('profile_id', row.profile_id).like('key', 'setup_nudge_%');
    const keys = new Set((seen ?? []).map((x) => x.key as string));
    if (keys.size >= 3 || keys.has(`setup_nudge_${day}`)) continue;
    const { data: paused } = await admin.from('coach_moments').select('key').eq('profile_id', row.profile_id).eq('key', '_paused').maybeSingle();
    if (paused) continue;
    const ar = p.locale === 'ar';
    const name = ((ar && p.full_name_ar) || p.full_name).split(' ')[0];
    await sendPush(
      [row.profile_id as string],
      {
        title: ar ? '⚡ باقي شوي على تجهيز حسابك' : '⚡ Your account is almost set up',
        body: ar
          ? `هلا ${name}! باقي كم خطوة وتصير جاهز. ضغطة وأكمّلها عنك 😉`
          : `Hi ${name}! A few steps left and you're all set. One tap and I'll finish them for you 😉`,
        data: { screen: '/47-welcome' },
      },
      admin,
    ).catch(() => 0);
    await admin.from('coach_moments').insert({ profile_id: row.profile_id, key: `setup_nudge_${day}` });
    sent++;
  }
  return sent;
}
