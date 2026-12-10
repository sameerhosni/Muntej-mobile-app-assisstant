// The escalation matrix (backlog 3.00b; owner 1–2 Dec 2026, docs/escalation-matrix.md, pictures docs/late-journey-*.png).
// Runs every minute from send-followups, after the due-time reminder (late-now.ts) and the autopilot's two morning
// reminders. A late task someone else gave climbs, counted in working mornings (8:00 Riyadh, Sun–Thu; Fri/Sat never
// count) since its due time:
//   2  no reply from the doer      → Level 1: a card for the GIVER (⏳ give 2 days · 🔁 move · ⬆️ escalate now)
//   3  still open (settings: l2)   → Level 2: the DOER's manager (doer in the giver's team → the giver's manager; nobody
//                                    above → the escalation contact, else the admin). Doer and giver told «بلّغت سعد»
//   7  still open (settings: l3)   → Level 3: the next level up + the escalation contact. Not after «✋ أتابعها أنا»
//   missed a new date it was given → Level 2 the morning after it
//   «⬆️ صعّدها الحين» on Level 1   → Level 2 now, whatever the day or hour
// A task you gave yourself gets reminders only. A snooze never stops it. Outside working hours nothing climbs: the step
// waits for the next working morning 8:00. Each step is claimed first (task_escalations' unique key: a run twice, or
// two runs at once, never send twice — R76), logged in activity_log (R72), and several steps for one person in one run
// go out as ONE message («خالد عنده 3 مهام متأخرة»). Testers first (features.escalation, R69): tasks whose giver tests.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { arTasks } from './late-now.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RIYADH = 3 * HOUR;
const ACTIVE = ['assigned', 'in_progress', 'blocked', 'returned'];
const DEFAULT_TASK_HOURS = 4;

// ─── Saudi working time ─────────────────────────────────────────────────────────
const isWorkDay = (t: number) => ![5, 6].includes(new Date(t + RIYADH).getUTCDay());
/** Sun–Thu, 08:00–17:00 Riyadh */
export function inWorkingHours(t: number) {
  const h = new Date(t + RIYADH).getUTCHours();
  return isWorkDay(t) && h >= 8 && h < 17;
}
/** the working mornings (08:00 Riyadh, Sun–Thu) after `from`, up to and including `to` */
export function workingMornings(from: number, to: number) {
  const l = new Date(from + RIYADH);
  l.setUTCHours(8, 0, 0, 0);
  let m = l.getTime() - RIYADH;
  if (m <= from) m += DAY;
  let n = 0;
  for (let i = 0; m <= to && i < 400; i++, m += DAY) if (isWorkDay(m)) n++;
  return n;
}
/** 17:00 Riyadh, `days` working days after `from` (as riyadh_working_days_ahead in SQL) */
export function workingDaysAhead(from: number, days: number) {
  const l = new Date(from + RIYADH);
  l.setUTCHours(17, 0, 0, 0);
  let m = l.getTime() - RIYADH;
  for (let n = 0; n < days; ) {
    m += DAY;
    if (isWorkDay(m)) n++;
  }
  return m;
}
/** 08:00 Riyadh on the next working day («بكرة 8:00», Thursday → Sunday; as riyadh_next_morning in SQL) */
export function nextMorning(from: number) {
  const l = new Date(from + RIYADH);
  l.setUTCHours(8, 0, 0, 0);
  let m = l.getTime() - RIYADH + DAY;
  while (!isWorkDay(m)) m += DAY;
  return m;
}

// ─── words ──────────────────────────────────────────────────────────────────────
/** «يوم عمل» · «يومين عمل» · «3 أيام عمل» · «11 يوم عمل» (R55) */
export const arWorkDays = (n: number) => (n === 1 ? 'يوم عمل' : n === 2 ? 'يومين عمل' : n <= 10 ? `${n} أيام عمل` : `${n} يوم عمل`);
export const enWorkDays = (n: number) => `${n} working day${n === 1 ? '' : 's'}`;
/** «متأخرة» / «متأخرتين» after a count of tasks (R55) */
export const lateAr = (n: number) => (n === 2 ? 'متأخرتين' : 'متأخرة');
/** when the next level comes, said in the reminder: «بكرة» / «بعد يومين» / «بعد 3 أيام عمل» */
export function whenNext(left: number, ar: boolean) {
  if (left <= 0) return ar ? 'اليوم' : 'today';
  if (left === 1) return ar ? 'بكرة' : 'tomorrow';
  if (left === 2) return ar ? 'بعد يومين' : 'in 2 working days';
  return ar ? `بعد ${arWorkDays(left)}` : `in ${enWorkDays(left)}`;
}
/** «الأحد 7 ديس 5:00 م», Riyadh time, Gregorian, 0–9 (R56) */
export function whenText(ms: number, ar: boolean) {
  const f = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(ar ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { ...o, timeZone: 'Asia/Riyadh' }).format(new Date(ms));
  return `${f({ weekday: 'long', day: 'numeric', month: 'short' })} ${f({ hour: 'numeric', minute: '2-digit', hour12: true })}`;
}
/** what the reminders did, from the data (R1): only the ones really sent count (R170) */
function remindedText(n: number, replied: boolean, ar: boolean) {
  const r = ar
    ? n === 0 ? 'ولا تذكير وصله' : n === 1 ? 'ذكّرته مرة' : n === 2 ? 'ذكّرته مرتين' : `ذكّرته ${n} مرات`
    : n === 0 ? 'None of my reminders reached them' : `I reminded them ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}`;
  const tail = replied ? (ar ? '، ورد بس للحين ما خلصت' : '. They replied, but it is still not done') : n === 0 ? '' : ar ? ' وما رد' : ', and they didn’t reply';
  return `${r}${tail}.`;
}

