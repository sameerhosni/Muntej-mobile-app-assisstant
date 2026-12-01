// The moment a task goes late (owner, 1 Dec 2026: "if I have a task and it's already late I should receive a
// notification … at the same time, on the app or WhatsApp or both, per the settings"). Runs every minute from
// send-followups: a task whose due time passed in the last LOOKBACK minutes gets ONE reminder for the person doing
// it (a followup row, sent in the same run on push + WhatsApp) and ONE line for whoever gave it (alert task_late).
// Key `late:<task>:<due>` in autopilot_marks, so it's once per due date; the autopilot's 2 morning reminders and the
// manager decision after them stay as they were (they use their own `chase:` keys).
// Only tasks that went late in the last LOOKBACK minutes: turning this on never sends a burst for old late work.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

const LOOKBACK_MIN = 30;
const ACTIVE = ['assigned', 'in_progress', 'blocked', 'returned'];

/** «اليوم ٤:٠٠م» / «الاثنين 30 نوفمبر ٤:٠٠م» in Riyadh time */
export function dueText(iso: string, ar: boolean, now = Date.now()) {
  const tz = { timeZone: 'Asia/Riyadh' } as const;
  const loc = ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB';
  const day = (ms: number) => new Date(ms).toLocaleDateString('en-CA', tz);
  const time = new Date(iso).toLocaleTimeString(loc, { ...tz, hour: 'numeric', minute: '2-digit', hour12: true });
  const sameDay = day(Date.parse(iso)) === day(now);
  const date = new Date(iso).toLocaleDateString(loc, { ...tz, weekday: 'long', day: 'numeric', month: 'short' });
  return sameDay ? `${ar ? 'اليوم' : 'today'} ${time}` : `${date} ${time}`;
}

/** the doer's words: the task's title is the notification title, the text says when it was due and what to do */
export function lateNowText(dueAt: string, self: boolean) {
  return self
    ? {
        message: `⏰ It was due ${dueText(dueAt, false)}. Done, or want a new date? Your call, I won't move it myself`,
        message_ar: `⏰ فات موعدها ${dueText(dueAt, true)}. خلصت؟ ولا تبي موعد جديد؟ القرار لك، ما أغيّر موعدها بنفسي`,
      }
    : {
        message: `⏰ It was due ${dueText(dueAt, false)}. Done, need more time, or need help?`,
        message_ar: `⏰ فات موعدها ${dueText(dueAt, true)}. خلصت، تبي وقت، ولا تحتاج مساعدة؟`,
      };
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

  let n = 0;
  for (const t of todo) {
    const owner = people.get(t.owner_id!);
    const key = `late:${t.id}:${t.due_at}`;
    // claim it first: two runs at once never both send (the key is unique)
    const { error: claim } = await admin.from('autopilot_marks').insert({ key, task_id: t.id, profile_id: t.owner_id });
    if (claim) continue;
    if (!owner || owner.status !== 'active' || owner.hidden) continue;
    const self = !t.assigner_id || t.assigner_id === owner.id;
    const mgr = owner.manager_id ?? t.assigner_id;
    if (!self && mgr && chaseOff.has(mgr)) continue;
    // the task's own plan already has a "it's due now" message at this time: that one goes (as a late reminder), not two
    const { count: planned } = await admin
      .from('followups')
      .select('id', { count: 'exact', head: true })
      .eq('task_id', t.id)
      .eq('recipient_id', owner.id)
      .in('status', ['scheduled', 'sent'])
      .gte('scheduled_at', new Date(Date.parse(t.due_at) - 15 * 60_000).toISOString())
      .lte('scheduled_at', now);
    if (!planned) await admin.from('followups').insert({ task_id: t.id, recipient_id: owner.id, scheduled_at: now, channel: 'push', status: 'scheduled', ...lateNowText(t.due_at, self) });
    n++;
    // whoever gave it hears it at the same time (grouped with others in the same run by deliverPending)
    const giver = !self && t.assigner_id ? people.get(t.assigner_id) : undefined;
    if (giver && giver.status === 'active' && !giver.hidden) {
      await admin.from('alerts').insert({
        profile_id: giver.id,
        kind: 'task_late',
        subject_id: owner.id,
        task_id: t.id,
        title: `"${t.title}" with ${first(owner, false)} passed its due time`,
        body: `It was due ${dueText(t.due_at, false, nowMs)}. I reminded ${first(owner, false)} on every channel they have.`,
        title_ar: `«${t.title}» عند ${first(owner, true)} فات موعدها`,
        body_ar: `كان موعدها ${dueText(t.due_at, true, nowMs)}. ذكّرته على كل وسيلة عنده.`,
        dedupe_key: key,
      });
    }
    await admin.from('activity_log').insert({
      actor_type: 'muntej',
      subject_id: owner.id,
      task_id: t.id,
      action: 'late_now',
      summary: `"${t.title}" passed its due time: reminded ${first(owner, false)}${giver ? ` and told ${first(giver, false)}` : ''}`,
      summary_ar: `«${t.title}» فات موعدها: ذكّرت ${first(owner, true)}${giver ? ` وبلّغت ${first(giver, true)}` : ''}`,
      reason: 'The task passed its due time',
    });
  }
  return n;
}
