// The task page, split in two (owner, 8 Nov: "add sections in each task, one for current state and if any action
// required to be in different section and very clear to user to take actions"; design/examples/task-sections.png):
//   «🔔 مطلوب منك»   only what this person must do now, each with its own button (amber, so it stands out)
//   «📍 الحالة الآن» where the task stands: status, Muntej's next follow-up, clarity, steps, proof
import { Linking, Pressable, Share, View } from 'react-native';
import { useState } from 'react';
import { APP_STORE_URL, PLAY_URL, joinLink, whatsappUrl } from '@/features/invite/api';
import { AppText, Card } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { intlTag } from '@/lib/i18n/locale';
import { registerStrings, useScreenT } from '@/lib/i18n/register';
import type { Profile } from '@/lib/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { featureUsed } from '@/features/launch/launch';
import { TourTarget } from '@/features/walkthrough/TourTarget';

const en = {
  needsYou: '🔔 Needed from you ({{n}})',
  now: '📍 Where it stands',
  status: 'Status',
  next: 'Next follow-up',
  clarity: 'Clarity',
  steps: 'Steps',
  proof: 'Proof',
  set: 'Set the {{what}}',
  add: 'Add',
  askAbout: 'Ask {{name}} about the {{what}}',
  ask: 'Ask',
  asked: 'Asked ✓',
  review: '{{name}} finished it: approve it or send it back',
  reviewBtn: 'Review',
  remind: 'I’ll remind {{name}} {{when}}',
  remindYou: 'I’ll remind you {{when}}',
  remindedYou: 'I reminded you twice: pick a new date, finish it, or cancel it',
  remindedThem: 'I reminded {{name}} twice: it’s your call now',
  movedByMe: 'I moved it myself without asking you. Its first date was {{when}}',
  restore: 'Put the first date back',
  notReached: 'This hasn’t reached {{name}} yet: no notifications on their phone and no WhatsApp',
  sendLink: 'Send a link',
  linkMsg: 'There’s a task for you on Muntej: «{{title}}». Open this to sign in and see it: {{url}}',
  openMsg: 'There’s a task for you on Muntej: «{{title}}». Open the app (or get it here: {{url}}) and turn on its notifications',
  noNext: 'Nothing planned',
  clarityLine: '{{pct}}% · missing {{what}}',
  clarityFull: '100% · clear',
  stepsLine: '{{done}} of {{n}} done',
  noSteps: 'No steps yet',
  proofNone: 'Not asked for',
  proofLine: '{{n}} attached',
  proofWaiting: 'Asked for, nothing yet',
  and: ' and ',
  st_draft: 'Nobody has it yet',
  st_assigned: 'With them · not confirmed yet',
  st_assigned_seen: 'With them · seen',
  st_in_progress: 'Working on it',
  st_blocked: 'Stuck: they need help',
  st_submitted: 'Finished · waiting for review',
  st_returned: 'Sent back for changes',
  st_done: 'Done ✓',
  st_cancelled: 'Cancelled',
};
const ar: typeof en = {
  needsYou: '🔔 مطلوب منك ({{n}})',
  now: '📍 الحالة الآن',
  status: 'الحالة',
  next: 'المتابعة الجاية',
  clarity: 'الوضوح',
  steps: 'الخطوات',
  proof: 'الإثبات',
  set: 'حدد {{what}}',
  add: 'أضف',
  askAbout: 'اسأل {{name}} عن {{what}}',
  ask: 'اسأل',
  asked: 'سألت ✓',
  review: '{{name}} خلّصها: اعتمدها أو رجّعها',
  reviewBtn: 'راجعها',
  remind: 'بذكّر {{name}} {{when}}',
  remindYou: 'بذكّرك {{when}}',
  remindedYou: 'ذكّرتك مرتين: اختر موعد جديد، أو خلّصها، أو ألغها',
  remindedThem: 'ذكّرت {{name}} مرتين: القرار الحين عندك',
  movedByMe: 'أجّلتها أنا بدون ما أسألك. موعدها الأصلي كان {{when}}',
  restore: 'رجّع الموعد الأصلي',
  notReached: 'ما وصلت لـ{{name}} للحين: ما عنده تنبيهات ولا واتساب',
  sendLink: 'أرسل له رابط',
  linkMsg: 'فيه مهمة لك في منتج: «{{title}}». افتح الرابط وتدخل وتشوفها: {{url}}',
  openMsg: 'فيه مهمة لك في منتج: «{{title}}». افتح التطبيق (أو نزّله من هنا: {{url}}) وشغّل تنبيهاته',
  noNext: 'ما فيه شي مخطط',
  clarityLine: '{{pct}}٪ · ناقص {{what}}',
  clarityFull: '100٪ · واضحة',
  stepsLine: 'خلص {{done}} من {{n}}',
  noSteps: 'ما فيه خطوات للحين',
  proofNone: 'ما انطلب',
  proofLine: 'مرفق {{n}}',
  proofWaiting: 'انطلب، وما وصل شي للحين',
  and: ' و',
  st_draft: 'ما أحد ماسكها للحين',
  st_assigned: 'وصلتهم · ما أكدوا الاستلام',
  st_assigned_seen: 'وصلتهم · شافوها',
  st_in_progress: 'شغّالين عليها',
  st_blocked: 'متعطّلة: يحتاجون مساعدة',
  st_submitted: 'خلصت · تنتظر المراجعة',
  st_returned: 'رجعت للتعديل',
  st_done: 'خلصت ✓',
  st_cancelled: 'ملغية',
};
export const SECTIONS_NS = registerStrings('taskSections', { en, ar });

