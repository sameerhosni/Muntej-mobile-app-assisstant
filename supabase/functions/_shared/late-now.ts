// The moment a task goes late (owner, 1 Dec 2026: "if I have a task and it's already late I should receive a
// notification … at the same time, on the app or WhatsApp or both, per the settings"). Runs every minute from
// send-followups: a task whose due time passed in the last LOOKBACK minutes gets ONE reminder for the person doing
// it (a followup row, sent in the same run on push + WhatsApp) and ONE line for whoever gave it (alert task_late,
// worded before the outcome is known; send-followups corrects it when the reminder reached nobody).
// Key `late:<task>:<due>` in autopilot_marks, so it's once per due date, and it is the first of at most 2 (owner, 9 Dec 2026); the autopilot's morning reminder and the
// manager decision after them stay (they use their own `chase:` keys, and wait for the morning once this one went).
// Only tasks that went late in the last LOOKBACK minutes: turning this on never sends a burst for old late work.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { companyTags, consoleSeats } from './push.ts';
import { inWindow, pend, rtl, waButtons, waConfigured, waList, type WaRow } from './wa.ts';

export const LOOKBACK_MIN = 30;
const ACTIVE = ['assigned', 'in_progress', 'blocked', 'returned'];

/** Arabic counts: 1 مهمة · 2 مهمتين · 3–10 مهام · 11+ مهمة (R55) */
export const arTasks = (n: number) => (n === 1 ? 'مهمة وحدة' : n === 2 ? 'مهمتين' : n <= 10 ? `${n} مهام` : `${n} مهمة`);

/** «اليوم 4:00 م» / «الاثنين 30 نوف 4:00 م» in Riyadh time */
export function dueText(iso: string, ar: boolean, now = Date.now()) {
  const tz = { timeZone: 'Asia/Riyadh' } as const;
  const loc = ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB';
  const day = (ms: number) => new Date(ms).toLocaleDateString('en-CA', tz);
  const time = new Date(iso).toLocaleTimeString(loc, { ...tz, hour: 'numeric', minute: '2-digit', hour12: true });
  const sameDay = day(Date.parse(iso)) === day(now);
  const date = new Date(iso).toLocaleDateString(loc, { ...tz, weekday: 'long', day: 'numeric', month: 'short' });
  return sameDay ? `${ar ? 'اليوم' : 'today'} ${time}` : `${date} ${time}`;
}

/** the doer's words, written when it is SENT (a reminder held for quiet hours still says when it was due) */
export function lateNowText(dueAt: string, self: boolean, now = Date.now()) {
  return self
    ? {
        message: `⏰ It was due ${dueText(dueAt, false, now)}. Done, or want a new date? Your call, I won't move it myself`,
        message_ar: `⏰ فات موعدها ${dueText(dueAt, true, now)}. خلصت؟ ولا تبي موعد جديد؟ القرار لك، ما أغيّر موعدها بنفسي`,
      }
    : {
        message: `⏰ It was due ${dueText(dueAt, false, now)}. Done, need more time, or need help?`,
        message_ar: `⏰ فات موعدها ${dueText(dueAt, true, now)}. خلصت، تبي وقت، ولا تحتاج مساعدة؟`,
      };
}

/** a late task's WhatsApp card (title, when it was due, 3 buttons), for the reminder and for a tap on «lt:<task>» */
export async function lateCardWa(admin: SupabaseClient, profileId: string, taskId: string, title: string, text: string, ar: boolean, self: boolean, snooze = false): Promise<string> {
  if (!waConfigured()) return 'not_configured';
  // the super admin's console seat: never WhatsApp (as notify.ts and sendPush)
  if ((await consoleSeats(admin, [profileId])).has(profileId)) return 'console';
  const { data: p } = await admin.from('profiles').select('phone, wa_last_inbound_at').eq('id', profileId).maybeSingle();
  if (!p?.phone) return 'not_connected';
  if (!inWindow(p.wa_last_inbound_at as string | null)) return 'outside_window';
  // «T2 · …» when the login has two companies (R95)
  const company = (await companyTags(admin, [profileId])).get(profileId) ?? '';
  // from the 2nd reminder (escalation matrix, owner 2 Dec 2026): the same three answers + «🔕 ذكّرني بعدين» as two rows
  // (2 hours / the next working morning 8:00). WhatsApp allows 3 buttons, so it's one list; every row its own id (R123)
  if (snooze && !self) {
    const rows = snoozeRows(taskId, ar);
    return (await waList(p.phone as string, rtl(ar, `${company ? `*${company}*\n` : ''}*⏰ ${title}*\n${text}`), ar ? 'اختر' : 'Choose', rows)) ? 'sent' : 'error';
  }
  const buttons = self
    ? [
        { id: `h:done:${taskId}`, title: ar ? '✅ خلصت' : '✅ Done' },
        { id: `nd:${taskId}`, title: ar ? '📅 موعد جديد' : '📅 New date' },
        { id: `c:${await pend(admin, profileId, { brief_cancel: taskId })}`, title: ar ? '🛑 ألغها' : '🛑 Cancel it' },
      ]
    : [
        { id: `h:done:${taskId}`, title: ar ? '✅ خلصت' : '✅ Done' },
        { id: `h:need_time:${taskId}`, title: ar ? '⏳ أبي وقت' : '⏳ Need time' },
        { id: `h:blocked:${taskId}`, title: ar ? '🆘 أبي مساعدة' : '🆘 Need help' },
      ];
  return (await waButtons(p.phone as string, rtl(ar, `${company ? `*${company}*\n` : ''}*⏰ ${title}*\n${text}`), buttons)) ? 'sent' : 'error';
}