/** what the person above can do, as the card's buttons do it (✋ / 💬 / 🔁) */
function stepIn(help: { p: Person; free: number } | null, doerEn: string, doerAr: string, ar: boolean) {
  if (ar)
    return help
      ? `تقدر تتابعها بنفسك، أو تسأل ${doerAr} وين وصلت، أو تنقلها لـ${first(help.p, true)} (عنده ${Math.round(help.free)} ساعة فاضية هالأسبوع)`
      : `تقدر تتابعها بنفسك، أو تسأل ${doerAr} وين وصلت`;
  return help
    ? `You can follow it up yourself, ask ${doerEn} where it is, or move it to ${first(help.p, false)} (${Math.round(help.free)} free hours this week)`
    : `You can follow it up yourself, or ask ${doerEn} where it is`;
}

// ─── who ────────────────────────────────────────────────────────────────────────
type Person = { id: string; full_name: string; full_name_ar: string | null; manager_id: string | null; status: string; hidden: boolean | null; account_id: string; weekly_capacity_hours: number | null; role: string; user_id: string | null };
const first = (p: Person | undefined, ar: boolean) => (((ar && p?.full_name_ar) || p?.full_name || '') as string).split(' ')[0];
type Settings = { l2: number; l3: number; max: number };

/** is the ladder on for whoever gave the task (testers first) */
export async function escalationOn(admin: SupabaseClient, giverId: string | null | undefined, cache?: Map<string, boolean>): Promise<boolean> {
  if (!giverId) return false;
  if (cache?.has(giverId)) return cache.get(giverId)!;
  const on = (await admin.rpc('feature_on_for', { p_key: 'escalation', p_profile: giverId })).data === true;
  cache?.set(giverId, on);
  return on;
}

/** the company's ladder days for each account */
export async function settingsFor(admin: SupabaseClient, accountIds: string[]): Promise<Map<string, Settings>> {
  const ids = [...new Set(accountIds.filter(Boolean))];
  const { data } = ids.length ? await admin.from('accounts').select('id, escalation_l2_days, escalation_l3_days, max_new_dates').in('id', ids) : { data: [] };
  return new Map(
    ((data ?? []) as { id: string; escalation_l2_days: number | null; escalation_l3_days: number | null; max_new_dates: number | null }[]).map((a) => [
      a.id,
      { l2: a.escalation_l2_days ?? 3, l3: a.escalation_l3_days ?? 7, max: a.max_new_dates ?? 2 },
    ]),
  );
}

/** the people a level goes to (SQL escalation_targets: the routing rules live in one place) */
async function targets(admin: SupabaseClient, taskId: string, level: 2 | 3): Promise<string[]> {
  const { data, error } = await admin.rpc('escalation_targets', { p_task: taskId, p_level: level });
  if (error) throw error;
  return ((data ?? []) as string[]).filter(Boolean);
}

/** who a person told is to the doer, from the routing (R1: «مديره» only when they really are): the doer's own
 *  manager · someone above that manager · the company's late-work contact · the admin fallback · other */
export type WhoRole = 'manager' | 'above' | 'contact' | 'admin' | 'other';
export async function whoRole(admin: SupabaseClient, targetId: string, doerId: string): Promise<WhoRole> {
  const { data: d } = await admin.from('profiles').select('manager_id, account_id').eq('id', doerId).maybeSingle();
  if (!d) return 'other';
  if (d.manager_id === targetId) return 'manager';
  const { data: acc } = await admin.from('accounts').select('escalation_contact_id').eq('id', d.account_id).maybeSingle();
  if (acc?.escalation_contact_id === targetId) return 'contact';
  let cur = d.manager_id as string | null;
  for (let i = 0; i < 12 && cur; i++) {
    const { data: p } = await admin.from('profiles').select('manager_id').eq('id', cur).maybeSingle();
    cur = (p?.manager_id as string | null) ?? null;
    if (cur === targetId) return 'above';
  }
  const { data: tp } = await admin.from('profiles').select('role').eq('id', targetId).maybeSingle();
  return tp?.role === 'admin' ? 'admin' : 'other';
}
/** the name with who they are: «مديره نورة» / «نورة (فوق مديره)» / «نورة (مسؤول متابعة التأخير)» / «نورة (مدير الشركة)»;
 *  `you`: said to the doer («مديرك») */
export function whoText(name: string, role: WhoRole | null | undefined, ar: boolean, you = false): string {
  if (ar)
    return role === 'manager' ? `${you ? 'مديرك' : 'مديره'} ${name}` : role === 'above' ? `${name} (${you ? 'فوق مديرك' : 'فوق مديره'})` : role === 'contact' ? `${name} (مسؤول متابعة التأخير)` : role === 'admin' ? `${name} (مدير الشركة)` : name;
  return role === 'manager' ? `${name} (${you ? 'your' : 'their'} manager)` : role === 'above' ? `${name} (above ${you ? 'your' : 'their'} manager)` : role === 'contact' ? `${name} (the company’s late-work contact)` : role === 'admin' ? `${name} (the company admin)` : name;
}

