// The one place alerts are delivered. Every alert is a row in `alerts` (written by team-alerts, muntej-chat or DB
// triggers); deliverPending() sends each new row once — push (and WhatsApp when connected) — respecting the person's
// Alerts settings: the rule switch for that kind, the push / WhatsApp channel switches, and quiet hours
// (after-hours, Friday, prayer times in Riyadh). An alert that lands in quiet hours waits (deliver_after) and goes out
// when they end. Called every minute by send-followups, right after changes by muntej-chat, and by team-alerts.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { translationPending } from './task-text.ts';
import { companyTags, consoleSeats, sendPush } from './push.ts';
import { ACTION_TEMPLATE, inWindow, rtl, waButtons, waList, waTemplate, localizedFor } from './wa.ts';
import { escalationCardsFor, escalationListRows, foundItemIds, needsYouCards, toolCardsFor } from './wa-actions.ts';
import { escalationDecisionIds } from './escalation.ts';
import { phCapture } from './posthog.ts';
import { sendEmail } from './email.ts';

export type AlertKind =
  | 'task_late'
  | 'task_at_risk'
  | 'overload'
  | 'task_done_on_time'
  | 'task_done_early'
  | 'five_star'
  | 'objective_achieved'
  | 'objective_at_risk'
  | 'objective_missed'
  | 'changed_for_you'
  | 'task_assigned'
  | 'new_submission'
  | 'decision_waiting'
  | 'no_reply'
  | 'escalated'
  | 'tool_sync'
  | 'new_feature'
  | 'request_answered'
  // the value ladder: one gentle nudge when someone is stuck before a step (an everyday push, within the budget)
  | 'ladder_nudge'
  // the Muntej team replied in the support chat (Intercom webhook): always pushed
  | 'support_reply'
  // news about an idea the person sent (status or the team's reply)
  | 'idea_update'
  // someone you invited signed in for the first time (trigger member_joined_notice): good news, sent right away
  | 'member_joined'
  // someone with a login was added to one more company (tell_added_person): heard where they are now, also by email
  | 'added_to_company'
  // the person doing your task asks for a missing detail (ask_task_detail): budget, definition of done or due date
  | 'detail_asked'
  // a comment on a task from the other side (add_task_comment): doer ↔ giver
  | 'task_comment'
  // someone thanked you (send_kudos)
  | 'kudos_received'
  // tasks for you found in your connected mail / chats, waiting for your OK (one per check): an everyday alert
  | 'tools_found'
  // the doer asks you to cancel a task you gave (ask_to_cancel): you decide, [ألغها] / [خلّها]
  | 'cancel_asked'
  // «✓ يبان إنها خلصت» (raise_done_evidence, owner 4 Dec 2026): a later message shows a task finished: [قفّلها ✓] /
  // [لا، باقية]. Pushes at once; on WhatsApp only inside the 24 h window (no template: the morning report names them)
  | 'done_evidence'
  // a late task climbed the escalation ladder (backlog 3.00b, owner 2 Dec 2026): a late-task card for whoever decides now,
  // or «بلّغت سعد» for the doer and the giver, and «خلّص ✓» after. Several in one run come as one message. Pushes at once;
  // WhatsApp only inside the 24 h window (no template: the morning report names them)
  | 'escalation';
/** Which Alerts-screen rule (notification_prefs.rules) switches each kind; null = always on (things done to you). */
export const RULE_FOR: Record<AlertKind, string | null> = {
  task_late: 'task_overdue',
  no_reply: 'task_overdue',
  escalated: 'task_overdue',
  task_at_risk: 'task_at_risk',
  overload: 'task_at_risk',
  objective_at_risk: 'task_at_risk',
  objective_missed: 'task_at_risk',
  task_done_on_time: 'kudos',
  task_done_early: 'kudos',
  five_star: 'kudos',
  objective_achieved: 'kudos',
  new_submission: 'new_submission',
  decision_waiting: 'decision_waiting',
  changed_for_you: null,
  task_assigned: null,
  // what moved between Muntej and a connected tool (the person turned the sync on themselves)
  tool_sync: null,
  // "New in Muntej" — once per feature per person, only if they never saw it in the app
  new_feature: null,
  // your manager answered what you asked (more time, which first, help)
  request_answered: null,
  ladder_nudge: null,
  support_reply: null,
  idea_update: null,
  member_joined: null,
  added_to_company: null,
  detail_asked: null,
  task_comment: null,
  kudos_received: null,
  tools_found: null,
  cancel_asked: null,
  done_evidence: null,
  escalation: null,
};