/** «بكرة 8:00» when the next working morning is tomorrow, else its day («الأحد 8:00»: Thursday → Sunday) */
export function morningLabel(ar: boolean, now = Date.now()) {
  const R = 3 * 3_600_000;
  const day = (ms: number) => new Date(ms + R).toISOString().slice(0, 10);
  const l = new Date(now + R);
  l.setUTCHours(8, 0, 0, 0);
  let m = l.getTime() - R + 86_400_000;
  while ([5, 6].includes(new Date(m + R).getUTCDay())) m += 86_400_000;
  if (day(m) === day(now + 86_400_000)) return ar ? 'بكرة 8:00' : 'tomorrow 8:00';
  return `${new Date(m).toLocaleDateString(ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { timeZone: 'Asia/Riyadh', weekday: 'long' })} 8:00`;
}

/** a late reminder's five answers as list rows: done · need time · need help · 🔕 2 hours · 🔕 the next morning */
export function snoozeRows(taskId: string, ar: boolean): WaRow[] {
  const rows: WaRow[] = [
    { id: `h:done:${taskId}`, title: ar ? '✅ خلصت' : '✅ Done' },
    { id: `h:need_time:${taskId}`, title: ar ? '⏳ أحتاج وقت زيادة' : '⏳ Need more time', description: ar ? 'تطلب موعد جديد من اللي عطاك المهمة' : 'Ask whoever gave you the task for a new date' },
    { id: `h:blocked:${taskId}`, title: ar ? '🆘 أحتاج مساعدة' : '🆘 I need help' },
    { id: `sz:2h:${taskId}`, title: ar ? '🔕 ذكّرني بعد ساعتين' : '🔕 Remind me in 2 hours', description: ar ? 'أذكّرك وقتها، والتبليغ عن التأخير يمشي في موعده' : 'I remind you then; the late-task alerts still go on time' },
    { id: `sz:tm:${taskId}`, title: ar ? `🔕 ذكّرني ${morningLabel(true)}` : `🔕 ${morningLabel(false).replace(/^t/, 'T')}`, description: ar ? 'أذكّرك وقتها، والتبليغ عن التأخير يمشي في موعده' : 'I remind you then; the late-task alerts still go on time' },
  ];
  return rows.filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
}

/** the giver's line about this late task, while it hasn't gone out: what really happened to the reminder. `release` sends
 *  it in this run. Nothing to correct (already sent, or no giver) = false */
export async function giverLine(admin: SupabaseClient, taskId: string, dueAt: string, words: Record<string, string>, release = true): Promise<boolean> {
  const { data } = await admin
    .from('alerts')
    .update({ ...words, ...(release ? { deliver_after: null } : {}) })
    .eq('dedupe_key', `late:${taskId}:${dueAt}`)
    .is('delivered_at', null)
    .select('id');
  return !!data?.length;
}

type T = { id: string; title: string; owner_id: string | null; assigner_id: string | null; due_at: string; status: string };
type P = { id: string; full_name: string | null; full_name_ar: string | null; manager_id: string | null; status: string; hidden: boolean | null };