/** the name a reminder says («لو ما رديت، بعد يومين أبلّغ مديرك سعد»): Level 2's first person, and who they are */
export async function nextUpName(admin: SupabaseClient, taskId: string): Promise<{ en: string; ar: string; role: WhoRole } | null> {
  const [id] = await targets(admin, taskId, 2).catch(() => [] as string[]);
  if (!id) return null;
  const { data } = await admin.from('profiles').select('full_name, full_name_ar').eq('id', id).maybeSingle();
  if (!data) return null;
  const { data: t } = await admin.from('tasks').select('owner_id').eq('id', taskId).maybeSingle();
  const role = t?.owner_id ? await whoRole(admin, id, t.owner_id as string).catch(() => 'other' as const) : 'other';
  return { en: (data.full_name as string).split(' ')[0], ar: ((data.full_name_ar as string | null) || (data.full_name as string)).split(' ')[0], role };
}

/** the teammate with the most free hours this week whom `actor` may give the task to (the doer's teammates first,
 *  else the actor's own team); none with room → null */
async function freest(admin: SupabaseClient, actor: string, doer: Person, hours: number): Promise<{ p: Person; free: number } | null> {
  const { data: allowed } = await admin.rpc('assignable_for', { p_actor: actor });
  const ids = ((allowed ?? []) as unknown[]).map((x) => (typeof x === 'string' ? x : (x as Record<string, string>).assignable_for)).filter((x) => x && x !== actor && x !== doer.id);
  if (!ids.length) return null;
  const { data: ppl } = await admin.from('profiles').select('id, full_name, full_name_ar, manager_id, status, hidden, account_id, weekly_capacity_hours, role, user_id').in('id', ids);
  const all = ((ppl ?? []) as Person[]).filter((p) => p.status === 'active' && !p.hidden && p.role !== 'super_admin');
  const mates = all.filter((p) => !!doer.manager_id && p.manager_id === doer.manager_id);
  const pool = mates.length ? mates : all.filter((p) => p.manager_id === actor);
  if (!pool.length) return null;
  const weekEnd = Date.now() + 7 * DAY;
  const { data: open } = await admin.from('tasks').select('owner_id, estimate_hours, due_at').in('owner_id', pool.map((p) => p.id)).in('status', ACTIVE);
  const load = new Map<string, number>();
  for (const t of (open ?? []) as { owner_id: string; estimate_hours: number | null; due_at: string | null }[])
    if (!t.due_at || Date.parse(t.due_at) <= weekEnd) load.set(t.owner_id, (load.get(t.owner_id) ?? 0) + (t.estimate_hours != null ? Number(t.estimate_hours) : DEFAULT_TASK_HOURS));
  let best: { p: Person; free: number } | null = null;
  for (const p of pool) {
    const cap = p.weekly_capacity_hours && p.weekly_capacity_hours > 0 ? Number(p.weekly_capacity_hours) : 40;
    const free = cap - (load.get(p.id) ?? 0);
    if (free - hours >= cap * 0.1 && (!best || free > best.free)) best = { p, free };
  }
  return best;
}

// ─── the run ────────────────────────────────────────────────────────────────────
type Task = { id: string; title: string; owner_id: string; assigner_id: string; status: string; due_at: string; estimate_hours: number | null };
type Esc = { id: string; task_id: string; due_at: string; owner_id: string; level: number; to_id: string; taken_by: string | null; created_at: string; told_ids: string[] };
export type Step = { task: string; level: number; to: string; reason: string };
type Card = { decisionId: string; taskId: string; doer: string; level: number; en: string; ar: string; lineEn: string; lineAr: string; bodyEn: string; bodyAr: string };
type Line = { escId: string; taskId: string; title: string; titleAr: string; body: string; bodyAr: string; doer: string };

const sameMs = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < 1000;

/** what a run that died part-way left behind (R76): a step claimed without its card is given back (the next run does it
 *  again), and a card still waiting whose holder got no message gets its own one now */