export type DetailKey = 'due' | 'doneDef' | 'budget';
type Task = {
  title?: string;
  id: string;
  due_at: string | null;
  status: string;
  owner_id: string | null;
  assigner_id: string | null;
  seen_at?: string | null;
  proof_required?: string | null;
  followups?: { recipient_id: string | null; scheduled_at: string; status: string }[];
  subtasks?: { done: boolean }[];
  evidence?: unknown[];
};

export function TaskSections({
  task,
  me,
  team,
  missing,
  clarity,
  whatOf,
  doing,
  reviewer,
  asked,
  onAdd,
  onAsk,
  onReview,
}: {
  task: Task;
  me: Profile | undefined;
  team: Profile[];
  /** details still missing, in the order to ask for them */
  missing: DetailKey[];
  clarity: number;
  /** the detail's name ("budget" / "الميزانية") */
  whatOf: (k: DetailKey) => string;
  /** I'm the one doing it (I ask the giver); otherwise I gave it or manage them (I add it) */
  doing: boolean;
  /** it's finished and the call is mine */
  reviewer: boolean;
  asked: Partial<Record<DetailKey, boolean>>;
  onAdd: (k: DetailKey) => void;
  onAsk: (k: DetailKey) => void;
  onReview: () => void;
}) {
  const { t } = useScreenT(SECTIONS_NS);
  const { lang } = useDirection();
  const first = (id: string | null | undefined) => {
    const p = team.find((x) => x.id === id);
    return p ? ((lang === 'ar' && p.full_name_ar) || p.full_name).split(' ')[0] : '';
  };
  const giver = first(task.assigner_id);
  const owner = first(task.owner_id);
  const finished = ['done', 'cancelled'].includes(task.status);

  // what this person must do now
  const actions: { key: string; text: string; button: string; done?: boolean; onPress: () => void }[] = [];
  if (reviewer) actions.push({ key: 'review', text: t('review', { name: owner }), button: t('reviewBtn'), onPress: onReview });
  if (!finished && !!me && (doing ? !!giver : true))
    for (const k of missing)
      actions.push(
        doing
          ? { key: k, text: t('askAbout', { name: giver, what: whatOf(k) }), button: asked[k] ? t('asked') : t('ask'), done: !!asked[k], onPress: () => onAsk(k) }
          : { key: k, text: t('set', { what: whatOf(k) }), button: `${t('add')} ${whatOf(k)}`, onPress: () => onAdd(k) },
      );

  // Saree3 moved this date himself before 30 Nov 2026 («أجّلتها…»): one tap puts the first date back (owner: "you
  // changed the deadline without any approval"); nothing changes without the tap
  const qc = useQueryClient();
  const origDue = useQuery({
    queryKey: ['originalDue', task.id],
    enabled: !finished && !!me,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('original_due' as never, { p_task: task.id } as never);
      if (error) throw error;
      return (data as unknown as string | null) ?? null;
    },
  });
  const restore = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('restore_original_due' as never, { p_task: task.id } as never);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.setQueryData(['originalDue', task.id], null);
      featureUsed('restore_date');
      qc.invalidateQueries({ queryKey: ['task'] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
  if (origDue.data && !restore.isSuccess)
    actions.push({
      key: 'restore',
      text: t('movedByMe', {
        when: new Intl.DateTimeFormat(intlTag(lang, 'ar-SA-u-nu-latn-ca-gregory', 'en-GB'), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Riyadh' }).format(new Date(origDue.data)),
      }),
      button: t('restore'),
      done: restore.isPending,
      onPress: () => restore.mutate(),
    });

  // given to someone Muntej can't reach (no notifications, no WhatsApp) and not opened yet: the giver knows, and sends a
  // sign-in link from here (owner, 30 Nov 2026: "no need for human interaction")
  const reach = useQuery({
    queryKey: ['taskReach', task.id],
    enabled: !finished && !doing && !!me && !!task.owner_id && !task.seen_at,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('task_reach' as never, { p_task: task.id } as never);
      if (error) throw error;
      return (data as unknown as { seen: boolean; push: boolean; whatsapp: boolean; phone: string | null } | null) ?? null;
    },
  });
  const [linkSent, setLinkSent] = useState(false);
  const taskTitle = task.title;
  if (reach.data && !reach.data.seen && !reach.data.push && !reach.data.whatsapp)
    actions.push({
      key: 'reach',
      text: t('notReached', { name: owner || '…' }),
      button: t('sendLink'),
      done: linkSent,
      onPress: async () => {
        try {
          // someone who never signed in gets a one-time join link; anyone else, the task and where to get the app
          const url = await joinLink(task.owner_id!).catch(() => null);
          const msg = url ? t('linkMsg', { title: taskTitle ?? '', url }) : t('openMsg', { title: taskTitle ?? '', url: `${APP_STORE_URL} · ${PLAY_URL}` });
          if (reach.data?.phone) await Linking.openURL(whatsappUrl(msg, reach.data.phone));
          else await Share.share({ message: msg });
          setLinkSent(true);
        } catch {
          // the share sheet was closed: nothing to do
        }
      },
    });

  // where it stands
  const status = task.status === 'assigned' && task.seen_at ? t('st_assigned_seen') : t(`st_${task.status}`);
  const next = (task.followups ?? []).filter((f) => f.status === 'scheduled').sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0];
  // a late open task with nothing queued: Saree3's late reminder goes the next working morning (owner, 30 Nov 2026:
  // the card said «ما فيه شي مخطط» on a late task, so it looked like nobody would remind him)
  const isLateNow = !next && !finished && !!task.due_at && Date.parse(task.due_at) < Date.now();
  // what the autopilot will really do (reviewer, 30 Nov): at most 2 late reminders per date, and only when chasing is on
  const chase = useQuery({
    queryKey: ['lateReminders', task.id, task.due_at],
    enabled: isLateNow && !!me,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('late_reminders' as never, { p_task: task.id } as never);
      if (error) throw error;
      return (data as unknown as { sent: number; on: boolean } | null) ?? null;
    },
  });
  const lateAt = isLateNow && chase.data?.on && chase.data.sent < 2 ? nextWorkingMorning(Date.now()) : null;
  const remindedTwice = isLateNow && !!chase.data?.on && chase.data.sent >= 2;
  const fmtWhen = (iso: string | number) =>
    new Intl.DateTimeFormat(intlTag(lang, 'ar-SA-u-nu-latn-ca-gregory', 'en-GB'), { weekday: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Riyadh' }).format(new Date(iso));
  const when = next ? fmtWhen(next.scheduled_at) : '';
  const steps = task.subtasks ?? [];
  const proofs = task.evidence?.length ?? 0;
  const lines: [string, string][] = [
    [t('status'), status],
    [
      t('next'),
      next && !finished
        ? t('remind', { name: first(next.recipient_id) || owner, when })
        : lateAt
          ? doing
            ? t('remindYou', { when: fmtWhen(lateAt) })
            : t('remind', { name: owner, when: fmtWhen(lateAt) })
          : remindedTwice
            ? doing
              ? t('remindedYou')
              : t('remindedThem', { name: owner })
            : t('noNext'),
    ],
    [t('clarity'), missing.length ? t('clarityLine', { pct: clarity, what: missing.map(whatOf).join(t('and')) }) : t('clarityFull')],
    [t('steps'), steps.length ? t('stepsLine', { done: steps.filter((s) => s.done).length, n: steps.length }) : t('noSteps')],
    [t('proof'), proofs ? t('proofLine', { n: proofs }) : task.proof_required && task.proof_required !== 'none' ? t('proofWaiting') : t('proofNone')],
  ];

  return (
    <View style={{ gap: spacing.md }}>
      {actions.length > 0 && (
        <View style={{ borderRadius: radius.card, borderWidth: 1.5, borderColor: colors.gold, backgroundColor: colors.amberTint, padding: spacing.lg, gap: spacing.sm }}>
          <AppText variant="cardTitle" weight="bold" color="amberStrong">
            {t('needsYou', { n: actions.length })}
          </AppText>
          {actions.map((a) => (
            <TourTarget key={a.key} id={a.key === 'restore' ? 'task.restore' : `task.need.${a.key}`}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md }}>
              <AppText style={{ flex: 1 }}>{a.text}</AppText>
              <Pressable
                onPress={a.onPress}
                disabled={a.done}
                accessibilityRole="button"
                accessibilityLabel={a.text}
                style={({ pressed }) => ({
                  minHeight: sizes.touch - 6,
                  justifyContent: 'center',
                  paddingHorizontal: spacing.lg,
                  borderRadius: radius.pill,
                  backgroundColor: a.done ? colors.greenTint : colors.amberStrong,
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <AppText variant="small" weight="bold" color={a.done ? 'greenText' : 'onDark'}>
                  {a.button}
                </AppText>
              </Pressable>
            </View>
            </TourTarget>
          ))}
        </View>
      )}
      <Card style={{ gap: 0 }}>
        <AppText variant="cardTitle" weight="bold" style={{ marginBottom: spacing.sm }}>
          {t('now')}
        </AppText>
        {lines.map(([k, v], i) => (
          <View key={k} style={{ flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.sm, borderTopWidth: i ? 1 : 0, borderTopColor: colors.border }}>
            <AppText variant="small" color="textMuted" style={{ width: 96 }}>
              {k}
            </AppText>
            <AppText variant="small" style={{ flex: 1 }}>
              {v}
            </AppText>
          </View>
        ))}
      </Card>
    </View>
  );
}

/** 09:00 Riyadh on the next working day (Sun–Thu), or today's 09:00 when it is still ahead on a working day */
function nextWorkingMorning(now: number): number {
  const RIYADH = 3 * 3_600_000;
  const DAY = 86_400_000;
  const l = new Date(now + RIYADH);
  let d = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) - RIYADH;
  const work = (t: number) => ![5, 6].includes(new Date(t + RIYADH).getUTCDay());
  if (!(work(d) && d + 9 * 3_600_000 > now)) {
    d += DAY;
    while (!work(d)) d += DAY;
  }
  return d + 9 * 3_600_000;
}
