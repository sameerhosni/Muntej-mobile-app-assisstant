// send-followups — delivers the follow-up plan as push notifications.
// 1) Called every minute by pg_cron (header x-cron-secret = CRON_SECRET): sends follow-ups that came due in the
//    last hour, marks them sent (or skipped when the person has no device yet) and logs each one in activity_log.
//    Older overdue rows are left alone so turning this on never sends a burst of stale reminders.
//    Follow-ups respect the person's settings: push switched off → skipped; quiet hours (after-hours, Friday,
//    prayer times) → moved to when they end. The same run then delivers every new alert (_shared/notify.ts).
// 2) Called by a signed-in user with { test: true }: sends a test notification to that user's own devices only.
// WhatsApp arrives in Sprint 2; until then every follow-up channel is delivered as a push.
import { getCaller, HttpError, json, serve } from '../_shared/http.ts';
import { adminClient, companyTags, consoleSeats, sendPush } from '../_shared/push.ts';
import { titleIn, translationPending } from '../_shared/task-text.ts';
import { deliverPending, followupHold, loadPrefs } from '../_shared/notify.ts';
import { ACTION_TEMPLATE, inWindow, pend, rtl, waButtons, waConfigured, waTemplate } from '../_shared/wa.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'POST only');
  const body = (await req.json().catch(() => ({}))) as { test?: boolean };

  // ── test notification for the caller ──
  if (body.test) {
    const { db, profileId } = await getCaller(req);
    const { data: me } = await db.from('profiles').select('locale').eq('id', profileId).single();
    const ar = me?.locale === 'ar';
    const sent = await sendPush([profileId], {
      title: ar ? '⚡ سريع هنا!' : '⚡ Saree3 here!',
      body: ar
        ? 'وصلتك؟ 😎 هذي أول رسالة مني. من الحين أنا اللي أذكّر وأتابع وأبلّغك بالمهم، وأنت ارتاح.'
        : 'Got it? 😎 My first message to you. From now on I remind, follow up and tell you what matters. You relax.',
      data: { test: true, screen: '/18-alerts' },
    });
    return json({ sent });
  }

  // ── cron run ──
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) throw new HttpError(401, 'Not allowed');

  const admin = adminClient();
  const now = new Date();
  const from = new Date(now.getTime() - 60 * 60 * 1000);
  const { data: due, error } = await admin
    .from('followups')
    .select(
      'id, task_id, recipient_id, message, message_ar, channel, scheduled_at, task:tasks(title, translations, status, owner_id, assigner_id, created_at, due_at, priority), recipient:profiles!followups_recipient_id_fkey(locale, full_name, full_name_ar, manager_id)',
    )
    .eq('status', 'scheduled')
    .gte('scheduled_at', from.toISOString())
    .lte('scheduled_at', now.toISOString())
    .order('scheduled_at')
    .limit(200);
  if (error) throw error;

  let sentCount = 0;
  let skipped = 0;
  let held = 0;
  const prefs = await loadPrefs(admin, [...new Set((due ?? []).map((f) => f.recipient_id).filter((x): x is string => !!x))]);
  // check-in limits (BRD FR-FUP-07): what each person / task already got today (Riyadh), and who answered in the last 24 h
  const dayStart = riyadhDayStart(now);
  const people = [...new Set((due ?? []).map((f) => f.recipient_id).filter((x): x is string => !!x))];
  const taskIds = [...new Set((due ?? []).map((f) => f.task_id))];
  const [{ data: sentToday }, { data: answered }] = await Promise.all([
    people.length
      ? admin.from('followups').select('task_id, recipient_id').eq('status', 'sent').gte('sent_at', dayStart.toISOString()).in('recipient_id', people)
      : Promise.resolve({ data: [] }),
    taskIds.length
      ? admin
          .from('activity_log')
          .select('task_id, actor_id, created_at')
          .in('task_id', taskIds)
          .in('action', ['update_received', 'task_status_changed', 'task_updated'])
          .gte('created_at', new Date(now.getTime() - DAY).toISOString())
      : Promise.resolve({ data: [] }),
  ]);
  const perPerson = new Map<string, number>();
  const perTask = new Set<string>();
  for (const s of (sentToday ?? []) as { task_id: string; recipient_id: string }[]) {
    perPerson.set(s.recipient_id, (perPerson.get(s.recipient_id) ?? 0) + 1);
    perTask.add(s.task_id);
  }
  // when each owner last told Muntej something about each task
  const lastAnswer = new Map<string, number>();
  for (const a of (answered ?? []) as { task_id: string; actor_id: string | null; created_at: string }[]) {
    const k = `${a.task_id}:${a.actor_id}`;
    lastAnswer.set(k, Math.max(lastAnswer.get(k) ?? 0, Date.parse(a.created_at)));
  }
  for (const f of due ?? []) {
    const task = f.task as unknown as { title: string; translations?: Record<string, { title?: string }> | null; status: string; owner_id: string | null; assigner_id: string | null; created_at: string; due_at: string | null } | null;
    const who = f.recipient as unknown as { locale?: string; full_name?: string; full_name_ar?: string | null; manager_id?: string | null } | null;
    const locale = who?.locale;
    // a task that was finished or cancelled since the plan was made needs no more chasing
    if (!task || ['done', 'cancelled'].includes(task.status) || !f.recipient_id) {
      await admin.from('followups').update({ status: 'skipped' }).eq('id', f.id);
      skipped++;
      continue;
    }
    // a new task's words are being put into this person's language: next minute's run sends them
    if (await translationPending(admin, f.task_id, locale)) {
      held++;
      continue;
    }
    // the person's settings: push off → skip; quiet hours → try again when they end
    const hold = followupHold(prefs.get(f.recipient_id), now);
    // a late reminder with push off still goes on WhatsApp when that is on (reviewer, 30 Nov 2026)
    const lateTask = task.owner_id === f.recipient_id && !!task.due_at && Date.parse(task.due_at) < now.getTime();
    const waOn = prefs.get(f.recipient_id)?.channels?.whatsapp !== false;
    const pushOff = hold.skip;
    if (hold.skip && !(lateTask && waOn)) {
      await admin.from('followups').update({ status: 'skipped' }).eq('id', f.id);
      skipped++;
      continue;
    }
    if (hold.until) {
      await admin.from('followups').update({ scheduled_at: hold.until.toISOString() }).eq('id', f.id);
      held++;
      continue;
    }
    // a check-in (not the hand-off message right after creating) to the owner: one-tap buttons + the daily limits
    const checkin = task.owner_id === f.recipient_id && Date.parse(f.scheduled_at) > Date.parse(task.created_at) + 30 * 60_000;
    // a task someone gave them that they haven't confirmed yet: Saree3 chases the receipt instead of asking for progress
    const given = task.owner_id === f.recipient_id && !!task.assigner_id && task.assigner_id !== f.recipient_id;
    const unconfirmed = given && task.status === 'assigned';
    const ar = locale === 'ar';
    const first = ((ar && who?.full_name_ar) || who?.full_name || '').split(' ')[0];
    if (checkin && !unconfirmed && f.message.startsWith('📬')) {
      // the early receipt check, but they already confirmed: nothing to ask
      await admin.from('followups').update({ status: 'skipped' }).eq('id', f.id);
      skipped++;
      continue;
    }
    // (push off: only the WhatsApp late reminder below goes out)
    if (checkin && unconfirmed && !pushOff) {
      // the title is the notification's title: the text doesn't repeat it, and isn't the same line every time
      const lines = ar
        ? [
            `📬 ${first}، لسا ما أكدت استلامها. كل شي واضح؟ اضغط "استلمت"، أو قل لي لو تحتاج وقت أو مساعدة`,
            `🚪 ${first}، طق طق… استلمتها؟ ضغطة وحدة وأكمل عنك`,
            `🙋‍♂️ ${first}، أنتظر ردك على هالمهمة: استلمت، أحتاج وقت، أو أحتاج مساعدة؟`,
          ]
        : [
            `📬 ${first}, you haven't confirmed it yet. All clear? Tap "Got it", or tell me if you need time or help`,
            `🚪 ${first}, knock knock… got it? One tap and I take it from there`,
            `🙋‍♂️ ${first}, waiting on you here: got it, need time, or need help?`,
          ];
      const chase = lines[Math.floor(Math.random() * lines.length)];
      const { count: chased } = await admin
        .from('activity_log')
        .select('id', { count: 'exact', head: true })
        .eq('task_id', f.task_id)
        .eq('action', 'receipt_chased');
      // quiet Saree3: one receipt reminder, then no more pushes (if it's late, the autopilot escalates as a decision)
      if ((chased ?? 0) >= 1) {
        await admin.from('followups').update({ status: 'skipped' }).eq('id', f.id);
        skipped++;
        continue;
      }
      const delivered = await sendPush([f.recipient_id], { title: titleIn(task, locale), body: chase, data: { taskId: f.task_id }, categoryId: 'handoff' }, admin);
      await admin.from('followups').update(delivered ? { status: 'sent', sent_at: now.toISOString() } : { status: 'skipped' }).eq('id', f.id);
      if (!delivered) {
        skipped++;
        continue;
      }
      sentCount++;
      perTask.add(f.task_id);
      perPerson.set(f.recipient_id, (perPerson.get(f.recipient_id) ?? 0) + 1);
      await admin.from('activity_log').insert({
        actor_type: 'muntej',
        subject_id: f.recipient_id,
        task_id: f.task_id,
        action: 'receipt_chased',
        summary: `Asked ${who?.full_name ?? 'the owner'} again to confirm "${task.title}"`,
        summary_ar: `طلبت من ${who?.full_name_ar ?? who?.full_name ?? 'المسؤول'} يأكد استلام «${task.title}» مرة ثانية`,
        reason: 'The task was not confirmed after the hand-off',
      });
      // asked twice and still silent: now (and only now) the person above hears about it, with what Saree3 already did
      const boss = who?.manager_id ?? task.assigner_id;
      const highWork = (task as { priority?: string }).priority === 'high' || (task as { priority?: string }).priority === 'urgent';
      if (highWork && boss) {
        await admin.from('alerts').insert({
          profile_id: boss,
          kind: 'escalated',
          subject_id: f.recipient_id,
          task_id: f.task_id,
          title: `${(who?.full_name ?? '').split(' ')[0]} hasn't confirmed "${task.title}"`,
          body: 'High priority and not confirmed yet: I reminded them. Call them if it is urgent.',
          title_ar: `${(who?.full_name_ar || who?.full_name || '').split(' ')[0]} ما أكد استلام «${task.title}»`,
          body_ar: 'أولويتها عالية وما أكد استلامها: ذكّرته. لو مستعجلة كلّمه.',
          dedupe_key: `unconfirmed:${f.task_id}`,
        });
      }
      continue;
    }
    if (checkin) {
      // work due within a day keeps its rhythm (owner: "don't keep silent"): an answer only quiets the next 2 hours,
      // and it isn't held to one check-in a day. Longer work: an answer in the last 24 h means on track
      const soon = !!task.due_at && Date.parse(task.due_at) - now.getTime() < DAY;
      const answeredAt = lastAnswer.get(`${f.task_id}:${f.recipient_id}`) ?? 0;
      if (answeredAt && now.getTime() - answeredAt < (soon ? 2 * 3_600_000 : DAY)) {
        await admin.from('followups').update({ status: 'skipped' }).eq('id', f.id);
        skipped++;
        continue;
      }
      // at most one check-in per task and three per person a day: the rest waits for the next working morning
      if ((!soon && perTask.has(f.task_id)) || (perPerson.get(f.recipient_id) ?? 0) >= (soon ? 6 : 3)) {
        await admin
          .from('followups')
          .update({ scheduled_at: nextWorkingMorning(now).toISOString() })
          .eq('id', f.id);
        held++;
        continue;
      }
    }
    const text = locale === 'ar' && f.message_ar ? f.message_ar : f.message;
    // a late task you gave yourself: no "need time from your manager" buttons, the tap opens it to pick a date
    const late = task.owner_id === f.recipient_id && !!task.due_at && Date.parse(task.due_at) < now.getTime();
    const self = !task.assigner_id || task.assigner_id === f.recipient_id;
    const pushed = !pushOff && await sendPush(
      [f.recipient_id],
      // the hand-off to someone who was given the task carries the answers: Got it · Need time · Need help
      {
        title: titleIn(task, locale),
        body: text,
        data: { taskId: f.task_id, checkin },
        ...(late && self ? {} : checkin ? { categoryId: 'checkin' } : given ? { categoryId: 'handoff' } : {}),
      },
      admin,
    );
    // a late reminder also goes on WhatsApp (owner, 30 Nov 2026: "I didn't receive any notification for my delayed
    // tasks"): inside the 24 h window with its buttons, outside it the "something needs you" template
    const wa = late && prefs.get(f.recipient_id)?.channels?.whatsapp !== false ? await lateOnWhatsApp(admin, f.recipient_id, f.task_id, titleIn(task, locale), text, ar, self) : 'off';
    const delivered = pushed || wa === 'sent';
    if (late)
      await admin.from('activity_log').insert({
        actor_type: 'muntej',
        subject_id: f.recipient_id,
        task_id: f.task_id,
        action: 'late_reminder',
        summary: `Late reminder for "${task.title}" (push: ${pushed ? 'sent' : 'not sent'}, WhatsApp: ${wa})`,
        summary_ar: `تذكير بـ«${task.title}» المتأخرة (إشعار: ${pushed ? 'وصل' : 'ما وصل'}، واتساب: ${wa === 'sent' ? 'وصل' : wa})`,
        reason: 'The task passed its date: reminded on every channel the person has',
      });
    if (delivered) {
      perTask.add(f.task_id);
      perPerson.set(f.recipient_id, (perPerson.get(f.recipient_id) ?? 0) + 1);
    }
    await admin
      .from('followups')
      .update(delivered ? { status: 'sent', sent_at: now.toISOString() } : { status: 'skipped' })
      .eq('id', f.id);
    if (delivered) {
      sentCount++;
      await admin.from('activity_log').insert({
        actor_type: 'muntej',
        subject_id: f.recipient_id,
        task_id: f.task_id,
        action: 'followup_sent',
        summary: `Followed up on "${task.title}"`,
        summary_ar: `تابعت على "${task.title}"`,
        reason: `Scheduled follow-up (${f.channel}) from the task's plan`,
      });
    } else {
      skipped++;
    }
  }
  // every new alert (assignments, reviews, decisions, changes, team alerts) goes out from here too
  const alerts = await deliverPending(admin).catch((e) => {
    console.error('alert delivery failed', e);
    return null;
  });
  return json({ due: due?.length ?? 0, sent: sentCount, skipped, held, alerts });
});