async function sweep(admin: SupabaseClient, now: number) {
  const since = new Date(now - 2 * DAY).toISOString();
  const stale = new Date(Date.now() - 5 * 60_000).toISOString();
  const { data: loose } = await admin.from('task_escalations').select('id').is('decision_id', null).lt('created_at', stale).gte('created_at', since).limit(200);
  for (const e of (loose ?? []) as { id: string }[]) {
    // a card made for this claim whose link-back failed: attach it, never a second card
    const { data: made } = await admin.from('decisions').select('id').filter('details->escalation->>escalation_id', 'eq', e.id).limit(1).maybeSingle();
    if (made) await admin.from('task_escalations').update({ decision_id: made.id }).eq('id', e.id);
    else await admin.from('task_escalations').delete().eq('id', e.id).is('decision_id', null);
  }
  const { data: rows } = await admin
    .from('task_escalations')
    .select('to_id, decision_id, owner_id, task_id, decision:decisions!inner(id, status, title, title_ar, recommendation, recommendation_ar, recommendation_reason, details)')
    .not('decision_id', 'is', null)
    .gte('created_at', since)
    .lt('created_at', stale)
    .eq('decision.status', 'pending')
    .limit(200);
  const list = (rows ?? []) as unknown as {
    to_id: string;
    decision_id: string;
    owner_id: string;
    task_id: string;
    decision: { title: string; title_ar: string | null; recommendation: string | null; recommendation_ar: string | null; recommendation_reason: string | null; details: { reason_ar?: string } | null };
  }[];
  if (!list.length) return;
  const { data: sentRows } = await admin
    .from('alerts')
    .select('dedupe_key')
    .eq('kind', 'escalation')
    .in('profile_id', [...new Set(list.map((r) => r.to_id))])
    .like('dedupe_key', 'escd:%')
    .gte('created_at', since);
  const keys = (sentRows ?? []).map((a) => a.dedupe_key as string);
  const missing = list.filter((r) => !keys.some((k) => k.startsWith(`escd:${r.to_id}:`) && k.includes(r.decision_id)));
  if (!missing.length) return;
  const { error } = await admin.from('alerts').upsert(
    missing.map((r) => ({
      profile_id: r.to_id,
      kind: 'escalation',
      subject_id: r.owner_id,
      task_id: r.task_id,
      title: r.decision.title,
      title_ar: r.decision.title_ar,
      body: [r.decision.recommendation_reason, r.decision.recommendation].filter(Boolean).join(' '),
      body_ar: [r.decision.details?.reason_ar, r.decision.recommendation_ar].filter(Boolean).join(' '),
      dedupe_key: `escd:${r.to_id}:${r.decision_id}`,
    })),
    { onConflict: 'dedupe_key', ignoreDuplicates: true },
  );
  if (error) console.error('escalation sweep', error.message);
}

