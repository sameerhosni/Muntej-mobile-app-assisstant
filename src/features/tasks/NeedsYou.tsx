// «يحتاجك» — the first tab on Tasks (owner, 9 Nov, N20: "add a tab under المهام called يحتاجك to find all tasks
// assigned to me… the employee asked for clarifications / the due date, and it didn't show on the manager UI, even the
// request to refuse the task"). Everything waiting on you, each decided on its row:
//   finished work to review (Approve / Send back) · more time, busy, approval and other decisions (Yes / No)
//   questions and comments from the person doing a task (open it to answer)
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppText, Card } from '@/components/ui';
import { colors, radius, sizes, spacing, type ColorToken } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { registerStrings, useScreenT } from '@/lib/i18n/register';
import { supabase } from '@/lib/supabase';
import { useDecisions, useMyProfile, useTasks, useTeam, type DecisionWithContext } from '@/lib/api';
import { useResolveDecision } from '@/features/decisions/useResolveDecision';
import { invalidateTaskData, keepTask, setTaskOwner, setTaskStatus } from '@/features/chat/api';
import { useCancelFlow } from './CancelFlow';
import { useIncomingCount } from '@/features/incoming/api';
import { useEvidenceActions, useOpenEvidence, type EvidenceNote } from '@/features/done-evidence/api';
import { useNoteLine } from '@/features/done-evidence/DoneNote';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { EscalationCard } from '@/features/escalation/EscalationCard';
import { escalationOf, type EscalationCardRow } from '@/features/escalation/api';
import { ManagerAskCard } from '@/features/ask-manager/AskManager';
import { isManagerAsk } from '@/features/ask-manager/api';
import { useFeatureOn } from '@/lib/useFeatureOn';
import { dropDecision, dropNeed } from '@/features/finished-leaves/leave';
import { featureUsed } from '@/features/launch/launch';

const NS = registerStrings('needsYouTab', {
  en: {
    tab: 'Needs you',
    review: '👀 Waiting for your approval',
    finished: '{{name}} finished it',
    ask: '❓ Asks you',
    comment: '💬 Wrote to you',
    time: '⏰ Wants more time',
    busy: '✋ Too busy for it',
    approval: '✅ Asks for your approval',
    decision: '⚖️ Your call',
    approve: '✓ Approve',
    sendBack: '↩ Send back',
    yes: '✓ Agree',
    no: '✕ No',
    takeBack: '✓ Take it back',
    keepIt: '✕ No, they keep it',
    openReply: '💬 Open and reply',
    cancel: '✕ Asks you to cancel it',
    askup: '📨 A request for you',
    owner: '👤 Has no owner',
    ownerSub: 'Pick who does it',
    mine: '🙋 I’ll do it',
    pickSomeone: 'Pick someone',
    takeOn: '✓ Take it on',
    notNow: 'Not now',
    cancelIt: '✕ Cancel it',
    keepTask: '👍 Keep it',
    done: 'Done ✓',
    empty: 'Nothing waits on you 👌',
    failed: 'Didn’t save. Try again?',
    evidence: '✓ Looks done already',
    closeIt: 'Close it ✓',
    stillOpen: 'No, still open',
    saving: '… Saving',
    failedRetry: 'Didn’t save · try again',
  },
  ar: {
    tab: 'يحتاجك',
    review: '👀 تنتظر اعتمادك',
    finished: '{{name}} خلّصها',
    ask: '❓ يسألك',
    comment: '💬 كتب لك',
    time: '⏰ يبي وقت أكثر',
    busy: '✋ مشغول عنها',
    approval: '✅ يطلب موافقتك',
    decision: '⚖️ القرار لك',
    approve: '✓ اعتمد',
    sendBack: '↩ رجّعها',
    yes: '✓ موافق',
    no: '✕ لا',
    takeBack: '✓ خذها منه',
    keepIt: '✕ لا، يكمّل',
    openReply: '💬 افتحها وردّ',
    cancel: '✕ يطلب تلغيها',
    askup: '📨 طلب لك',
    owner: '👤 ما لها مسؤول',
    ownerSub: 'حدد مين يسويها',
    mine: '🙋 عندي',
    pickSomeone: 'اختر شخص',
    takeOn: '✓ أضفها لي',
    notNow: 'تجاهل',
    cancelIt: '✕ ألغها',
    keepTask: '👍 خلّها',
    done: 'تم ✓',
    empty: 'ما فيه شي ينتظرك 👌',
    failed: 'ما انحفظ. جرّب مرة ثانية؟',
    evidence: '✓ يبان إنها خلصت',
    closeIt: 'قفّلها ✓',
    stillOpen: 'لا، باقية',
    saving: '… أحفظها',
    failedRetry: 'ما انحفظت · حاول مرة ثانية',
  },
});
export const NEEDS_NS = NS;