// Notification budget (BRD v1.2 FR-ZLG-02): one morning brief + exceptions. Exceptions always push; a few everyday
// updates may push (up to DAILY_PUSHES a day); the rest never push: they stay in the Alerts list and are counted in
// the next morning brief (whatsapp_status 'batched').
export const EXCEPTION_KINDS = new Set<AlertKind>([
  'task_assigned',
  'request_answered',
  'new_submission',
  'decision_waiting',
  'escalated',
  'no_reply',
  'objective_missed',
  'support_reply',
  'idea_update',
  'added_to_company',
  'detail_asked',
  'task_comment',
  'kudos_received',
  'cancel_asked',
  // a task of yours passed its due time with the person doing it (owner, 1 Dec 2026: "at the same time")
  'task_late',
  // a task looks finished: one tap closes it (owner, 4 Dec 2026); outside the 24 h window it waits for the report
  'done_evidence',
  // a late task climbed to someone (escalation matrix): they decide now
  'escalation',
]);
/** exceptions that never use the WhatsApp template outside the 24 h window: the morning report names them instead */
export const NO_TEMPLATE_KINDS = new Set<AlertKind>(['done_evidence', 'escalation']);
/** someone is waiting on the reader: sent through prayer time (not after hours / Friday) */
export const PRAYER_SKIP_KINDS = new Set<AlertKind>(['new_submission', 'detail_asked', 'task_comment', 'decision_waiting', 'escalated', 'request_answered', 'cancel_asked', 'escalation']);
/** these go out at once too when the task is high or urgent priority */
export const URGENT_WHEN_HIGH = new Set<AlertKind>(['task_late', 'task_at_risk', 'no_reply']);
export const BRIEF_ONLY_KINDS = new Set<AlertKind>([
  // what a connected tool synced: the tasks it found already wait in Your tools / Needs you; no push of its own
  'tool_sync',
  // quiet Saree3 (owner, 26 Oct: only act-now, high risks and wins push): a stuck step on the journey waits for the brief
  'ladder_nudge',
  'task_at_risk',
  'objective_at_risk',
  'overload',
  'new_feature',
]);
export const DAILY_PUSHES = 1;
/** wins go out when they happen, push and WhatsApp (owner, 28 Oct: "risks or achievements anytime, notify him") */
export const WIN_KINDS = new Set<AlertKind>(['task_done_on_time', 'task_done_early', 'five_star', 'objective_achieved', 'member_joined']);

export type QuietHours = { enabled?: boolean; prayer_times?: boolean; after?: string; friday?: boolean; ramadan?: boolean };
export type Prefs = {
  channels?: Record<string, boolean>;
  rules?: Record<string, { enabled?: boolean; channels?: string[] }>;
  quiet_hours?: QuietHours;
};

export async function loadPrefs(admin: SupabaseClient, ids: string[]): Promise<Map<string, Prefs>> {
  const map = new Map<string, Prefs>();
  if (!ids.length) return map;
  const { data, error } = await admin.from('notification_prefs').select('profile_id, channels, rules, quiet_hours').in('profile_id', ids);
  if (error) throw error;
  for (const row of data ?? []) {
    map.set(row.profile_id as string, {
      channels: row.channels ?? undefined,
      rules: row.rules ?? undefined,
      quiet_hours: row.quiet_hours ?? undefined,
    });
  }
  return map;
}

// ─── quiet hours (Riyadh) ─────────────────────────────────────────────────────

const RIYADH = { lat: 24.7136, lng: 46.6753, tz: 3 };
const MIN = 60_000;
const DAY_MS = 86_400_000;
/** how long a prayer holds notifications */
const PRAYER_HOLD_MIN = 25;
/** the morning end of "after hours" */
const MORNING = '07:00';

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const fixHour = (h: number) => ((h % 24) + 24) % 24;

/** Prayer times (hours, Riyadh local) for a Riyadh calendar date — Umm al-Qura: Fajr 18.5°, Isha = Maghrib + 90 min (120 in Ramadan). */
export function prayerTimes(y: number, m: number, d: number, ramadan: boolean): number[] {
  const jd = Date.UTC(y, m - 1, d, 12) / DAY_MS + 2440587.5;
  const n = jd - 2451545.0;
  const g = rad((357.529 + 0.98560028 * n) % 360);
  const q = (280.459 + 0.98564736 * n) % 360;
  const L = rad(q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g));
  const e = rad(23.439 - 0.00000036 * n);
  const ra = deg(Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L))) / 15;
  const decl = Math.asin(Math.sin(e) * Math.sin(L));
  const eqt = q / 15 - fixHour(ra);
  const dhuhr = 12 + RIYADH.tz - RIYADH.lng / 15 - eqt;
  const lat = rad(RIYADH.lat);
  const hourAngle = (angle: number) =>
    deg(Math.acos((-Math.sin(rad(angle)) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl)))) / 15;
  const asrAngle = deg(Math.atan(1 / (1 + Math.tan(Math.abs(lat - decl)))));
  const asr = dhuhr + deg(Math.acos((Math.sin(rad(asrAngle)) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl)))) / 15;
  const maghrib = dhuhr + hourAngle(0.833);
  const fajr = dhuhr - hourAngle(18.5);
  const isha = maghrib + (ramadan ? 2 : 1.5);
  return [fajr, dhuhr, asr, maghrib, isha];
}

function isRamadan(at: Date): boolean {
  try {
    const month = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { month: 'numeric', timeZone: 'Asia/Riyadh' }).format(at);
    return parseInt(month, 10) === 9;
  } catch {
    return false;
  }
}