export async function runEscalation(admin: SupabaseClient, opts: { now?: number; taskIds?: string[] } = {}): Promise<{ steps: Step[]; held: boolean; cards: number; lines: number }> {
  const now = opts.now ?? Date.now();
  const hours = inWorkingHours(now);

  // «⬆️ صعّدها الحين» taps waiting for their Level 2 (any day, any hour)
  let escNowQ = admin
    .from('decisions')
    .select('id, task_id, details, resolved_at, resolved_by')
    .eq('status', 'approved')
    .filter('details->>answer', 'eq', 'escalate')
    .gte('resolved_at', new Date(now - 7 * DAY).toISOString())
    .limit(200);
  if (opts.taskIds?.length) escNowQ = escNowQ.in('task_id', opts.taskIds);
  const { data: escNowRows } = await escNowQ;
  const escNow = new Map<string, string>();
  // who tapped it: he gets no «بلّغت…» line for his own tap (R34)
  const tapper = new Map<string, string>();
  for (const d of (escNowRows ?? []) as { task_id: string; resolved_by: string | null; details: { escalation?: { due_at?: string } } }[])
    if (d.task_id && d.details?.escalation?.due_at) {
      escNow.set(d.task_id, d.details.escalation.due_at);
      if (d.resolved_by) tapper.set(d.task_id, d.resolved_by);
    }
  await sweep(admin, now);
  if (!hours && !escNow.size) return { steps: [], held: true, cards: 0, lines: 0 };

  // late tasks someone else gave (a task you gave yourself: reminders only)
  let q = admin
    .from('tasks')
    .select('id, title, owner_id, assigner_id, status, due_at, estimate_hours')
    .in('status', ACTIVE)
    .not('owner_id', 'is', null)
    .not('assigner_id', 'is', null)
    .lt('due_at', new Date(now - 12 * HOUR).toISOString())
    .gt('due_at', new Date(now - 45 * DAY).toISOString())
    .order('due_at')
    .limit(500);
  if (opts.taskIds?.length) q = q.in('id', opts.taskIds);
  else if (!hours) q = q.in('id', [...escNow.keys()]);
  const { data: rows, error } = await q;
  if (error) throw error;
  const on = new Map<string, boolean>();
  const tasks: Task[] = [];
  for (const t of (rows ?? []) as Task[]) if (t.assigner_id !== t.owner_id && (await escalationOn(admin, t.assigner_id, on))) tasks.push(t);
  if (!tasks.length) return { steps: [], held: !hours, cards: 0, lines: 0 };
  const ids = tasks.map((t) => t.id);
  const minDue = new Date(Math.min(...tasks.map((t) => Date.parse(t.due_at)))).toISOString();

  const [{ data: escRows }, { data: replies }, { data: decs }, { data: sent }, { data: snoozes }] = await Promise.all([
    admin.from('task_escalations').select('id, task_id, due_at, owner_id, level, to_id, taken_by, created_at, told_ids').in('task_id', ids),
    admin
      .from('activity_log')
      .select('task_id, actor_id, created_at, action')
      .in('task_id', ids)
      .eq('actor_type', 'user')
      .not('action', 'in', '(task_snoozed,escalation_answered,alert_sent)')
      .gte('created_at', minDue),
    admin.from('decisions').select('task_id, status, type, details').in('task_id', ids).in('status', ['pending', 'approved']),
    admin.from('followups').select('task_id, recipient_id, scheduled_at').in('task_id', ids).eq('status', 'sent').gte('scheduled_at', minDue),
    admin.from('task_snoozes').select('task_id, created_at').in('task_id', ids).gte('created_at', minDue),
  ]);
  const escs = (escRows ?? []) as Esc[];
  const peopleIds = new Set<string>();
  for (const t of tasks) peopleIds.add(t.owner_id).add(t.assigner_id);
  for (const e of escs) peopleIds.add(e.to_id);
  const people = new Map<string, Person>();
  const loadPeople = async (more: string[]) => {
    const need = more.filter((x) => x && !people.has(x));
    if (!need.length) return;
    const { data } = await admin.from('profiles').select('id, full_name, full_name_ar, manager_id, status, hidden, account_id, weekly_capacity_hours, role, user_id').in('id', need);
    for (const p of (data ?? []) as Person[]) people.set(p.id, p);
  };
  await loadPeople([...peopleIds]);
  const settings = await settingsFor(admin, tasks.map((t) => people.get(t.owner_id)?.account_id ?? ''));

  const steps: Step[] = [];
  const cards = new Map<string, Card[]>();
  const lines = new Map<string, Line[]>();
  const addLine = (to: string, l: Line) => lines.set(to, [...(lines.get(to) ?? []), l]);
  /** the same person: one seat, or two seats of one login (R34) */
  const sameLogin = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && (a === b || (!!people.get(a)?.user_id && people.get(a)?.user_id === people.get(b)?.user_id));

  // every message of this run goes out at the end, grouped per person, even when a task part-way threw (R76: a claimed
  // step never stays without its message; a crash between claim and card is undone by sweep() on the next run)
  try {
  for (const t of tasks) {
   try {
    const doer = people.get(t.owner_id);
    const giver = people.get(t.assigner_id);
    if (!doer || doer.status === 'deleted' || !giver) continue;
    const s = settings.get(doer.account_id) ?? { l2: 3, l3: 7, max: 2 };
    const due = Date.parse(t.due_at);
    const days = workingMornings(due, now);
    const mine = escs.filter((e) => e.task_id === t.id && e.owner_id === t.owner_id && sameMs(e.due_at, t.due_at));
    const has = (l: number) => mine.some((e) => e.level === l);
    const replied = ((replies ?? []) as { task_id: string; actor_id: string | null; created_at: string }[]).some((r) => r.task_id === t.id && r.actor_id === t.owner_id && Date.parse(r.created_at) >= due);
    const taskDecs = ((decs ?? []) as { task_id: string; status: string; type: string; details: Record<string, unknown> | null }[]).filter((d) => d.task_id === t.id);
    const pending = taskDecs.some((d) => d.status === 'pending');
    // a new date someone gave (an approved «more time», «⏳ عطه يومين», a move with its date) that passed
    const givenNew = taskDecs.some((d) => d.status === 'approved' && sameMs(d.details?.new_due_at as string | undefined, t.due_at));
    const newDates = taskDecs.filter((d) => d.status === 'approved' && (d.type === 'extension_request' || ((d.details as { escalation?: unknown } | null)?.escalation && d.details?.answer === 'more_time'))).length;
    const reached = ((sent ?? []) as { task_id: string; recipient_id: string; scheduled_at: string }[]).filter((f) => f.task_id === t.id && f.recipient_id === t.owner_id && Date.parse(f.scheduled_at) >= due).length;
    const snoozed = ((snoozes ?? []) as { task_id: string; created_at: string }[]).filter((x) => x.task_id === t.id && Date.parse(x.created_at) >= due).length;
    const now2 = !!escNow.get(t.id) && sameMs(escNow.get(t.id), t.due_at);
    const never = t.status === 'assigned';
    const l2Row = mine.find((e) => e.level === 2);

    // the highest step due now (an old late task never gets three messages in three minutes)
    let level: 1 | 2 | 3 | null = null;
    let reason = '';
    if (hours && days >= s.l3 && l2Row && !mine.some((e) => e.level === 2 && e.taken_by) && !has(3) && workingMornings(Date.parse(l2Row.created_at), now) >= 1) {
      level = 3;
      reason = 'not_closed';
    } else if (!has(2) && (now2 || (hours && (days >= s.l2 || (givenNew && days >= 1))))) {
      level = 2;
      reason = now2 ? 'escalate_now' : givenNew ? 'missed_new_date' : replied ? 'not_closed' : 'no_reply';
    } else if (hours && !givenNew && days >= 2 && !replied && !has(1) && !has(2) && !pending && giver.status === 'active' && !giver.hidden) {
      level = 1;
      reason = 'no_reply';
    }
    if (!level) continue;

    // never someone who is the doer under another seat (R34)
    const raw = level === 1 ? [giver.id] : await targets(admin, t.id, level);
    // their logins first, so the same-login check sees them
    await loadPeople(raw);
    const to = raw.filter((x) => !sameLogin(x, t.owner_id));
    if (!to.length) {
      // nobody above, no contact, no other admin: said once in the log (R72), never a guess
      const { error: once } = await admin.from('autopilot_marks').insert({ key: `esc_none:${t.id}:${t.due_at}:${level}`, task_id: t.id, profile_id: t.owner_id });
      if (!once)
        await admin.from('activity_log').insert({
          actor_type: 'muntej',
          subject_id: t.owner_id,
          task_id: t.id,
          action: 'escalated',
          // (R1: nobody at all — no manager, no late-work contact, no other admin — not just «no manager»)
          summary: `"${t.title}" is ${enWorkDays(days)} late, but there is nobody above to tell`,
          summary_ar: `«${t.title}» متأخرة ${arWorkDays(days)}، بس ما فيه أحد فوقه أبلّغه`,
          reason: 'No manager above, no contact set for late tasks, and no other admin',
        });
      continue;
    }
    const doerEn = first(doer, false);
    const doerAr = first(doer, true);
    const giverEn = first(giver, false);
    const giverAr = first(giver, true);
    const hrs = t.estimate_hours != null ? Number(t.estimate_hours) : DEFAULT_TASK_HOURS;
    const l2Names = l2Row ? [...mine.filter((e) => e.level === 2).map((e) => people.get(e.to_id))] : [];

    for (const toId of to) {
      const target = people.get(toId);
      if (!target) continue;
      // claim first: the unique key makes a second run (or a run at the same moment) send nothing (R76)
      const { data: claimed, error: dup } = await admin
        .from('task_escalations')
        .insert({ task_id: t.id, due_at: t.due_at, owner_id: t.owner_id, level, to_id: toId, reason })
        .select('id')
        .maybeSingle();
      if (dup || !claimed) continue;
      const escId = claimed.id as string;
      const help = await freest(admin, toId, doer, hrs).catch(() => null);
      const moveDue = workingDaysAhead(now, 2);
      const next = level === 1 ? await nextUpName(admin, t.id) : null;
      const over = newDates >= s.max;
      const ack = never ? { en: ' They never confirmed they got the task.', ar: ' وما أكّد إنه استلم المهمة أصلاً.' } : { en: '', ar: '' };
      const remind = { en: remindedText(reached, replied, false), ar: remindedText(reached, replied, true) };
      const snz = snoozed ? { en: ` They tapped “Remind me later” ${snoozed === 1 ? 'once' : `${snoozed} times`}.`, ar: ` وضغط «ذكّرني بعدين» ${snoozed === 1 ? 'مرة' : snoozed === 2 ? 'مرتين' : `${snoozed} مرات`}.` } : { en: '', ar: '' };
      let title: string;
      let titleAr: string;
      let rec: string;
      let recAr: string;
      let lineEn: string;
      let lineAr: string;
      if (level === 1) {
        title = `"${t.title}", which you gave ${doerEn}, is ${enWorkDays(days)} late and ${doerEn} hasn’t replied`;
        titleAr = `«${t.title}» اللي عطيتها ${doerAr} متأخرة ${arWorkDays(days)}، وما رد`;
        rec = help
          ? `My suggestion: move it to ${first(help.p, false)}, who has ${Math.round(help.free)} free hours this week`
          : over
            ? `My suggestion: tell ${next ? whoText(next.en, next.role, false) : 'the person above them'} now, because its due date already moved ${newDates} times`
            : `My suggestion: give 2 more working days (until ${whenText(workingDaysAhead(now, 2), false)})`;
        recAr = help
          ? `اقتراحي: انقلها لـ${first(help.p, true)}، عنده ${Math.round(help.free)} ساعة فاضية هالأسبوع`
          : over
            ? `اقتراحي: بلّغ ${next ? whoText(next.ar, next.role, true) : 'اللي فوقه'} الحين، لأن موعدها تغيّر ${newDates === 1 ? 'مرة' : newDates === 2 ? 'مرتين' : `${newDates} مرات`} قبل`
            : `اقتراحي: أعطه يومين عمل زيادة (لين ${whenText(workingDaysAhead(now, 2), true)})`;
        const nextEn = next ? ` If nothing changes, I’ll tell ${whoText(next.en, next.role, false)} ${whenNext(s.l2 - days, false)}.` : '';
        const nextAr = next ? ` لو ما تغيّر شي، أبلّغ ${whoText(next.ar, next.role, true)} ${whenNext(s.l2 - days, true)}.` : '';
        const thirdEn = over ? ` I don’t suggest moving the date again: it already moved ${newDates === 1 ? 'once' : newDates === 2 ? 'twice' : `${newDates} times`}.` : '';
        const thirdAr = over ? ` ما أنصح تأجّلها مرة ثانية: موعدها تغيّر ${newDates === 1 ? 'مرة' : newDates === 2 ? 'مرتين' : `${newDates} مرات`} قبل.` : '';
        lineEn = `${remind.en}${ack.en}${snz.en}${thirdEn}${nextEn}`.trim();
        lineAr = `${remind.ar}${ack.ar}${snz.ar}${thirdAr}${nextAr}`.trim();
      } else if (level === 2) {
        if (reason === 'escalate_now') {
          title = `⬆️ ${giverEn} asks you to step in: "${t.title}" with ${doerEn} is ${enWorkDays(days)} late`;
          titleAr = `⬆️ ${giverAr} يبيك تتدخل: «${t.title}» عند ${doerAr} متأخرة ${arWorkDays(days)}`;
        } else if (reason === 'missed_new_date') {
          title = `⬆️ ${doerEn} missed the new due date for "${t.title}" (a task from ${giverEn})`;
          titleAr = `⬆️ ${doerAr} فاته الموعد الجديد لـ«${t.title}» (مهمة من ${giverAr})`;
        } else {
          title = `⬆️ ${doerEn} is ${enWorkDays(days)} late on "${t.title}" (a task from ${giverEn})`;
          titleAr = `⬆️ ${doerAr} متأخر ${arWorkDays(days)} في «${t.title}» (مهمة من ${giverAr})`;
        }
        rec = stepIn(help, doerEn, doerAr, false);
        recAr = stepIn(help, doerEn, doerAr, true);
        lineEn = `I’m telling you so you can step in. ${reason === 'missed_new_date' ? `The new due date was ${whenText(due, false)}. ` : ''}${remind.en}${ack.en}`.trim();
        lineAr = `أبلّغك عشان تتدخل. ${reason === 'missed_new_date' ? `موعدها الجديد كان ${whenText(due, true)}. ` : ''}${remind.ar}${ack.ar}`.trim();
      } else {
        const told = l2Names.filter(Boolean).map((p) => first(p, false)).join(', ');
        const toldAr = l2Names.filter(Boolean).map((p) => first(p, true)).join('، ');
        const ago = l2Row ? workingMornings(Date.parse(l2Row.created_at), now) : 0;
        title = `⬆️ Still late: "${t.title}" with ${doerEn} is ${enWorkDays(days)} late (a task from ${giverEn})`;
        titleAr = `⬆️ للحين متأخرة: «${t.title}» عند ${doerAr} متأخرة ${arWorkDays(days)} (مهمة من ${giverAr})`;
        rec = stepIn(help, doerEn, doerAr, false);
        recAr = stepIn(help, doerEn, doerAr, true);
        lineEn = `I’m telling you so you can step in. ${told ? `I told ${told} ${enWorkDays(ago)} ago and it is still not done. ` : ''}${remind.en}${ack.en}`.trim();
        lineAr = `أبلّغك عشان تتدخل. ${toldAr ? `بلّغت ${toldAr} قبل ${arWorkDays(ago)} وللحين ما خلصت. ` : ''}${remind.ar}${ack.ar}`.trim();
      }
      // the card (its own alert comes grouped below, not from the decisions trigger — R192)
      const { data: dec, error: decErr } = await admin
        .from('decisions')
        .insert({
          task_id: t.id,
          manager_id: toId,
          requested_by: null,
          type: 'delay_risk',
          title,
          title_ar: titleAr,
          details: {
            escalation: { level, due_at: t.due_at, owner_id: t.owner_id, escalation_id: escId, reason, next_en: next?.en ?? null, next_ar: next?.ar ?? null, next_role: next?.role ?? null },
            overdue: days,
            // the line under the title, in Arabic (recommendation_reason holds the English one)
            reason_ar: lineAr,
            reached,
            snoozes: snoozed,
            new_dates: newDates,
            over_limit: over,
            ...(help ? { suggested_owner_id: help.p.id, free_hours: Math.round(help.free), new_due_at: new Date(moveDue).toISOString() } : {}),
          },
          recommendation: rec,
          recommendation_ar: recAr,
          recommendation_reason: lineEn,
        })
        .select('id, details')
        .single();
      if (decErr) {
        // no card, no claim: the next run tries again
        await admin.from('task_escalations').delete().eq('id', escId);
        console.error('escalation card', decErr.message);
        continue;
      }
      // who else hears about it: Level 2 → the doer and the giver «بلّغت سعد»; Level 3 → them and Level 2's people
      const others = level === 1 ? [] : [t.owner_id, t.assigner_id, ...(level === 3 ? mine.filter((e) => e.level === 2).map((e) => e.to_id) : [])];
      const told = [...new Set(others)].filter((x) => x && !to.some((y) => sameLogin(x, y)));
      // whoever tapped «⬆️ صعّدها الحين» knows already: no line for his own tap, but he hears «خلّص ✓» later (R34)
      const quiet = reason === 'escalate_now' ? tapper.get(t.id) : undefined;
      // the claim must point at its card, or sweep() would give the step back and a second card would go (R76)
      let linked = false;
      for (let i = 0; i < 3 && !linked; i++) linked = !(await admin.from('task_escalations').update({ decision_id: dec.id, told_ids: told }).eq('id', escId)).error;
      if (!linked) console.error('escalation claim link', escId, dec.id);
      const nameEn = first(target, false);
      const nameAr = first(target, true);
      // who they are to the doer, from the routing (R1)
      const role = level === 1 ? null : await whoRole(admin, toId, t.owner_id).catch(() => 'other' as const);
      for (const pid of told) {
        if (quiet && sameLogin(pid, quiet)) continue;
        const isDoer = pid === t.owner_id;
        addLine(pid, {
          escId,
          taskId: t.id,
          doer: t.owner_id,
          title: isDoer ? `⬆️ I told ${whoText(nameEn, role, false, true)} that "${t.title}" is late` : `⬆️ I told ${whoText(nameEn, role, false)} that "${t.title}" with ${doerEn} is late`,
          titleAr: isDoer ? `⬆️ بلّغت ${whoText(nameAr, role, true, true)} إن «${t.title}» متأخرة` : `⬆️ بلّغت ${whoText(nameAr, role, true)} إن «${t.title}» عند ${doerAr} متأخرة`,
          body: isDoer ? `It is ${enWorkDays(days)} late. If it’s done or you need more time, tell me.` : `It is ${enWorkDays(days)} late. ${nameEn} can now decide what to do with it.`,
          bodyAr: isDoer ? `متأخرة ${arWorkDays(days)}. لو خلصت أو تحتاج وقت زيادة، قل لي.` : `متأخرة ${arWorkDays(days)}، و${nameAr} يقدر الحين يقرر وش يسوي فيها.`,
        });
      }
      const evRaw = ((dec as { details?: { evidence?: { line_en?: string; line_ar?: string } } | null }).details?.evidence ?? null) as { line_en: string; line_ar: string } | null;
      // testers first until `ship --live` (features.late_card_close, R69)
      const ev = evRaw && (await admin.rpc('feature_on_for', { p_key: 'late_card_close', p_profile: toId })).data === true ? evRaw : null;
      cards.set(toId, [
        ...(cards.get(toId) ?? []),
        {
          decisionId: dec.id as string,
          taskId: t.id,
          doer: t.owner_id,
          level,
          en: title,
          ar: titleAr,
          // the proof Muntej found rides on the card (late_card_close_cancel): the alert says so too (owner, 10 Dec 2026)
          lineEn: `"${t.title}" · ${enWorkDays(days)} late${ev ? ' · looks done ✓' : ''}`,
          lineAr: `«${t.title}» · متأخرة ${arWorkDays(days)}${ev ? ' · يبان إنها خلصت ✓' : ''}`,
          bodyEn: ev ? `It's ${enWorkDays(days)} late, but it looks done: ${ev.line_en}. Close it?` : `${lineEn} ${rec}.`.trim(),
          bodyAr: ev ? `متأخرة ${arWorkDays(days)}، بس يبان إنها خلصت: ${ev.line_ar}. نقفّلها؟` : `${lineAr} ${recAr}.`.trim(),
        },
      ]);
      await admin.from('activity_log').insert({
        actor_type: 'muntej',
        subject_id: t.owner_id,
        task_id: t.id,
        action: 'escalated',
        summary: `Told ${level === 1 ? `${nameEn} (who gave it)` : whoText(nameEn, role, false)} that "${t.title}" is ${enWorkDays(days)} late${reason === 'missed_new_date' ? ' and missed its new due date' : reason === 'escalate_now' ? `, because ${giverEn} asked` : ''}`,
        summary_ar: `بلّغت ${level === 1 ? `${nameAr} (اللي عطاها)` : whoText(nameAr, role, true)} إن «${t.title}» متأخرة ${arWorkDays(days)}${reason === 'missed_new_date' ? ' وفاتها موعدها الجديد' : reason === 'escalate_now' ? `، لأن ${giverAr} طلب` : ''}`,
        reason: `${lineEn} Fridays and Saturdays don’t count. “Remind me later” never stops this.`,
      });
      steps.push({ task: t.id, level, to: toId, reason });
    }
   } catch (e) {
    console.error('escalation task', t.id, String(e));
   }
  }
  } finally {
  // one message per person: the cards (each opens with its buttons) and the «بلّغت…» lines
  const alerts: Record<string, unknown>[] = [];
  for (const [to, list] of cards) {
    const sameDoer = list.every((c) => c.doer === list[0].doer);
    const d = people.get(list[0].doer);
    alerts.push(
      list.length === 1
        ? { profile_id: to, kind: 'escalation', subject_id: list[0].doer, task_id: list[0].taskId, title: list[0].en, title_ar: list[0].ar, body: list[0].bodyEn, body_ar: list[0].bodyAr, dedupe_key: `escd:${to}:${list[0].decisionId}` }
        : {
            profile_id: to,
            kind: 'escalation',
            subject_id: sameDoer ? list[0].doer : null,
            task_id: null,
            title: sameDoer ? `⬆️ ${first(d, false)} has ${list.length} late tasks that need your decision` : `⬆️ ${list.length} late tasks need your decision`,
            title_ar: sameDoer ? `⬆️ ${first(d, true)} عنده ${arTasks(list.length)} ${lateAr(list.length)} تحتاج قرارك` : `⬆️ ${arTasks(list.length)} ${lateAr(list.length)} تحتاج قرارك`,
            body: list.map((c) => c.lineEn).join('\n'),
            body_ar: list.map((c) => c.lineAr).join('\n'),
            dedupe_key: `escd:${to}:${list.map((c) => c.decisionId).sort().join(',')}`,
          },
    );
  }
  for (const [to, list] of lines) {
    alerts.push(
      list.length === 1
        ? { profile_id: to, kind: 'escalation', subject_id: list[0].doer, task_id: list[0].taskId, title: list[0].title, title_ar: list[0].titleAr, body: list[0].body, body_ar: list[0].bodyAr, dedupe_key: `escl:${to}:${list[0].escId}` }
        : {
            profile_id: to,
            kind: 'escalation',
            subject_id: null,
            task_id: null,
            title: `⬆️ I told the person above about ${list.length} late tasks`,
            title_ar: `⬆️ بلّغت اللي فوق عن ${arTasks(list.length)} ${lateAr(list.length)}`,
            body: list.map((l) => l.title.replace(/^⬆️ /, '')).join('\n'),
            body_ar: list.map((l) => l.titleAr.replace(/^⬆️ /, '')).join('\n'),
            dedupe_key: `escl:${to}:${list.map((l) => l.escId).sort().join(',')}`,
          },
    );
  }
  if (alerts.length) {
    const { error: aErr } = await admin.from('alerts').upsert(alerts, { onConflict: 'dedupe_key', ignoreDuplicates: true });
    if (aErr) console.error('escalation alerts', aErr.message);
  }
  }
  return { steps, held: false, cards: [...cards.values()].reduce((n, l) => n + l.length, 0), lines: [...lines.values()].reduce((n, l) => n + l.length, 0) };
}

/** the late-task card ids an escalation alert names (its key: «escd:<to>:<id,id>») */
export const escalationDecisionIds = (key: string | null | undefined) => {
  const m = /^escd:[0-9a-f-]{36}:([0-9a-f,-]+)$/.exec(key ?? '');
  return m ? m[1].split(',').filter((x) => x.length === 36) : [];
};