type AskAlert = { id: string; kind: 'detail_asked' | 'task_comment' | 'cancel_asked'; task_id: string; subject_id: string | null; title: string; title_ar: string | null; body: string | null; body_ar: string | null };

export type NeedRow = {
  key: string;
  kind: 'review' | 'ask' | 'comment' | 'time' | 'busy' | 'approval' | 'decision' | 'cancel' | 'askup' | 'owner' | 'evidence';
  title: string;
  sub: string;
  taskId: string | null;
  decision?: DecisionWithContext;
  alertIds?: string[];
  /** «✓ يبان إنها خلصت» (owner, 4 Dec 2026) */
  note?: EvidenceNote;
};

const TONE: Record<NeedRow['kind'], { bg: ColorToken; fg: ColorToken }> = {
  review: { bg: 'greenTint', fg: 'greenText' },
  ask: { bg: 'amberTint', fg: 'amberText' },
  comment: { bg: 'purpleTint', fg: 'purple' },
  time: { bg: 'primaryTint', fg: 'primary' },
  busy: { bg: 'redTint', fg: 'red' },
  approval: { bg: 'greenTint', fg: 'greenText' },
  decision: { bg: 'purpleTint', fg: 'purple' },
  cancel: { bg: 'redTint', fg: 'red' },
  askup: { bg: 'primaryTint', fg: 'primary' },
  owner: { bg: 'amberTint', fg: 'amberText' },
  evidence: { bg: 'greenTint', fg: 'greenText' },
};