/** a late task on WhatsApp: its card with buttons inside the 24 h window; outside it Meta allows only the template */
async function lateOnWhatsApp(admin: SupabaseClient, profileId: string, taskId: string, title: string, text: string, ar: boolean, self: boolean): Promise<string> {
  if (!waConfigured()) return 'not_configured';
  // the super admin's console seat: never WhatsApp (as notify.ts and sendPush)
  if ((await consoleSeats(admin, [profileId])).has(profileId)) return 'console';
  const { data: p } = await admin.from('profiles').select('phone, full_name, full_name_ar, wa_last_inbound_at').eq('id', profileId).maybeSingle();
  if (!p?.phone) return 'not_connected';
  // «T2 · …» when the login has two companies (R95)
  const company = (await companyTags(admin, [profileId])).get(profileId) ?? '';
  try {
    if (!inWindow(p.wa_last_inbound_at as string | null)) {
      const name = (((ar && p.full_name_ar) || p.full_name || '') as string).split(' ')[0];
      return (await waTemplate(p.phone as string, ACTION_TEMPLATE(), ar ? 'ar' : 'en', [name, company ? `${company} · ${title}` : title], 'act:')) ? 'sent' : 'error';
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
    return (await waButtons(p.phone as string, rtl(ar, `${company ? `*${company}*
` : ''}*⏰ ${title}*
${text}`), buttons)) ? 'sent' : 'error';
  } catch (e) {
    console.error('late whatsapp', String(e));
    return 'error';
  }
}

const DAY = 86_400_000;
const RIYADH = 3 * 3_600_000;

/** 00:00 Riyadh today */
function riyadhDayStart(now: Date): Date {
  const l = new Date(now.getTime() + RIYADH);
  return new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) - RIYADH);
}

/** 09:00 Riyadh on the next working day (Sun–Thu) */
function nextWorkingMorning(now: Date): Date {
  let d = riyadhDayStart(now).getTime() + DAY;
  while ([5, 6].includes(new Date(d + RIYADH).getUTCDay())) d += DAY;
  return new Date(d + 9 * 3_600_000);
}
