// One task in a list (Tasks page, objective page): tick + title + one line. Simplified for pilot users —
// priority, status, objective and missing fields live on the task screen (14), which a tap on the row opens.
//   one line: "Faisal · Thu 22 Oct"  |  red "Late · was due Mon 19 Oct"  |  green "Done ✓ · Ahmed will take a look"
//   a small red dot before the title = urgent / high priority
import { ActivityIndicator, Pressable, View } from 'react-native';
import { FromTag } from './FromTag';
import { FROM_TO_NS, fromToLine } from './FromTo';
import { router } from 'expo-router';
import { Check, ChevronRight, X } from 'lucide-react-native';
import { canCancel, OPEN_STATUSES } from './canCancel';
import { AppText, Card } from '@/components/ui';
import { colors, radius, sizes, spacing, type ColorToken } from '@/theme/tokens';
import { TOOL_LABEL, useTaskTools } from './toolTags';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { useMyProfile, useTeam, type TaskWithPeople } from '@/lib/api';
import { formatDue } from '@/features/capture/format';
import { contentDirection } from '@/features/chat/Bubbles';
import { finishedLate, isLate } from './model';
import { isFinished, useCompleteTask } from './useCompleteTask';
import { NS } from './strings';

/** `hideObjective` is kept for callers; objectives are no longer shown on the row. */
export function TaskRow({
  task,
  onCancel,
  cancelLabel,
  large,
}: {
  task: TaskWithPeople;
  hideObjective?: boolean;
  /** the list's quick ✕ (owner, 10 Nov): shown only where the server would let you cancel it (R15) */
  onCancel?: (task: TaskWithPeople) => void;
  cancelLabel?: string;
  /** bigger text, title on 2 lines (the objective page, owner 30 Nov 2026: "very small to be read easily") */
  large?: boolean;
}) {
  const { t } = useScreenT(NS);
  const { t: tf } = useScreenT(FROM_TO_NS);
  const { lang, isRTL } = useDirection();
  const { toggle, canTick, busyId } = useCompleteTask();
  const me = useMyProfile();
  const team = useTeam();
  const tool = useTaskTools().data?.get(task.id);

  const finished = isFinished(task.status);
  const cancelled = task.status === 'cancelled';
  const late = isLate(task);
  // finished, but after the due date: shown apart from late (still open) and on time (owner, 27 Oct)
  const lateFinish = finishedLate(task) ? ` · ${t(task.status === 'done' ? 'doneLate' : 'sentLate')}` : '';
  const ownerName = task.owner ? ((lang === 'ar' && task.owner.full_name_ar) || task.owner.full_name).split(' ')[0] : null;
  // your own finished task waiting for the manager: for you it's done — the review isn't your status
  const mineWaiting = task.status === 'submitted' && !!me.data && task.owner_id === me.data.id;
  const reviewerId = mineWaiting ? (task.assigner_id !== me.data?.id ? task.assigner_id : me.data?.manager_id) : null;
  const reviewer = reviewerId ? (team.data ?? []).find((x) => x.id === reviewerId) : undefined;
  const reviewerName = reviewer ? ((lang === 'ar' && reviewer.full_name_ar) || reviewer.full_name).split(' ')[0] : null;

  // who gave it: someone else → "From Sameer"; you gave it to someone → "From you"; your own note → nothing
  const assigner = (team.data ?? []).find((x) => x.id === task.assigner_id);
  const fromYou = !!me.data && task.assigner_id === me.data.id && task.owner_id !== me.data.id;
  const fromName: string | null | undefined =
    task.assigner_id && task.assigner_id !== task.owner_id
      ? fromYou
        ? null
        : assigner
          ? ((lang === 'ar' && assigner.full_name_ar) || assigner.full_name).split(' ')[0]
          : undefined
      : undefined;

  // who it's from → who it's for (owner, 8 Nov, option A); the status line below then doesn't repeat the owner
  const fromTo = fromToLine(tf, task, team.data ?? [], me.data?.id, lang);
  const ownerInLine = fromTo ? null : ownerName;

  // the one line under the title
  const due = task.due_at ? formatDue(task.due_at, lang) : null;
  let line: string;
  let lineColor: ColorToken = 'textMuted';
  if (cancelled) line = t('s_cancelled');
  else if (mineWaiting) {
    line = (reviewerName ? t('lookingMine', { name: reviewerName }) : t('lookingMineNoName')) + lateFinish;
    lineColor = lateFinish ? 'amberText' : 'greenText';
  } else if (task.status === 'submitted') {
    line = `${fromTo ? '' : `${ownerName ?? t('unassigned')} · `}${t('s_submitted')}${lateFinish}`;
    lineColor = lateFinish ? 'amberText' : 'purpleText';
  } else if (task.status === 'done') {
    line = `${ownerInLine ? `${ownerInLine} · ` : ''}${t('doneMine')}${lateFinish}`;
    lineColor = lateFinish ? 'amberText' : 'greenText';
  } else if (late) {
    line = `${ownerInLine ? `${ownerInLine} · ` : ''}${t('lateLine', { when: due })}`;
    lineColor = 'red';
  } else line = fromTo ? (due ?? t('noDue')) : `${ownerName ?? t('unassigned')} · ${due ?? t('noDue')}`;
  const hot = !finished && !cancelled && (task.priority === 'urgent' || task.priority === 'high');
  const flip = { transform: [{ scaleX: isRTL ? -1 : 1 }] };

  return (
    // tick and row are siblings: a pressable can't sit inside another (nested <button> on web)
    <Card padding={spacing.md} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingStart: spacing.xs }}>
      {canTick(task) ? (
        <Pressable
          onPress={() => toggle(task)}
          disabled={busyId === task.id}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: finished, busy: busyId === task.id }}
          accessibilityLabel={t(finished ? 'tickReopen' : 'tickDone', { title: task.title })}
          style={({ pressed }) => ({ width: sizes.touch, height: sizes.touch, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}
        >
          {busyId === task.id ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : finished ? (
            <View
              style={{
                width: 26,
                height: 26,
                borderRadius: 13,
                backgroundColor: task.status === 'done' || mineWaiting ? colors.green : colors.purple,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Check color={colors.onDark} size={15} strokeWidth={3} />
            </View>
          ) : (
            <View style={{ width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: late ? colors.red : colors.borderDashed }} />
          )}
        </Pressable>
      ) : (
        <View style={{ width: spacing.md }} />
      )}

      <Pressable
        onPress={() => router.push({ pathname: '/14-task-detail', params: { id: task.id } })}
        accessibilityRole="button"
        accessibilityLabel={`${task.title}. ${line}`}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          minHeight: sizes.touch,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          opacity: pressed ? 0.75 : 1,
        })}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {hot && <View accessibilityLabel={t(`p_${task.priority}`)} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.red }} />}
            <AppText
              variant={large ? 'lead' : undefined}
              weight="bold"
              numberOfLines={large ? 2 : 1}
              color={finished || cancelled ? 'textMuted' : 'text'}
              style={{ flexShrink: 1, textDecorationLine: cancelled || finished ? 'line-through' : 'none', writingDirection: contentDirection(task.title) }}
            >
              {task.title}
            </AppText>
            {tool && (
              // the tool this task lives in too (two-way sync)
              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.pill, backgroundColor: colors.primaryTint }}>
                <AppText variant="micro" weight="bold" color="primary" numberOfLines={1}>
                  {TOOL_LABEL[tool.provider] ?? tool.provider}
                </AppText>
              </View>
            )}
          </View>
          {fromTo ? (
            <AppText variant={large ? 'body' : 'caption'} weight="bold" color="purple" numberOfLines={1}>
              {fromTo}
            </AppText>
          ) : (
            fromName !== undefined && <FromTag name={fromName} you={fromYou} />
          )}
          <AppText variant={large ? 'body' : 'caption'} weight={late || mineWaiting ? 'semibold' : 'regular'} color={lineColor} numberOfLines={1}>
            {line}
          </AppText>
        </View>
        <ChevronRight color={colors.textFaint} size={16} strokeWidth={2.2} style={flip} />
      </Pressable>
      {!!onCancel && OPEN_STATUSES.includes(task.status) && canCancel(task, me.data, team.data ?? []) && (
        <Pressable
          onPress={() => onCancel(task)}
          accessibilityRole="button"
          accessibilityLabel={cancelLabel ?? task.title}
          style={({ pressed }) => ({
            width: sizes.touch,
            height: sizes.touch,
            borderRadius: radius.md,
            backgroundColor: colors.redTint,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <X color={colors.red} size={18} strokeWidth={2.6} />
        </Pressable>
      )}
    </Card>
  );
}
