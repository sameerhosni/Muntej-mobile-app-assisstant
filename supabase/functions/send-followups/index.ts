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
import { deliverPending, followupHold, loadPrefs, quietUntil } from '../_shared/notify.ts';
import { ACTION_TEMPLATE, inWindow, pend, rtl, waConfigured, waLastError, waList, waTemplate } from '../_shared/wa.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { arTasks, dueText, giverLine, lateCardWa, lateNowText, planLateNow } from '../_shared/late-now.ts';
import { shortTitle } from '../_shared/wa-actions.ts';
import { runEscalation } from '../_shared/escalation.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'POST only');
  const body = (await req.json().catch(() => ({}))) as { test?: boolean; escalate?: { at?: string; task_ids?: string[] } };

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
  // the escalation ladder alone, for given tasks at a given moment (QA: the same result at any hour — R177, R190)
  if (body.escalate) {
    const at = body.escalate.at ? Date.parse(body.escalate.at) : Date.now();
    if (!Number.isFinite(at)) throw new HttpError(400, 'escalate.at is not a date');
    const escalation = await runEscalation(admin, { now: at, taskIds: body.escalate.task_ids });
    const alerts = await deliverPending(admin).catch(() => null);
    return json({ escalation, alerts });
  }
  // a task that just passed its due time: its reminder is planned now and goes out in this same run (owner, 1 Dec 2026)
  await planLateNow(admin).catch((e) => console.error('late now', String(e)));
  // the escalation matrix (backlog 3.00b): late work climbs to the giver, the doer's manager, the next level
  await runEscalation(admin).catch((e) => console.error('escalation', String(e)));
  const now = new Date();
  // every skip says why (owner, 1 Dec 2026: "why was it delayed?" must be answerable from the data)
  const skip = (id: string, reason: string) => admin.from('followups').update({ status: 'skipped', skip_reason: reason }).eq('id', id);
  const from = new Date(now.getTime() - 60 * 60 * 1000);
  const staleClaim = new Date(now.getTime() - 5 * 60_000).toISOString();
  const { data: due, error } = await admin
    .from('followups')
    .select(
      'id, task_id, recipient_id, message, message_ar, channel, scheduled_at, created_at, task:tasks(title, translations, status, owner_id, assigner_id, created_at, due_at, priority), recipient:profiles!followups_recipient_id_fkey(locale, full_name, full_name_ar, manager_id)',
    )
    .eq('status', 'scheduled')
    // (a row claimed by a run that is still sending it has sent_at set; a claim older than 5 minutes is a run that
    // died half-way, so the row is taken back, never lost)
    .or(`sent_at.is.null,sent_at.lt.${staleClaim}`)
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
  // late reminders are sent after the loop, per person: 2+ late at once go out as ONE message listing them
  const lateFor = new Map<string, LateItem[]>();
  for (const f of due ?? []) {
    const task = f.task as unknown as { title: string; translations?: Record<string, { title?: string }> | null; status: string; owner_id: string | null; assigner_id: string | null; created_at: string; due_at: string | null } | null;
    const who = f.recipient as unknown as { locale?: string; full_name?: string; full_name_ar?: string | null; manager_id?: string | null } | null;
    const locale = who?.locale;
    // a task that was finished or cancelled since the plan was made needs no more chasing
    if (!task || ['done', 'cancelled'].includes(task.status) || !f.recipient_id) {
      await skip(f.id, task ? 'task_closed' : 'no_task');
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
    // (a late one with every channel off still goes on: sendLate tells its giver it reached nobody)
    void waOn;
    if (hold.skip && !lateTask) {
      await skip(f.id, 'push_off');
      skipped++;
      continue;
    }
    // quiet hours hold a late one too, push off or not (followupHold gives no time when push is off)
    const until = hold.until ?? (hold.skip && lateTask ? quietUntil(prefs.get(f.recipient_id)?.quiet_hours, now) : null);
    if (until) {
      await admin.from('followups').update({ scheduled_at: until.toISOString() }).eq('id', f.id);
      // the giver hears the real time, not «now»
      if (lateTask) {
        const n = (a: boolean) => ((a && who?.full_name_ar) || who?.full_name || '').split(' ')[0];
        await giverLine(admin, f.task_id, task.due_at!, {
          body: `It was due ${dueText(task.due_at!, false)}. ${n(false)} has quiet hours on: I remind them ${dueText(until.toISOString(), false)}.`,
          body_ar: `كان موعدها ${dueText(task.due_at!, true)}. ${n(true)} في وقت هدوئه: أذكّره ${dueText(until.toISOString(), true)}.`,
        });
      }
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
    if (checkin && !unconfirmed && f.message.startsWith('📬') && !lateTask) {
      // the early receipt check, but they already confirmed: nothing to ask
      await skip(f.id, 'already_confirmed');
      skipped++;
      continue;
    }
    // (push off: only the WhatsApp late reminder below goes out)
    // once it's late, the late reminder below goes instead (push + WhatsApp, every time): one receipt reminder never
    // silences a late task (owner, 1 Dec 2026: 24 late reminders were swallowed by the "asked once" rule)
    if (checkin && unconfirmed && !pushOff && !lateTask) {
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
        await skip(f.id, 'receipt_asked_once');
        skipped++;
        continue;
      }
      const delivered = await sendPush([f.recipient_id], { title: titleIn(task, locale), body: chase, data: { taskId: f.task_id }, categoryId: 'handoff' }, admin);
      await admin.from('followups').update(delivered ? { status: 'sent', sent_at: now.toISOString() } : { status: 'skipped', skip_reason: 'no_device' }).eq('id', f.id);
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
      // (late: only an answer given after the due time quiets it; «استلمت» an hour before never swallows the reminder)
      if (answeredAt && (!lateTask || answeredAt >= Date.parse(task.due_at!)) && now.getTime() - answeredAt < (soon ? 2 * 3_600_000 : DAY)) {
        await skip(f.id, 'answered_recently');
        if (lateTask)
          await giverLine(admin, f.task_id, task.due_at!, {
            body: `It was due ${dueText(task.due_at!, false)}. ${(who?.full_name ?? '').split(' ')[0]} already answered about it, so I didn't remind them again.`,
            body_ar: `كان موعدها ${dueText(task.due_at!, true)}. ${((who?.full_name_ar || who?.full_name) ?? '').split(' ')[0]} رد عليها بعد الموعد، فما ذكّرته مرة ثانية.`,
          });
        skipped++;
        continue;
      }
      // at most one check-in per task and three per person a day: the rest waits for the next working morning
      if (!lateTask && ((!soon && perTask.has(f.task_id)) || (perPerson.get(f.recipient_id) ?? 0) >= (soon ? 6 : 3))) {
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
    if (late) {
      const list = lateFor.get(f.recipient_id) ?? [];
      // the same task twice in one run (its plan + the late reminder): one is enough
      if (list.some((x) => x.taskId === f.task_id)) {
        await skip(f.id, 'duplicate');
        skipped++;
        continue;
      }
      // claim the row now: a run slower than a minute never lets the next run send it again
      const { data: mine } = await admin.from('followups').update({ sent_at: now.toISOString() }).eq('id', f.id).eq('status', 'scheduled').or(`sent_at.is.null,sent_at.lt.${staleClaim}`).select('id');
      if (!mine?.length) continue;
      // the task's own "it's due" step (or one held for quiet hours) is worded again now: it says when it was due
      // (decided by when the row was MADE: a plan step made before the due time, even one held for quiet hours, or the
      // due-time reminder; the autopilot's morning reminders already name the date and keep their words)
      const fromPlan = Date.parse((f as { created_at: string }).created_at) <= Date.parse(task.due_at!) || f.message.startsWith('⏰');
      const fresh = fromPlan ? lateNowText(task.due_at!, self, now.getTime()) : null;
      // the row keeps the words that really went out
      if (fresh) await admin.from('followups').update(fresh).eq('id', f.id);
      list.push({
        id: f.id,
        taskId: f.task_id,
        title: titleIn(task, locale),
        rawTitle: task.title,
        text: fresh ? (ar ? fresh.message_ar : fresh.message) : text,
        self,
        ar,
        pushOff,
        assigner: task.assigner_id,
        dueAt: task.due_at!,
        recipientName: (ar && who?.full_name_ar) || who?.full_name || '',
        nameEn: who?.full_name ?? '',
        nameAr: who?.full_name_ar || who?.full_name || '',
      });
      lateFor.set(f.recipient_id, list);
      continue;
    }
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
    const delivered = pushed;
    if (delivered) {
      perTask.add(f.task_id);
      perPerson.set(f.recipient_id, (perPerson.get(f.recipient_id) ?? 0) + 1);
    }
    await admin
      .from('followups')
      .update(delivered ? { status: 'sent', sent_at: now.toISOString() } : { status: 'skipped', skip_reason: pushOff ? 'push_off' : 'no_device' })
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
  for (const [to, items] of lateFor) {
    const r = await sendLate(admin, to, items, prefs.get(to)?.channels?.whatsapp !== false, now);
    sentCount += r.sent;
    skipped += r.skipped;
  }
  // every new alert (assignments, reviews, decisions, changes, team alerts) goes out from here too
  const alerts = await deliverPending(admin).catch((e) => {
    console.error('alert delivery failed', e);
    return null;
  });
  return json({ due: due?.length ?? 0, sent: sentCount, skipped, held, alerts });
});

type LateItem = {
  id: string;
  taskId: string;
  title: string;
  rawTitle: string;
  text: string;
  self: boolean;
  ar: boolean;
  pushOff: boolean;
  assigner: string | null;
  dueAt: string;
  recipientName: string;
  nameEn: string;
  nameAr: string;
};

/** one person's late reminders of this run (owner, 1 Dec 2026). One task: its own card (push with buttons + WhatsApp
 *  card). 2+: ONE push listing them and ONE WhatsApp message (a list, a row per task opens its card; outside the 24 h
 *  window one template whose tap shows them). Each one is logged; one that reached no channel tells whoever gave it,
 *  with the real reason. */
async function sendLate(admin: SupabaseClient, to: string, items: LateItem[], waOn: boolean, now: Date): Promise<{ sent: number; skipped: number }> {
  const ar = items[0].ar;
  const pushOff = items[0].pushOff;
  let pushed = false;
  let wa = 'off';
  let waError: string | null = null;
  const many = items.length > 1;
  if (!many) {
    const it = items[0];
    // from the 2nd reminder a given task offers «🔕 ذكّرني بعدين» (escalation matrix; snooze_state_for decides)
    const snooze = !it.self && ((await admin.rpc('snooze_state_for', { p_task: it.taskId, p_profile: to })).data as { allowed?: boolean } | null)?.allowed === true;
    pushed = !pushOff && (await sendPush([to], { title: it.title, body: it.text, data: { taskId: it.taskId, checkin: true }, ...(it.self ? {} : { categoryId: snooze ? 'late_snooze' : 'checkin' }) }, admin)) > 0;
    if (waOn) ({ state: wa, error: waError } = await lateOnWhatsApp(admin, to, items, ar, undefined, snooze));
  } else {
    const names = items.map((x) => `«${x.title}»`).join(ar ? '، ' : ', ');
    const title = ar ? `⏰ عندك ${arTasks(items.length)} فات موعدها` : `⏰ ${items.length} of your tasks passed their due time`;
    const body = ar ? `${names}. افتحها وقل لي: خلصت، تبي وقت، ولا تحتاج مساعدة؟` : `${names}. Open them and tell me: done, need time, or need help?`;
    pushed = !pushOff && (await sendPush([to], { title, body, data: { url: `/38-tasks?ids=${items.map((x) => x.taskId).join(',')}` } }, admin)) > 0;
    if (waOn) ({ state: wa, error: waError } = await lateOnWhatsApp(admin, to, items, ar, title));
  }
  const delivered = pushed || wa === 'sent';
  // why it reached nobody, in the giver's words (never "no app" when push was only switched off)
  const why = (lang: 'en' | 'ar', name: string) => {
    const en = lang === 'en';
    const noPush = pushOff ? (en ? 'has notifications off' : 'قافل الإشعارات') : en ? "doesn't have the app on a phone" : 'ما عنده التطبيق على جواله';
    const noWa = !waOn
      ? (en ? 'and WhatsApp off' : 'وقافل واتساب')
      : wa === 'not_connected'
        ? (en ? 'and no WhatsApp with Muntej' : 'وما ربط واتساب مع منتج')
        : en ? "and WhatsApp didn't go through" : 'وواتساب ما وصل';
    return `${name} ${noPush} ${noWa}`;
  };
  for (const it of items) {
    await admin.from('activity_log').insert({
      actor_type: 'muntej',
      subject_id: to,
      task_id: it.taskId,
      action: 'late_reminder',
      summary: `Late reminder for "${it.rawTitle}" (push: ${pushed ? 'sent' : pushOff ? 'off' : 'not sent'}, WhatsApp: ${wa}${many ? `, one message with ${items.length} tasks` : ''})`,
      summary_ar: `تذكير بـ«${it.rawTitle}» المتأخرة (إشعار: ${pushed ? 'وصل' : pushOff ? 'مقفل' : 'ما وصل'}، واتساب: ${wa === 'sent' ? 'وصل' : wa}${many ? `، رسالة وحدة فيها ${arTasks(items.length)}` : ''})`,
      reason: 'The task passed its date: reminded on every channel the person has',
    });
    // Meta's reason for a WhatsApp that didn't go is kept even when the push reached them (9 Dec 2026). The status must
    // land whatever happens to that note: a row left 'scheduled' is taken back and sent again (R205)
    const done = delivered ? { status: 'sent', sent_at: now.toISOString() } : { status: 'skipped', skip_reason: `${pushOff ? 'push_off' : 'no_device'},whatsapp_${wa}` };
    const { error: upErr } = await admin.from('followups').update({ ...done, wa_error: waError }).eq('id', it.id);
    if (upErr) {
      console.error('late followup update', it.id, upErr);
      await admin.from('followups').update(done).eq('id', it.id);
    }
    // the giver's line goes out now, in this run, saying what happened (one update: nothing can send it in between)
    if (delivered)
      await giverLine(admin, it.taskId, it.dueAt, {
        body: `It was due ${dueText(it.dueAt, false)}. I reminded ${it.nameEn.split(' ')[0]} and I'm following it up.`,
        body_ar: `كان موعدها ${dueText(it.dueAt, true)}. ذكّرت ${it.nameAr.split(' ')[0]} وأتابعها معه.`,
      });
    // reached nobody: whoever gave it hears it now. The "it went late" line of this minute is corrected in place while
    // it hasn't gone out yet (one honest line, not two that disagree); otherwise one more line, once per due date
    if (!delivered && it.assigner && it.assigner !== to) {
      const name = it.nameEn.split(' ')[0];
      const nameAr = it.nameAr.split(' ')[0];
      const fix = {
        title: `${name} didn't get the reminder for "${it.rawTitle}"`,
        body: `It's late, and ${why('en', name)}. Call them.`,
        title_ar: `${nameAr} ما وصله تذكير «${it.rawTitle}»`,
        body_ar: `فات موعدها، و${why('ar', nameAr)}. كلّمه.`,
      };
      if (!(await giverLine(admin, it.taskId, it.dueAt, fix)))
        await admin.from('alerts').insert({ profile_id: it.assigner, kind: 'task_late', subject_id: to, task_id: it.taskId, ...fix, dedupe_key: `unreached:${it.taskId}:${it.dueAt}` });
    }
  }
  if (delivered)
    await admin.from('activity_log').insert({
      actor_type: 'muntej',
      subject_id: to,
      task_id: items[0].taskId,
      action: 'followup_sent',
      summary: `Followed up on ${items.length} late task${many ? 's' : ''}`,
      summary_ar: `تابعت على ${arTasks(items.length)} متأخرة`,
      reason: 'Late reminder',
    });
  return delivered ? { sent: items.length, skipped: 0 } : { sent: 0, skipped: items.length };
}

/** late tasks on WhatsApp. Inside the 24 h window: one task = its card with buttons; 2+ = ONE list message, a row per
 *  task (a tap opens its card, «lt:<task>»). Outside it Meta allows only the template: its tap opens that task's card
 *  (one) or the doer's late list (2+), never a list without them. */
/** how the late WhatsApp went, with Meta's own words when it didn't (kept on the reminder, 9 Dec 2026) */
async function lateOnWhatsApp(admin: SupabaseClient, profileId: string, items: LateItem[], ar: boolean, header?: string, snooze = false): Promise<{ state: string; error: string | null }> {
  try {
    const state = await lateOnWhatsAppSend(admin, profileId, items, ar, header, snooze);
    return { state, error: state === 'error' ? waLastError() || 'not sent' : null };
  } catch (e) {
    console.error('late whatsapp', String(e));
    return { state: 'error', error: String(e).slice(0, 400) };
  }
}

async function lateOnWhatsAppSend(admin: SupabaseClient, profileId: string, items: LateItem[], ar: boolean, header?: string, snooze = false): Promise<string> {
  if (!waConfigured()) return 'not_configured';
  if ((await consoleSeats(admin, [profileId])).has(profileId)) return 'console';
  const { data: p } = await admin.from('profiles').select('phone, full_name, full_name_ar, wa_last_inbound_at').eq('id', profileId).maybeSingle();
  if (!p?.phone) return 'not_connected';
  // «T2 · …» when the login has two companies (R95)
  const company = (await companyTags(admin, [profileId])).get(profileId) ?? '';
  try {
    if (!inWindow(p.wa_last_inbound_at as string | null)) {
      const name = (((ar && p.full_name_ar) || p.full_name || '') as string).split(' ')[0];
      const what = items.length === 1 ? items[0].title : ar ? `${arTasks(items.length)} فات موعدها` : `${items.length} late tasks`;
      const tap = items.length === 1 ? `lt:${items[0].taskId}` : `lm:${await pend(admin, profileId, { late_ids: items.map((x) => x.taskId) })}`;
      return (await waTemplate(p.phone as string, ACTION_TEMPLATE(), ar ? 'ar' : 'en', [name, company ? `${company} · ${what}` : what], tap)) ? 'sent' : 'error';
    }
    if (items.length === 1) return await lateCardWa(admin, profileId, items[0].taskId, items[0].title, items[0].text, ar, items[0].self, snooze);
    const rows = items.slice(0, 10).map((x) => ({ id: `lt:${x.taskId}`, title: shortTitle({ title: x.title }, 24), description: `${ar ? 'فات موعدها' : 'Due'} ${dueText(x.dueAt, ar)}`.slice(0, 72) }));
    const more = items.length > 10 ? (ar ? `\nوفيه ${arTasks(items.length - 10)} ثانية بالتطبيق` : `\n${items.length - 10} more in the app`) : '';
    const ask = ar ? 'اختر وحدة وقل لي: خلصت، تبي وقت، ولا تحتاج مساعدة' : 'Pick one and tell me: done, need time, or need help';
    const body = rtl(ar, `${company ? `*${company}*\n` : ''}*${header}*\n${ask}${more}`);
    return (await waList(p.phone as string, body, ar ? 'المهام المتأخرة' : 'Late tasks', rows)) ? 'sent' : 'error';
  } finally {
    // (a throw is the reason too: lateOnWhatsApp keeps it with the reminder)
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