const hm = (s: string | undefined, fallback: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? '') ?? /^(\d{1,2}):(\d{2})$/.exec(fallback)!;
  return Number(m[1]) + Number(m[2]) / 60;
};

/** When quiet hours end, if `at` falls inside them; null = fine to send now. */
export function quietUntil(q: QuietHours | undefined, at: Date): Date | null {
  if (!q || q.enabled === false) return null;
  let t = at.getTime();
  let moved = false;
  for (let i = 0; i < 6; i++) {
    const local = new Date(t + RIYADH.tz * 3_600_000);
    const y = local.getUTCFullYear();
    const mo = local.getUTCMonth();
    const d = local.getUTCDate();
    const hour = local.getUTCHours() + local.getUTCMinutes() / 60;
    const midnight = Date.UTC(y, mo, d) - RIYADH.tz * 3_600_000; // this Riyadh day's 00:00 as a real instant
    const atHour = (h: number, dayOffset = 0) => midnight + dayOffset * DAY_MS + Math.round(h * 60) * MIN;
    const morning = hm(MORNING, MORNING);
    let next: number | null = null;

    if (q.friday !== false && local.getUTCDay() === 5) next = atHour(morning, 1);
    else if (q.after) {
      const after = hm(q.after, '21:00');
      if (hour >= after) next = atHour(morning, 1);
      else if (hour < morning) next = atHour(morning);
    }
    if (next == null && q.prayer_times !== false) {
      for (const p of prayerTimes(y, mo + 1, d, q.ramadan !== false && isRamadan(new Date(t)))) {
        if (hour >= p && hour < p + PRAYER_HOLD_MIN / 60) {
          next = atHour(p + PRAYER_HOLD_MIN / 60);
          break;
        }
      }
    }
    if (next == null) return moved ? new Date(t) : null;
    t = next;
    moved = true;
  }
  return new Date(t);
}

// ─── WhatsApp (Meta Cloud API) ────────────────────────────────────────────────

export async function sendWhatsApp(phone: string, written: string): Promise<boolean> {
  const text = await localizedFor(phone, written);
  const token = Deno.env.get('WHATSAPP_TOKEN');
  const phoneId = Deno.env.get('WHATSAPP_PHONE_ID');
  if (!token || !phoneId) return false;
  // Meta only delivers free-form text inside the 24 h customer-service window; outside it a template is needed.
  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: phone.replace(/\D/g, ''), type: 'text', text: { body: text } }),
  });
  if (!res.ok) console.error('WhatsApp send error', res.status, (await res.text()).slice(0, 300));
  return res.ok;
}

// ─── delivery ─────────────────────────────────────────────────────────────────

type PendingAlert = {
  id: string;
  profile_id: string;
  kind: AlertKind;
  subject_id: string | null;
  task_id: string | null;
  title: string;
  body: string;
  title_ar: string | null;
  body_ar: string | null;
  dedupe_key?: string | null;
};

/** «✏️ أحمد غيّر موعد «X» من … إلى …» (edit_task → activity_edit_lines, owner 7 Dec 2026): the giver changed your task.
 *  Pushed at once (never held for the daily budget), on WhatsApp only inside the 24 h window (no template: it's a
 *  'changed_for_you' line, not an exception kind) */
export const isEditLine = (a: { kind: string; title: string; task_id?: string | null }) => a.kind === 'changed_for_you' && !!a.task_id && a.title.startsWith('✏️');

/** the note a «✓ يبان إنها خلصت» alert is about, from its key ('evidence:<note>:<seat>') */
export const evidenceNoteId = (key: string | null | undefined) => /^evidence:([0-9a-f-]{36}):/.exec(key ?? '')?.[1] ?? null;

/** what a question asks about, from its key ('ask:<task>:<due|doneDef|budget>:<day>') */
export const askedWhat = (a: { dedupe_key?: string | null }) => /^ask:[0-9a-f-]+:(due|doneDef|budget):/.exec(a.dedupe_key ?? '')?.[1] ?? null;

/**
 * Sends every alert not delivered yet (created in the last 24 h, not waiting for quiet hours).
 * `only` limits it to some alert ids; `ignoreQuiet` sends even in quiet hours (the "Send me a test" button).
 */
/** a task finished, sent for review or cancelled while its line was waiting: there is nothing to tell any more */
async function dropClosedLines(admin: SupabaseClient, nowIso: string) {
  const { data } = await admin
    .from('alerts')
    .select('id, task:tasks(status)')
    .eq('kind', 'task_late')
    .like('dedupe_key', 'late:%')
    .is('delivered_at', null)
    .gte('created_at', new Date(Date.parse(nowIso) - 86_400_000).toISOString());
  const gone = ((data ?? []) as unknown as { id: string; task: { status: string } | null }[]).filter((a) => !a.task || ['done', 'submitted', 'cancelled'].includes(a.task.status)).map((a) => a.id);
  if (gone.length) await admin.from('alerts').update({ delivered_at: nowIso, read_at: nowIso }).in('id', gone);
  // already read before it went out (its request was decided meanwhile — 3.00c): nothing to tell any more
  await admin
    .from('alerts')
    .update({ delivered_at: nowIso, sent_push: false, whatsapp_status: 'read' })
    .is('delivered_at', null)
    .not('read_at', 'is', null)
    .gte('created_at', new Date(Date.parse(nowIso) - 86_400_000).toISOString());
}