/** plans this minute's "just went late" reminders; returns how many tasks */
export async function planLateNow(admin: SupabaseClient, nowMs = Date.now()): Promise<number> {
  const now = new Date(nowMs).toISOString();
  const from = new Date(nowMs - LOOKBACK_MIN * 60_000).toISOString();
  const { data: tasks, error } = await admin
    .from('tasks')
    .select('id, title, owner_id, assigner_id, due_at, status')
    .in('status', ACTIVE)
    .gt('due_at', from)
    .lte('due_at', now)
    .not('owner_id', 'is', null)
    .limit(500);
  if (error) throw error;
  const list = (tasks ?? []) as T[];
  if (!list.length) return 0;
  const keys = list.map((t) => `late:${t.id}:${t.due_at}`);
  const { data: done } = await admin.from('autopilot_marks').select('key').in('key', keys);
  const seen = new Set((done ?? []).map((m) => m.key as string));
  const todo = list.filter((t) => !seen.has(`late:${t.id}:${t.due_at}`));
  if (!todo.length) return 0;
  const ids = [...new Set(todo.flatMap((t) => [t.owner_id, t.assigner_id]).filter((x): x is string => !!x))];
  const { data: ppl } = await admin.from('profiles').select('id, full_name, full_name_ar, manager_id, status, hidden').in('id', ids);
  const people = new Map(((ppl ?? []) as P[]).map((p) => [p.id, p]));
  // a manager who switched "chase late work" off (Autopilot settings) keeps it off for their people
  const mgrIds = [...new Set(todo.map((t) => people.get(t.owner_id!)?.manager_id ?? t.assigner_id).filter((x): x is string => !!x))];
  const { data: ap } = mgrIds.length ? await admin.from('autopilot_prefs').select('profile_id, rules').in('profile_id', mgrIds) : { data: [] };
  const chaseOff = new Set(((ap ?? []) as { profile_id: string; rules: Record<string, boolean> | null }[]).filter((r) => r.rules?.chase_late === false).map((r) => r.profile_id));
  const first = (p: P | undefined, ar: boolean) => (((ar && p?.full_name_ar) || p?.full_name || '') as string).split(' ')[0];
  // still here: invited (pending) people too — they may have WhatsApp, and if nothing reaches them the giver hears it
  const reachable = (p: P | undefined) => !!p && (p.status === 'active' || p.status === 'pending') && !p.hidden;

  let n = 0;
  for (const t of todo) {
    const owner = people.get(t.owner_id!);
    if (!reachable(owner)) continue;
    const key = `late:${t.id}:${t.due_at}`;
    const self = !t.assigner_id || t.assigner_id === owner!.id;
    const mgr = owner!.manager_id ?? t.assigner_id;
    if (!self && mgr && chaseOff.has(mgr)) continue;
    // claim it first: two runs at once never both send (the key is unique)
    const { error: claim } = await admin.from('autopilot_marks').insert({ key, task_id: t.id, profile_id: t.owner_id });
    if (claim) continue;
    // the task's own plan already has its "it's due" step at this time: that one goes (re-worded as the late
    // reminder by send-followups), not two
    const { count: planned } = await admin
      .from('followups')
      .select('id', { count: 'exact', head: true })
      .eq('task_id', t.id)
      .eq('recipient_id', owner!.id)
      .in('status', ['scheduled', 'sent'])
      // (only what comes at or after the due time: a message before it is not the late reminder)
      .gte('scheduled_at', t.due_at)
      .lte('scheduled_at', now);
    if (!planned) await admin.from('followups').insert({ task_id: t.id, recipient_id: owner!.id, scheduled_at: now, channel: 'push', status: 'scheduled', ...lateNowText(t.due_at, self, nowMs) });
    n++;
    // whoever gave it hears it at the same time. Worded before the reminder went: it says what Saree3 does, not what
    // happened; if the reminder reaches nobody, send-followups rewrites this same alert (or adds one if already sent)
    const giver = !self && t.assigner_id ? people.get(t.assigner_id) : undefined;
    if (giver && giver.status === 'active' && !giver.hidden) {
      await admin.from('alerts').insert({
        profile_id: giver.id,
        kind: 'task_late',
        subject_id: owner!.id,
        task_id: t.id,
        title: `"${t.title}" with ${first(owner, false)} passed its due time`,
        body: `It was due ${dueText(t.due_at, false, nowMs)}. I'm following it up with ${first(owner, false)}.`,
        title_ar: `«${t.title}» عند ${first(owner, true)} فات موعدها`,
        body_ar: `كان موعدها ${dueText(t.due_at, true, nowMs)}. أتابعها معه.`,
        dedupe_key: key,
        // waits for the reminder's outcome (sendLate frees it in the same run, with the truth in it); if the reminder is
        // itself held, the giver still hears it after 3 minutes (QA, 2 Dec 2026: two lines when a translation held it)
        deliver_after: new Date(nowMs + 3 * 60_000).toISOString(),
      });
    }
    await admin.from('activity_log').insert({
      actor_type: 'muntej',
      subject_id: owner!.id,
      task_id: t.id,
      action: 'late_now',
      summary: `"${t.title}" passed its due time: reminding ${first(owner, false)}${giver ? `, told ${first(giver, false)}` : ''}`,
      summary_ar: `«${t.title}» فات موعدها: أذكّر ${first(owner, true)}${giver ? `، وبلّغت ${first(giver, true)}` : ''}`,
      reason: 'The task passed its due time',
    });
  }
  return n;
}