/** Everything waiting on the signed-in person (also gives the tab its count). */
export function useNeedsYou() {
  const { lang } = useDirection();
  const { t } = useScreenT(NS);
  const me = useMyProfile();
  const meId = me.data?.id;
  const team = useTeam();
  const tasks = useTasks();
  const decisions = useDecisions('pending');
  const asks = useQuery({
    queryKey: ['needsYouAsks', meId],
    enabled: !!meId,
    queryFn: async () => {
      const { data, error } = await (supabase as unknown as { from: (t: string) => any })
        .from('alerts')
        .select('id, kind, task_id, subject_id, title, title_ar, body, body_ar')
        .eq('profile_id', meId)
        .in('kind', ['detail_asked', 'task_comment', 'cancel_asked'])
        .is('read_at', null)
        .not('task_id', 'is', null)
        .gte('created_at', new Date(Date.now() - 14 * 86_400_000).toISOString())
        .order('created_at', { ascending: false })
        .limit(40);
      if (error) throw new Error(error.message);
      return (data ?? []) as AskAlert[];
    },
  });
  const ar = lang === 'ar';
  const first = (id: string | null | undefined) => {
    const p = id ? (team.data ?? []).find((x) => x.id === id) : undefined;
    return p ? ((ar && p.full_name_ar) || p.full_name).split(' ')[0] : '…';
  };
  const titleOf = (id: string | null) => (id ? (tasks.data ?? []).find((x) => x.id === id)?.title : undefined);
  const oneOn = useOneNeedsYouOn();
  const incoming = useIncomingCount();
  const shared = useQuery({
    queryKey: ['needsYouItems', meId],
    enabled: oneOn && !!meId,
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as unknown as (fn: string) => Promise<{ data: unknown; error: { message: string } | null }>)('my_needs_you');
      if (error) throw new Error(error.message);
      return (data ?? []) as { kind: string; task_id: string | null; decision_id: string | null }[];
    },
  });

  const reviews: NeedRow[] = (tasks.data ?? [])
    // finished work that is yours to approve: the shared list decides (you gave it, or a review round names you)
    .filter((x) => x.status === 'submitted' && x.owner_id !== meId)
    .map((x) => ({ key: `r-${x.id}`, kind: 'review' as const, title: x.title, sub: t('finished', { name: first(x.owner_id) }), taskId: x.id }));
  // a task you made in the chat that still has nobody on it (owner, 3 Dec 2026, R185): the shared list decides which
  const ownerless: NeedRow[] = (tasks.data ?? [])
    .filter((x) => x.status === 'draft' && !x.owner_id && x.assigner_id === meId && (x.source === 'text' || x.source === 'voice') && Date.now() - Date.parse(x.created_at) < 30 * 86_400_000)
    .map((x) => ({ key: `o-${x.id}`, kind: 'owner' as const, title: x.title, sub: t('ownerSub'), taskId: x.id }));
  // «✓ يبان إنها خلصت» (owner, 4 Dec 2026): a task a later message shows finished, one row per task with the words
  const notes = useOpenEvidence(!!meId);
  const noteLine = useNoteLine();
  const OPEN_TASK = ['assigned', 'in_progress', 'blocked', 'returned'];
  const looksDone: NeedRow[] = Object.values(
    (notes.data ?? []).reduce<Record<string, EvidenceNote>>((m, n) => (m[n.task_id] ??= n, m), {}),
  )
    // only notes this seat may answer: doing the task, or it was found in their mailbox (the giver reads the rest — R138)
    .filter((n) => {
      const tk = (tasks.data ?? []).find((x) => x.id === n.task_id);
      return OPEN_TASK.includes(tk?.status ?? '') && (tk?.owner_id === meId || n.profile_id === meId);
    })
    .map((n) => ({
      key: `e-${n.task_id}`,
      kind: 'evidence' as const,
      title: titleOf(n.task_id) ?? '',
      sub: noteLine({ quote: n.quote, by: n.said_by, source: n.source, at: n.said_at }),
      taskId: n.task_id,
      note: n,
    }));
  const rowsRaw: NeedRow[] = [
    ...reviews,
    ...ownerless,
    ...looksDone,
    ...(decisions.data ?? []).map((d) => {
      const kind: NeedRow['kind'] =
        d.type === 'extension_request' ? 'time' : d.type === 'priority_question' ? 'busy' : d.type === 'approval_request' ? 'approval' : (d.type as string) === 'task_request' ? 'askup' : 'decision';
      const words = (ar && d.recommendation_ar) || d.recommendation || d.recommendation_reason || '';
      return {
        key: `d-${d.id}`,
        kind,
        title: d.task?.title ?? ((ar && d.title_ar) || d.title),
        sub: [d.requester ? first(d.requester.id) : null, words ? `«${words}»` : null].filter(Boolean).join(' · '),
        taskId: d.task_id,
        decision: d,
      };
    }),
    // one row per task for questions / comments (several asks on one task read as one)
    ...Object.values(
      (asks.data ?? [])
        // a cancel request on a task that has closed since has nothing left to decide (reviewer, 10 Nov)
        .filter((a) => a.kind !== 'cancel_asked' || !['done', 'cancelled'].includes((tasks.data ?? []).find((x) => x.id === a.task_id)?.status ?? ''))
        .reduce<Record<string, AskAlert[]>>((m, a) => ((m[`${a.kind}:${a.task_id}`] ??= []).push(a), m), {}),
    ).map((list) => {
      const a = list[0];
      return {
        key: `a-${a.kind}-${a.task_id}`,
        kind: a.kind === 'task_comment' ? ('comment' as const) : a.kind === 'cancel_asked' ? ('cancel' as const) : ('ask' as const),
        title: titleOf(a.task_id) ?? ((ar && a.title_ar) || a.title),
        sub:
          a.kind === 'detail_asked'
            ? (ar && a.title_ar) || a.title
            : [first(a.subject_id), (ar && a.body_ar) || a.body ? `«${((ar && a.body_ar) || a.body || '').slice(0, 90)}»` : null].filter(Boolean).join(' · '),
        taskId: a.task_id,
        alertIds: list.map((x) => x.id),
      };
    }),
  ];
  // only what the shared list holds (needs_you_items, the same one WhatsApp and the report read — reviewer, 11 Nov):
  // one number everywhere
  const keep = (r: NeedRow) => {
    // the shared list didn't come (offline, an error): keep everything rather than say «nothing waits» (R61)
    if (!shared.data) return true;
    const list = shared.data;
    if (r.decision) return list.some((i) => i.kind === 'request' && i.decision_id === r.decision!.id);
    const kind = r.kind === 'ask' ? 'question' : r.kind;
    return list.some((i) => i.kind === kind && i.task_id === r.taskId);
  };
  // whoever is stuck waiting on your answer first, then finished work, then questions and comments (owner, 11 Nov)
  const ORDER: Record<NeedGroup, number> = { requests: 0, reviews: 1, questions: 2 };
  const rows = oneOn ? rowsRaw.filter(keep).sort((a, b) => ORDER[groupOf(a.kind)] - ORDER[groupOf(b.kind)]) : rowsRaw;
  // tasks found in your tools: their own filter, never in the count (owner, 11 Nov)
  return {
    rows,
    // the number everywhere is the shared list's own length (the rows may still be loading behind it — QA, 11 Nov:
    // Tasks said 4 while the tab said 8)
    count: oneOn && shared.data ? shared.data.length : rows.length,
    tools: incoming.count,
    oneOn,
    loading: tasks.isLoading || decisions.isLoading || asks.isLoading || (oneOn && shared.isLoading),
    // the number isn't known until the shared list came: a failed or dropped request shows no number rather than one
    // the other screens don't say (QA, 12 Nov: Home said 4 while the tab said 8 after a dropped request)
    counting: tasks.isLoading || decisions.isLoading || asks.isLoading || (oneOn && !shared.data),
    // couldn't load what waits: never «ما فيه شي ينتظرك»
    error: oneOn && (shared.isError || tasks.isError || decisions.isError),
    errorValue: shared.error ?? tasks.error ?? decisions.error,
    /** load the shared list and its sources again (Home's «حاول مرة ثانية») */
    retry: () => {
      void shared.refetch();
      void tasks.refetch();
      void decisions.refetch();
    },
    meId,
    /** when the shared list last came from the server (a row that just left stays gone until a newer answer) */
    sharedAt: shared.dataUpdatedAt,
  };
}