export async function deliverPending(
  admin: SupabaseClient,
  opts: { only?: string[]; ignoreQuiet?: boolean } = {},
): Promise<{ pushed: number; held: number; off: number; whatsapped: number; batched: number }> {
  const now = new Date();
  // (every path that delivers drops them first, not only the minute job)
  await dropClosedLines(admin, now.toISOString());
  let q = admin
    .from('alerts')
    .select('id, profile_id, kind, subject_id, task_id, title, body, title_ar, body_ar, dedupe_key')
    .is('delivered_at', null)
    .gte('created_at', new Date(now.getTime() - DAY_MS).toISOString())
    .or(`deliver_after.is.null,deliver_after.lte.${now.toISOString()}`)
    .order('created_at')
    .limit(300);
  if (opts.only?.length) q = q.in('id', opts.only);
  const { data, error } = await q;
  if (error) throw error;
  const rows = (data ?? []) as PendingAlert[];
  const out = { pushed: 0, held: 0, off: 0, whatsapped: 0, batched: 0 };
  if (!rows.length) return out;

  // the super admin's console seat: no push, no WhatsApp, no email. The alert stays on its Alerts screen and its
  // dashboard (owner, 10 Nov: "Super admin should not receive notifications here")
  const consoles = await consoleSeats(admin, rows.map((r) => r.profile_id));
  if (consoles.size) {
    const quiet = rows.filter((r) => consoles.has(r.profile_id));
    await admin.from('alerts').update({ delivered_at: now.toISOString(), sent_push: false, whatsapp_status: 'console' }).in('id', quiet.map((r) => r.id));
    out.off += quiet.length;
    rows.splice(0, rows.length, ...rows.filter((r) => !consoles.has(r.profile_id)));
    if (!rows.length) return out;
  }

  const ids = [...new Set(rows.map((r) => r.profile_id))];
  // seats in two companies: "T2 · …" first. A manager's own work and the team's read apart: «مهمتك» / «فريقك»
  const tags = await companyTags(admin, ids);
  const { data: bosses } = await admin.from('profiles').select('manager_id').in('manager_id', ids).in('status', ['active', 'pending']);
  const leads = new Set((bosses ?? []).map((b) => b.manager_id as string));
  const alertTasks = [...new Set(rows.map((r) => r.task_id).filter(Boolean))] as string[];
  const { data: owners } = alertTasks.length ? await admin.from('tasks').select('id, owner_id').in('id', alertTasks) : { data: [] };
  const ownerOf = new Map((owners ?? []).map((x) => [x.id as string, x.owner_id as string | null]));
  const [prefs, { data: ppl }] = await Promise.all([
    loadPrefs(admin, ids),
    admin.from('profiles').select('id, full_name, full_name_ar, locale, phone, email, whatsapp_connected, wa_last_inbound_at').in('id', ids),
  ]);
  const people = new Map((ppl ?? []).map((p) => [p.id as string, p]));
  // high-priority work going late or at risk is urgent: it goes out at once like a decision (owner's request), never
  // held back by the daily budget or batched into the morning summary
  const taskIds = [...new Set(rows.filter((r) => r.task_id && URGENT_WHEN_HIGH.has(r.kind)).map((r) => r.task_id as string))];
  const { data: pri } = taskIds.length ? await admin.from('tasks').select('id, priority').in('id', taskIds) : { data: [] };
  const highTask = new Set((pri ?? []).filter((x) => x.priority === 'high' || x.priority === 'urgent').map((x) => x.id as string));
  const urgent = (a: PendingAlert) =>
    EXCEPTION_KINDS.has(a.kind) || WIN_KINDS.has(a.kind) || (!!a.task_id && highTask.has(a.task_id) && URGENT_WHEN_HIGH.has(a.kind)) || isEditLine(a);
  const waConfigured = !!Deno.env.get('WHATSAPP_TOKEN') && !!Deno.env.get('WHATSAPP_PHONE_ID');
  // "X assigned you" when Saree3's hand-off message (who, what, when) goes to the same person: one notification, not
  // two (owner's request). The alert stays on the Alerts screen; only Saree3's message is pushed
  const assigned = rows.filter((r) => r.kind === 'task_assigned' && r.task_id);
  const { data: briefs } = assigned.length
    ? await admin
        .from('followups')
        .select('task_id, recipient_id')
        .in('task_id', [...new Set(assigned.map((r) => r.task_id as string))])
        .in('status', ['scheduled', 'sent'])
    : { data: [] };
  const briefed = new Set((briefs ?? []).map((f) => `${f.task_id}:${f.recipient_id}`));

  // everyday pushes each person already got today (Riyadh): the budget
  const riyadh = new Date(now.getTime() + 3 * 3_600_000);
  const dayStart = new Date(Date.UTC(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate()) - 3 * 3_600_000);
  const { data: pushedToday } = await admin
    .from('alerts')
    .select('profile_id, kind')
    .in('profile_id', ids)
    .eq('sent_push', true)
    .gte('delivered_at', dayStart.toISOString());
  const budgetUsed = new Map<string, number>();
  for (const r of (pushedToday ?? []) as { profile_id: string; kind: AlertKind }[])
    if (!EXCEPTION_KINDS.has(r.kind)) budgetUsed.set(r.profile_id, (budgetUsed.get(r.profile_id) ?? 0) + 1);
  const batch = async (a: PendingAlert) => {
    await admin.from('alerts').update({ delivered_at: now.toISOString(), sent_push: false, whatsapp_status: 'batched' }).eq('id', a.id);
    out.batched++;
  };

  // decide per alert: switched off / held for quiet hours / to send (grouped per person)
  const toSend = new Map<string, PendingAlert[]>();
  for (const a of rows) {
    // a new task's words are being put into this person's language: the next run sends them
    if (a.task_id && (await translationPending(admin, a.task_id, people.get(a.profile_id)?.locale))) continue;
    if (a.kind === 'task_assigned' && briefed.has(`${a.task_id}:${a.profile_id}`)) {
      await admin.from('alerts').update({ delivered_at: now.toISOString(), sent_push: false, whatsapp_status: 'merged' }).eq('id', a.id);
      continue;
    }
    const p = prefs.get(a.profile_id);
    const ruleKey = RULE_FOR[a.kind] ?? null;
    const rule = ruleKey ? p?.rules?.[ruleKey] : undefined;
    if (rule?.enabled === false) {
      await admin.from('alerts').update({ delivered_at: now.toISOString(), whatsapp_status: 'off' }).eq('id', a.id);
      out.off++;
      continue;
    }
    if (!opts.ignoreQuiet) {
      // work waiting on someone (a review, a question, a decision, a call for help) doesn't wait for prayer time
      // (owner, 9 Nov, N21: "send them at once"); after hours and Friday still hold it
      const actNow = PRAYER_SKIP_KINDS.has(a.kind);
      const until = quietUntil(actNow && p?.quiet_hours ? { ...p.quiet_hours, prayer_times: false } : p?.quiet_hours, now);
      if (until) {
        await admin.from('alerts').update({ deliver_after: until.toISOString() }).eq('id', a.id);
        out.held++;
        continue;
      }
    }
    // the budget: exceptions always go; brief-only kinds never push; the rest until today's budget is used
    if (!opts.ignoreQuiet && !urgent(a)) {
      const used = budgetUsed.get(a.profile_id) ?? 0;
      if (BRIEF_ONLY_KINDS.has(a.kind) || used >= DAILY_PUSHES) {
        await batch(a);
        continue;
      }
      budgetUsed.set(a.profile_id, used + 1);
    }
    toSend.set(a.profile_id, [...(toSend.get(a.profile_id) ?? []), a]);
  }

  for (const [profileId, all] of toSend) {
    // claim them first: a run that overlaps this one (the every-minute job while the morning backlog goes out) finds
    // them taken and sends nothing, so a notification never arrives twice (owner, 26 Oct: 5 pushes for 2 alerts)
    const { data: claimed } = await admin
      .from('alerts')
      .update({ delivered_at: now.toISOString() })
      .in('id', all.map((a) => a.id))
      .is('delivered_at', null)
      .select('id');
    const mine = new Set((claimed ?? []).map((c) => c.id as string));
    const list = all.filter((a) => mine.has(a.id));
    if (!list.length) continue;
    const p = prefs.get(profileId);
    const person = people.get(profileId);
    const ar = person?.locale === 'ar';
    const tTitle = (a: PendingAlert) => (ar ? a.title_ar : null) ?? a.title;
    const tBody = (a: PendingAlert) => (ar ? a.body_ar : null) ?? a.body;
    const company = tags.get(profileId);
    /** "T2 · مهمتك · …": the company when they have two, and for a manager whose work this is (theirs or the team's) */
    /** "T2 · مهمتك" (or ''), for any message about a task: push titles, WhatsApp cards, reply messages */
    const head = (taskId: string | null | undefined) => {
      const whose =
        leads.has(profileId) && taskId && ownerOf.has(taskId)
          ? ownerOf.get(taskId) === profileId
            ? ar ? 'مهمتك' : 'Your task'
            : ar ? 'فريقك' : 'Your team'
          : null;
      return [company, whose].filter(Boolean).join(' · ');
    };
    const tagged = (a: PendingAlert) => [head(a.task_id), tTitle(a)].filter(Boolean).join(' · ');
    // a new company is worth an email too: their phone may not be registered for push yet
    if (person?.email) {
      for (const a of list.filter((x) => x.kind === 'added_to_company')) {
        await sendEmail(person.email, tTitle(a), `<div dir="${ar ? 'rtl' : 'ltr'}"><p><b>${tTitle(a)}</b></p><p>${tBody(a)}</p></div>`, `${tTitle(a)}\n\n${tBody(a)}`).catch((e) => console.error('added email', String(e)));
      }
    }
    // 2+ at once (the morning backlog, a busy minute): one notification that opens the Alerts screen
    const grouped = list.length >= 2;
    const messages = grouped
      ? [
          {
            alerts: list,
            title: [company, ar ? (list.length === 2 ? 'تحديثين من منتج' : `${list.length} تحديثات من منتج`) : `${list.length} updates from Muntej`]
              .filter(Boolean)
              .join(' · '),
            // one update per line (joined with " · " the directions got mixed)
            body: list.slice(0, 3).map(tTitle).join('\n') + (list.length > 3 ? '\n…' : ''),
            // the ids ride along (3.00c item 3): the app takes this notification off the phone once they are all read
            data: {
              screen: '/18-alerts',
              count: list.length,
              alertIds: list.slice(0, 20).map((a) => a.id),
              taskIds: [...new Set(list.map((a) => a.task_id).filter((x): x is string => !!x))].slice(0, 20),
            } as Record<string, unknown>,
          },
        ]
      : list.map((a) => ({
          alerts: [a],
          title: tagged(a),
          body: tBody(a),
          data: { alertId: a.id, kind: a.kind, ...(a.task_id ? { taskId: a.task_id } : {}) } as Record<string, unknown>,
        }));

    for (const m of messages) {
      // channel switches: global, and the rule's own channel list when every alert in the message has one
      const rules = m.alerts.map((a) => (RULE_FOR[a.kind] ? p?.rules?.[RULE_FOR[a.kind]!] : undefined));
      const wants = (ch: string) => p?.channels?.[ch] !== false && rules.some((r) => !r?.channels || r.channels.includes(ch));

      let sentPush = false;
      if (wants('push')) {
        sentPush = (await sendPush([profileId], { title: m.title, body: m.body, data: m.data }, admin)) > 0;
        if (sentPush) out.pushed++;
      }

      let waStatus: string;
      let sentWa = false;
      if (!waConfigured) waStatus = 'not_configured';
      else if (!person?.phone) waStatus = 'not_connected';
      else if (!wants('whatsapp')) waStatus = 'off';
      else {
        waStatus = await whatsAppAlert(admin, person as WaPerson, m, ar, head);
        sentWa = waStatus === 'sent';
        if (sentWa) out.whatsapped++;
      }

      await admin
        .from('alerts')
        .update({ delivered_at: now.toISOString(), sent_push: sentPush, sent_whatsapp: sentWa, whatsapp_status: waStatus })
        .in(
          'id',
          m.alerts.map((a) => a.id),
        );
      await phCapture(
        m.alerts.map((a) => ({ distinctId: profileId, event: 'alert_delivered', properties: { kind: a.kind, push: sentPush, whatsapp: waStatus, grouped } })),
      );
      await admin.from('activity_log').insert(
        m.alerts.map((a) => ({
          actor_type: 'muntej',
          subject_id: a.subject_id ?? a.profile_id,
          task_id: a.task_id,
          action: 'alert_sent',
          summary: `Alert to ${person?.full_name ?? 'someone'}: ${a.title}`,
          summary_ar: `تنبيه لـ ${person?.full_name_ar ?? person?.full_name ?? 'شخص'}: ${a.title_ar ?? a.title}`,
          reason: `${a.kind} (push: ${sentPush ? 'sent' : 'not sent'}${grouped ? ', grouped' : ''}, WhatsApp: ${waStatus})`,
        })),
      );
    }
  }
  return out;
}