/** the filters on «يحتاجك» (owner, 11 Nov, option 2) */
export type NeedGroup = 'requests' | 'reviews' | 'questions';
export const groupOf = (k: NeedRow['kind']): NeedGroup =>
  k === 'review' ? 'reviews' : k === 'ask' || k === 'comment' ? 'questions' : 'requests';

/** one «يحتاجك» for everything waiting on you: testers first (feature one_needs_you) */
export function useOneNeedsYouOn() {
  return (
    useQuery({
      queryKey: ['featureOn', 'one_needs_you'],
      queryFn: async () => (await supabase.rpc('feature_on' as never, { p_key: 'one_needs_you' } as never)).data === true,
      staleTime: 5 * 60_000,
    }).data === true
  );
}

export function NeedsYouList({ only, noDecisions = false }: { only?: NeedGroup; noDecisions?: boolean } = {}) {
  const { t } = useScreenT(NS);
  const qc = useQueryClient();
  const { lang } = useDirection();
  const all = useNeedsYou();
  const meId = all.meId;
  // «اللي خلص، يختفي» (3.00c, testers first): «… أحفظها» while saving, then the row leaves (and the count drops) once
  // the save went through; a failed save keeps it with «ما انحفظت · حاول مرة ثانية»
  const leaves = useFeatureOn('finished_leaves');
  const [gone, setGone] = useState<Record<string, number>>({});
  const left = (r: NeedRow) => r.key in gone && (!all.oneOn || all.sharedAt <= gone[r.key]);
  // on «يحتاجك» (the Decisions tab) the decisions are the screen's own cards: the rest is listed here
  const rows = all.rows.filter((r) => (!only || groupOf(r.kind) === only) && !(noDecisions && r.decision) && !left(r));
  const resolve = useResolveDecision();
  const teamRows = useTeam();
  const cancelFlow = useCancelFlow();
  const evidence = useEvidenceActions();
  const [state, setState] = useState<Record<string, 'busy' | 'done' | 'failed'>>({});

  const run = async (key: string, work: () => Promise<unknown>) => {
    setState((s) => ({ ...s, [key]: 'busy' }));
    try {
      await work();
      setState((s) => ({ ...s, [key]: 'done' }));
      if (leaves) {
        const r = all.rows.find((x) => x.key === key);
        if (r?.decision) dropDecision(qc, r.decision.id);
        else if (r) dropNeed(qc, r.kind === 'ask' ? 'question' : r.kind, r.taskId, r.alertIds);
        // (after the cache change: a newer answer from the server decides again, e.g. after «رجّعها»)
        setGone((g) => ({ ...g, [key]: Date.now() }));
        featureUsed('finished_leaves');
      }
      void invalidateTaskData(qc);
      void qc.invalidateQueries({ queryKey: ['needsYouAsks'] });
      void qc.invalidateQueries({ queryKey: ['alerts'] });
    } catch (e) {
      console.error('needs-you action failed:', e instanceof Error ? e.message : String(e));
      setState((s) => ({ ...s, [key]: 'failed' }));
    }
  };
  const open = (r: NeedRow) => {
    // a cancel request stays until it's settled (Cancel or Keep), opening the task doesn't answer it
    if (r.alertIds?.length && r.kind !== 'cancel') {
      void (supabase as unknown as { from: (t: string) => any })
        .from('alerts')
        .update({ read_at: new Date().toISOString() })
        .in('id', r.alertIds)
        .then(() => qc.invalidateQueries({ queryKey: ['needsYouAsks'] }));
    }
    if (r.taskId) router.push({ pathname: '/14-task-detail', params: { id: r.taskId } });
    else router.push('/04-decisions');
  };
  const decide = (r: NeedRow, outcome: 'approved' | 'declined') =>
    run(r.key, () => resolve.mutateAsync({ decision: r.decision!, outcome, meId: meId! }));

  // inside «يحتاجك» the screen says when nothing waits (its own empty card)
  if (!rows.length && noDecisions) return <View>{cancelFlow.ui}</View>;
  if (!rows.length)
    return (
      // the «رجّعها» line stays even when the last row just left
      <View style={{ minHeight: 160 }}>
        <Card style={{ alignItems: 'center', paddingVertical: spacing.xxl }}>
          <AppText color="greenText" weight="semibold">
            {t('empty')}
          </AppText>
        </Card>
        {cancelFlow.ui}
      </View>
    );

  return (
    <View style={{ gap: spacing.sm }}>
      {rows.map((r) => {
        // a late-task card (escalation matrix, 3.00b): its own answers (⏳ / 🔁 / ⬆️ or ✋ / 💬 / 🔁), never yes / no
        // «🙋 طلب من أروى: تاخذ …» (owner, 8 Dec 2026): its own answers (آخذها / أعطيها لـ… / لا، مع السبب), never yes / no (R200)
        if (r.decision && isManagerAsk(r.decision)) return <ManagerAskCard key={r.key} decision={r.decision as never} />;
        if (r.decision && escalationOf(r.decision))
          return <EscalationCard key={r.key} card={r.decision as unknown as EscalationCardRow} team={teamRows.data ?? []} />;
        const tone = TONE[r.kind];
        const st = state[r.key];
        const buttons: { label: string; primary?: boolean; onPress: () => void }[] =
          r.kind === 'review'
            ? [
                { label: t('approve'), primary: true, onPress: () => run(r.key, () => setTaskStatus(r.taskId!, 'done')) },
                { label: t('sendBack'), onPress: () => router.push({ pathname: '/15-review', params: { id: r.taskId! } }) },
              ]
            : r.kind === 'owner'
              ? [
                  {
                    label: t('mine'),
                    primary: true,
                    onPress: () =>
                      run(r.key, () => setTaskOwner(r.taskId!, meId!, lang)),
                  },
                  { label: t('pickSomeone'), onPress: () => open(r) },
                ]
            : r.kind === 'evidence' && r.note
              ? [
                  // a task that needs proof goes for review with the reply attached; the server decides (R107)
                  { label: t('closeIt'), primary: true, onPress: () => run(r.key, () => evidence.answer(r.note!, 'close')) },
                  { label: t('stillOpen'), onPress: () => run(r.key, () => evidence.answer(r.note!, 'keep')) },
                ]
            : r.kind === 'cancel'
              ? [
                  // the doer asked to cancel it: the giver settles it here (reviewer, 10 Nov)
                  // the same 6-second «رجّعها» as everywhere (the row itself already asked)
                  {
                    label: t('cancelIt'),
                    primary: true,
                    onPress: () =>
                      run(r.key, async () => {
                        if (!(await cancelFlow.cancelNow({ id: r.taskId!, title: r.title }))) throw new Error('cancel failed');
                      }),
                  },
                  { label: t('keepTask'), onPress: () => run(r.key, () => keepTask(r.taskId!)) },
                ]
              : r.decision
              ? [
                  { label: r.kind === 'busy' ? t('takeBack') : r.kind === 'askup' ? t('takeOn') : t('yes'), primary: true, onPress: () => decide(r, 'approved') },
                  { label: r.kind === 'busy' ? t('keepIt') : r.kind === 'askup' ? t('notNow') : t('no'), onPress: () => decide(r, 'declined') },
                ]
              : [{ label: t('openReply'), primary: true, onPress: () => open(r) }];
        return (
          // (the first «يبان إنها خلصت» row is where Saree3's walkthrough points: feature done_evidence)
          <TourTarget key={r.key} id={r.kind === 'evidence' ? 'needs.evidence' : `needs.${r.key}`}>
          <Card padding={spacing.md} style={{ gap: 6, opacity: st === 'done' ? 0.55 : 1 }}>
            <Pressable onPress={() => open(r)} accessibilityRole="link" style={{ gap: 3 }}>
              <View style={{ alignSelf: 'flex-start', backgroundColor: colors[tone.bg], borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 }}>
                <AppText variant="caption" weight="extrabold" color={tone.fg}>
                  {t(r.kind)}
                </AppText>
              </View>
              <AppText weight="bold" numberOfLines={2}>
                {r.title}
              </AppText>
              {!!r.sub && (
                <AppText variant="caption" color="textMuted" numberOfLines={2}>
                  {r.sub}
                </AppText>
              )}
            </Pressable>
            {leaves && st === 'busy' ? (
              <View style={{ minHeight: sizes.touch, borderRadius: radius.pill, backgroundColor: colors.chip, alignItems: 'center', justifyContent: 'center' }}>
                <AppText variant="small" weight="extrabold" color="textMuted">
                  {t('saving')}
                </AppText>
              </View>
            ) : st === 'done' ? (
              <AppText variant="small" weight="bold" color="greenText">
                {t('done')}
              </AppText>
            ) : (
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                {buttons.map((b) => (
                  <Pressable
                    key={b.label}
                    onPress={b.onPress}
                    disabled={st === 'busy'}
                    accessibilityRole="button"
                    style={({ pressed }) => ({
                      flex: 1,
                      minHeight: sizes.touch,
                      borderRadius: radius.pill,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: b.primary ? colors.primary : colors.surface,
                      borderWidth: 1,
                      borderColor: b.primary ? colors.primary : colors.border,
                      opacity: pressed || st === 'busy' ? 0.7 : 1,
                    })}
                  >
                    <AppText variant="small" weight="extrabold" color={b.primary ? 'onDark' : 'text'}>
                      {b.label}
                    </AppText>
                  </Pressable>
                ))}
              </View>
            )}
            {st === 'failed' &&
              (leaves ? (
                <View style={{ borderRadius: radius.pill, backgroundColor: colors.redTint, paddingVertical: spacing.xs, alignItems: 'center' }}>
                  <AppText variant="small" weight="bold" color="red">
                    {t('failedRetry')}
                  </AppText>
                </View>
              ) : (
                <AppText variant="caption" color="red">
                  {t('failed')}
                </AppText>
              ))}
          </Card>
          </TourTarget>
        );
      })}
      {cancelFlow.ui}
    </View>
  );
}