type WaPerson = { id: string; full_name: string; full_name_ar: string | null; phone: string; wa_last_inbound_at: string | null };

/** An alert on WhatsApp. Inside the 24 h window: a decision / finished work comes with its buttons (Approve, Decline,
 *  Send back…), anything else as text. Outside it Meta allows only templates: act-now alerts go as the "something
 *  needs you" template (its button brings the cards); the rest wait for the next report. */
async function whatsAppAlert(
  admin: SupabaseClient,
  person: WaPerson,
  m: { alerts: PendingAlert[]; title: string; body: string },
  ar: boolean,
  /** «T2 · مهمتك» for a task's message ('' when neither applies): every WhatsApp form carries it (reviewer, 10 Nov) */
  head: (taskId: string | null | undefined) => string = () => '',
): Promise<'sent' | 'error' | 'outside_window'> {
  const pre = (taskId: string | null | undefined, text: string) => (head(taskId) ? rtl(ar, `*${head(taskId)}*\n${text}`) : text);
  if (!inWindow(person.wa_last_inbound_at)) {
    if (!m.alerts.some((a) => !NO_TEMPLATE_KINDS.has(a.kind) && (EXCEPTION_KINDS.has(a.kind) || WIN_KINDS.has(a.kind) || URGENT_WHEN_HIGH.has(a.kind)))) return 'outside_window';
    const name = ((ar && person.full_name_ar) || person.full_name || '').split(' ')[0];
    return (await waTemplate(person.phone, ACTION_TEMPLATE(), ar ? 'ar' : 'en', [name, m.title], 'act:')) ? 'sent' : 'error';
  }
  // the cards for exactly these alerts (a decision without a task: every pending decision)
  const about = (kind: AlertKind) => m.alerts.filter((a) => a.kind === kind);
  const decided = about('decision_waiting');
  const reviewed = new Set(about('new_submission').map((a) => a.task_id));
  // decisions and reviews come as cards with their buttons, even when other updates arrived in the same minute
  // (an employee answering "more time", "help" and "done" at once used to turn the cards into one plain text)
  // tasks found in their tools come as those tasks' own cards (✅ اعتمد / ✖️ تجاهل), never a bare count (owner, 10 Nov:
  // «لقيت مهمة وحدة لك» → «ايه هي؟» and the chat didn't know)
  const toolsFound = about('tools_found').length > 0;
  const all = decided.length || reviewed.size ? await needsYouCards(admin, person.id, ar) : [];
  const cards = all.filter(
    (c) =>
      (c.kind === 'decision' && decided.some((a) => !a.task_id || a.task_id === c.taskId)) ||
      (c.kind === 'review' && reviewed.has(c.taskId ?? null)),
  );
  // exactly the items the alert named (kept in its key), never the newest waiting ones (reviewer, 10 Nov)
  const found = toolsFound ? await toolCardsFor(admin, [...new Set(about('tools_found').flatMap((a) => foundItemIds(a.dedupe_key)))], ar) : [];
  const toolCards = found.slice(0, 3);
  let ok = true;
  for (const c of cards.slice(0, 3)) ok = (await waButtons(person.phone, pre(c.taskId, c.body), c.buttons)) && ok;
  for (const c of toolCards) ok = (await waButtons(person.phone, pre(null, c.body), c.buttons)) && ok;
  const toolsLeft = found.length - toolCards.length;
  if (toolCards.length && toolsLeft > 0)
    ok = (await sendWhatsApp(person.phone, rtl(ar, ar ? `و${toolsLeft} غيرها من أدواتك: قل «وش يحتاجني» أو افتح منتج ← الرئيسية ← «يحتاجك»` : `+${toolsLeft} more from your tools: say "what needs me" or open Muntej → Home → "Needs you"`))) && ok;
  const carded = (a: PendingAlert) =>
    (a.kind === 'tools_found' && toolCards.length > 0) ||
    (cards.length > 0 && (a.kind === 'decision_waiting' || (a.kind === 'new_submission' && cards.some((c) => c.taskId === a.task_id))));
  // a question / comment / call for help about a task comes with «💬 رد عليه»: the next message goes back to them
  // (Nouran, 9 Nov, N17/N21: "I tried to answer it over WhatsApp… nothing changed on the employee side")
  // «✍️ جاوب» for questions: testers first (task_answers); the others keep «💬 رد عليه» on them
  const answersOn = (await admin.rpc('feature_on_for', { p_key: 'task_answers', p_profile: person.id })).data === true;
  const REPLYABLE = new Set<AlertKind>(answersOn ? ['task_comment', 'escalated'] : ['detail_asked', 'task_comment', 'escalated']);
  const replyable = m.alerts.filter((a) => REPLYABLE.has(a.kind) && !!a.task_id && !carded(a)).slice(0, 3);
  for (const a of replyable) {
    const body = `*${(ar ? a.title_ar : null) ?? a.title}*\n${(ar ? a.body_ar : null) ?? a.body ?? ''}`.trim();
    ok = (await waButtons(person.phone, pre(a.task_id, body), [{ id: `cm:${a.task_id}`, title: ar ? '💬 رد عليه' : '💬 Reply' }])) && ok;
  }
  // a question about a task (due date, definition of done, budget): its own card, and «✍️ جاوب» fills it in on the
  // task (owner, 10 Nov: "those questions I want to be able to answer them over whats app")
  const questions = answersOn ? m.alerts.filter((a) => a.kind === 'detail_asked' && !!a.task_id && !!askedWhat(a)).slice(0, 6) : [];
  for (const a of questions) {
    const body = `*${(ar ? a.title_ar : null) ?? a.title}*\n${(ar ? a.body_ar : null) ?? a.body ?? ''}`.trim();
    ok = (await waButtons(person.phone, pre(a.task_id, body), [{ id: `da:${a.task_id}:${askedWhat(a)}`, title: ar ? '✍️ جاوب' : '✍️ Answer' }])) && ok;
  }
  // the doer asks you to cancel a task you gave: settle it right here (owner, 10 Nov; reviewer: never a plain notice)
  const cancelAsks = m.alerts.filter((a) => a.kind === 'cancel_asked' && !!a.task_id).slice(0, 3);
  for (const a of cancelAsks) {
    const body = `*${(ar ? a.title_ar : null) ?? a.title}*\n${(ar ? a.body_ar : null) ?? a.body ?? ''}`.trim();
    ok =
      (await waButtons(person.phone, pre(a.task_id, body), [
        { id: `xc:${a.task_id}`, title: ar ? '✕ ألغها' : '✕ Cancel it' },
        { id: `xk:${a.task_id}`, title: ar ? '👍 خلّها' : '👍 Keep it' },
      ])) && ok;
  }
  // «يبدو إن «X» خلصت: ردّ فيصل «أرسلته» الثلاثاء 10:14. نقفّلها؟» (owner, 4 Dec 2026): two buttons with their own ids
  // (R123); a tap checks the note again (R133)
  const looksDone = m.alerts.filter((a) => a.kind === 'done_evidence' && !!evidenceNoteId(a.dedupe_key)).slice(0, 3);
  for (const a of looksDone) {
    const note = evidenceNoteId(a.dedupe_key)!;
    const body = `✓ *${(ar ? a.title_ar : null) ?? a.title}*\n${(ar ? a.body_ar : null) ?? a.body ?? ''}`.trim();
    ok =
      (await waButtons(person.phone, pre(a.task_id, rtl(ar, body)), [
        { id: `evc:${note}`, title: ar ? 'قفّلها ✓' : 'Close it ✓' },
        { id: `evk:${note}`, title: ar ? 'لا، باقية' : 'No, still open' },
      ])) && ok;
  }
  // late-task cards (escalation matrix, backlog 3.00b): exactly the cards the alert names (R116). One: the card with its
  // buttons. Several: ONE list message «خالد عنده 3 مهام متأخرة», a row per task opening its card (R121)
  const escAlerts = m.alerts.filter((a) => a.kind === 'escalation' && escalationDecisionIds(a.dedupe_key).length > 0);
  const escSent: PendingAlert[] = [];
  // «💬 X يسأل عن «Y»» (a manager's «اسأله عني» on a late-task card): the doer answers right here (R91), each button its
  // own id (R123)
  for (const a of m.alerts.filter((x) => x.kind === 'escalation' && /^esc_ask:/.test(x.dedupe_key ?? '') && !!x.task_id)) {
    const body = `*${(ar ? a.title_ar : null) ?? a.title}*\n${(ar ? a.body_ar : null) ?? a.body ?? ''}`.trim();
    ok =
      (await waButtons(person.phone, pre(a.task_id, rtl(ar, body)), [
        { id: `h:done:${a.task_id}`, title: ar ? '✅ خلصت' : '✅ Done' },
        { id: `h:need_time:${a.task_id}`, title: ar ? '⏳ أحتاج وقت زيادة' : '⏳ Need more time' },
        { id: `h:blocked:${a.task_id}`, title: ar ? '🆘 أحتاج مساعدة' : '🆘 I need help' },
      ])) && ok;
    escSent.push(a);
  }
  for (const a of escAlerts) {
    const ids = escalationDecisionIds(a.dedupe_key);
    const list = await escalationCardsFor(admin, ids, [person.id], ar);
    if (!list.length) continue;
    escSent.push(a);
    if (list.length === 1) {
      ok = (await waButtons(person.phone, pre(list[0].taskId, list[0].body), list[0].buttons)) && ok;
      continue;
    }
    // one row per card, its own id (R123), its task's name whole (R134) and what the alert said about it
    // 9 rows at most, then «📋 شوف الباقي» on the saved refs of this first list (R121, R122); the header carries «T2 · …»
    const rows = await escalationListRows(admin, person.id, list, ar);
    ok = (await waList(person.phone, pre(null, rtl(ar, `*${(ar ? a.title_ar : null) ?? a.title}*\n${ar ? 'اختر مهمة وقرّر فيها' : 'Pick one to decide'}`)), ar ? '📋 المهام' : '📋 Tasks', rows)) && ok;
  }
  const rest = m.alerts.filter((a) => !carded(a) && !replyable.includes(a) && !questions.includes(a) && !cancelAsks.includes(a) && !looksDone.includes(a) && !escSent.includes(a));
  if (rest.length) {
    const line = (a: PendingAlert) => (ar ? a.title_ar : null) ?? a.title;
    const text = rest.length === m.alerts.length ? rtl(ar, `*${m.title}*\n${m.body}`) : rest.length === 1 ? pre(rest[0].task_id, `*${line(rest[0])}*\n${(ar ? rest[0].body_ar : null) ?? rest[0].body}`) : pre(null, rest.map(line).join('\n'));
    ok = (await sendWhatsApp(person.phone, text)) && ok;
  }
  return ok ? 'sent' : 'error';
}

/** Push for a follow-up step: same channel switch and quiet hours as alerts. Returns when to retry if held. */
export function followupHold(p: Prefs | undefined, now: Date): { skip: boolean; until: Date | null } {
  if (p?.channels?.push === false) return { skip: true, until: null };
  return { skip: false, until: quietUntil(p?.quiet_hours, now) };
}
