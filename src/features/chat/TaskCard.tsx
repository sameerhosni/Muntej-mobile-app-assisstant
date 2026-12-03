import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { ArrowLeft, ArrowRight, Ban, BellRing, Calendar, CircleAlert, CircleCheck, Crosshair, Hourglass, Plus, Trash2, TrendingUp, Users } from 'lucide-react-native';
import { AppText, Avatar } from '@/components/ui';
import { colors, radius, sizes, spacing, type ColorToken } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import type { Profile, TaskPriority } from '@/lib/api';
import { formatDue } from '@/features/capture/format';
import { personName } from '@/features/capture/TaskReview';
import type { CardTask, ChatAction, MissingItem, ProposedPatch, TaskSnapshot } from './api';
import { contentDirection } from './Bubbles';
import { NS } from './strings';

const priorityStyle: Record<TaskPriority, { bg: ColorToken; fg: ColorToken }> = {
  urgent: { bg: 'redTint', fg: 'red' },
  high: { bg: 'redTint', fg: 'red' },
  medium: { bg: 'amberTint', fg: 'amberText' },
  low: { bg: 'chip', fg: 'textMuted' },
};

export type CardState = 'active' | 'cancelled' | 'deleted';

type Props = {
  task: CardTask;
  action: ChatAction;
  team: Profile[];
  state: CardState;
  /** one option, Cancel (owner, 9 Nov): only whoever gave it, the owner's manager or an admin; the server checks too */
  canCancel: boolean;
  /** the user asked to cancel / delete it in the chat → open with the confirmation */
  askCancel?: boolean;
  onCancel: () => Promise<void>;
  /** N3: whoever gave it picks «أراجعها أنا» / «تنقفل لحالها»; absent = not theirs to pick */
  onCloseMode?: (closesItself: boolean) => Promise<void>;
  onMissing: (item: MissingItem) => void;
  /** one tap «عندي» / a name: who owns it (absent = not theirs to pick) */
  ownerOptions?: { id: string; name: string; self: boolean }[];
  onPickOwner?: (ownerId: string) => Promise<void>;
  /** lock the chat on this task */
  onTalkAbout?: () => void;
  /** hours of work, when known */
  estimateHours?: number | null;
  /** Muntej's predicted finish (owner's queue × past speed) */
  prediction?: { at: string; confidence: number; late_days: number } | null;
  /** the receipt: when Muntej checks in next */
  nextCheckAt?: string | null;
  /** a fresh task: Undo until this time (ms); the owner is told only after it */
  undoUntil?: number;
  onUndo?: () => Promise<void>;
};

/** The task Muntej just created/updated, under its chat message. */
export function TaskCard({
  task,
  action,
  team,
  state,
  canCancel,
  askCancel,
  onCancel,
  onCloseMode,
  onMissing,
  ownerOptions,
  onPickOwner,
  onTalkAbout,
  estimateHours,
  prediction,
  nextCheckAt,
  undoUntil,
  onUndo,
}: Props) {
  const left = useSecondsLeft(undoUntil);
  const [undoing, setUndoing] = useState(false);
  const { t } = useScreenT(NS);
  const { lang } = useDirection();
  const [confirm, setConfirm] = useState(!!askCancel && canCancel);
  const [working, setWorking] = useState(false);
  const undone = state !== 'active';
  // N3: shown at once, saved behind it; back if the save fails
  const [selfClose, setSelfClose] = useState<boolean | null>(null);
  const closesItself = selfClose ?? !!task.closes_itself;
  const pickClose = (v: boolean) => {
    if (!onCloseMode || v === closesItself) return;
    setSelfClose(v);
    onCloseMode(v).catch(() => setSelfClose(null));
  };

  const owner = team.find((p) => p.id === task.owner_id);
  const helper = team.find((p) => p.id === task.helper_id);
  const ownerName = owner ? personName(owner, lang) : task.owner_name;
  const helperName = helper ? personName(helper, lang).split(' ')[0] : task.helper_name;
  const pr = priorityStyle[task.priority];
  // budget is optional (owner, 8 Nov): older messages may still list it
  const pickable = !undone && !task.owner_id && !!onPickOwner && !!ownerOptions?.length;
  // with the choices shown, «المسؤول» is not listed again under «ناقص»
  const missingNow = task.missing.filter((m) => m !== 'budget' && !(pickable && m === 'owner'));
  const [picking, setPicking] = useState<string | null>(null);
  const [pickError, setPickError] = useState(false);
  const pickOwner = async (id: string) => {
    if (!onPickOwner || picking) return;
    setPicking(id);
    setPickError(false);
    try {
      await onPickOwner(id);
    } catch {
      setPickError(true);
    } finally {
      setPicking(null);
    }
  };

  const run = async () => {
    setWorking(true);
    try {
      await onCancel();
      setConfirm(false);
    } finally {
      setWorking(false);
    }
  };

  return (
    <View
      style={{
        maxWidth: '94%',
        alignSelf: 'stretch',
        backgroundColor: undone ? colors.surfaceMuted : colors.surface,
        borderRadius: radius.tile,
        borderWidth: 1,
        borderColor: undone ? colors.border : colors.borderBlue,
        borderStartWidth: 4,
        borderStartColor: undone ? colors.textFaint : colors.primary,
        padding: spacing.lg,
        gap: spacing.md,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {undone ? (
          state === 'deleted' ? <Trash2 color={colors.textMuted} size={13} strokeWidth={2.4} /> : <Ban color={colors.textMuted} size={13} strokeWidth={2.4} />
        ) : (
          <CircleCheck color={colors.greenText} size={13} strokeWidth={2.4} />
        )}
        <AppText variant="micro" weight="bold" color={undone ? 'textMuted' : 'greenText'}>
          {undone ? t(state) : action === 'updated' ? t('updated') : action === 'none' ? t('taskLabel') : t('created')}
        </AppText>
      </View>

      <AppText
        variant="cardTitle"
        weight="bold"
        color={undone ? 'textMuted' : 'text'}
        style={{ writingDirection: contentDirection(task.title), textDecorationLine: undone ? 'line-through' : 'none' }}
      >
        {task.title}
      </AppText>

      {!undone && (
        <>
          {/* owner + why */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            {ownerName ? (
              <Avatar name={ownerName} size={28} />
            ) : (
              <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: colors.amberTint, alignItems: 'center', justifyContent: 'center' }}>
                <Users color={colors.amberText} size={14} strokeWidth={2} />
              </View>
            )}
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="small" weight="bold" color={ownerName ? 'text' : 'amberText'} numberOfLines={1}>
                {ownerName ?? t('noOwner')}
              </AppText>
              {!!task.owner_reason && (
                <AppText variant="caption" color="textMuted" numberOfLines={2} style={{ writingDirection: contentDirection(task.owner_reason) }}>
                  {task.owner_reason}
                </AppText>
              )}
            </View>
          </View>

          {/* due + priority + helper */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Pill bg="primaryTint">
              <Calendar color={colors.primary} size={12} strokeWidth={2.2} />
              <AppText variant="caption" weight="semibold" color={task.due_at ? 'textSoft' : 'textMuted'}>
                {task.due_at ? formatDue(task.due_at, lang) : t('noDue')}
              </AppText>
            </Pill>
            <Pill bg={pr.bg}>
              <CircleAlert color={colors[pr.fg]} size={12} strokeWidth={2.4} />
              <AppText variant="caption" weight="bold" color={pr.fg}>
                {t(`p_${task.priority}`)}
              </AppText>
            </Pill>
            {!!helperName && (
              <Pill bg="purpleTint">
                <Avatar name={helperName} size={16} gradient="avatarPurple" />
                <AppText variant="caption" weight="semibold" color="purpleText">
                  {t('withHelper', { name: helperName })}
                </AppText>
              </Pill>
            )}
            {!!estimateHours && (
              <Pill bg="chip">
                <Hourglass color={colors.textSoft} size={12} strokeWidth={2.2} />
                <AppText variant="caption" weight="semibold" color="textSoft">
                  {t('estimate', { n: estimateHours })}
                </AppText>
              </Pill>
            )}
          </View>

          {/* Muntej's predicted finish (not for done / in-review tasks) */}
          {!!prediction && task.status !== 'done' && task.status !== 'submitted' && (
            <View
              accessible
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                alignSelf: 'flex-start',
                maxWidth: '100%',
                paddingVertical: 4,
                paddingHorizontal: spacing.sm,
                borderRadius: radius.pill,
                backgroundColor: prediction.late_days > 0 ? colors.redTint : colors.greenTint,
              }}
            >
              <TrendingUp color={prediction.late_days > 0 ? colors.red : colors.greenText} size={12} strokeWidth={2.2} />
              <AppText variant="caption" weight="semibold" color={prediction.late_days > 0 ? 'red' : 'greenText'} style={{ flexShrink: 1 }}>
                {t('likely', { date: formatDue(prediction.at, lang), pct: prediction.confidence })}
                {prediction.late_days > 0 ? ` · ${t('likelyLate', { count: prediction.late_days })}` : ''}
              </AppText>
            </View>
          )}

          {/* the receipt: Muntej's next check-in, so you can stop thinking about it */}
          {!!nextCheckAt && task.status !== 'done' && (
            <Pill bg="primaryTint">
              <BellRing color={colors.primary} size={12} strokeWidth={2.2} />
              <AppText variant="caption" weight="semibold" color="primary" style={{ flexShrink: 1 }}>
                {t('nextCheck', { when: formatDue(nextCheckAt, lang) })}
              </AppText>
            </Pill>
          )}

          {/* «مين المسؤول؟»: one tap (owner, 3 Dec 2026, option A) */}
          {pickable && (
            <View style={{ gap: 6 }}>
              <AppText variant="caption" weight="bold" color="textSoft">
                {t('whoOwns')}
              </AppText>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {ownerOptions!.map((o) => (
                  <Pressable
                    key={o.id}
                    onPress={() => void pickOwner(o.id)}
                    disabled={!!picking}
                    accessibilityRole="button"
                    accessibilityLabel={o.name}
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      minHeight: sizes.touch,
                      paddingHorizontal: spacing.lg,
                      borderRadius: radius.pill,
                      borderWidth: 1.5,
                      borderColor: colors.primary,
                      backgroundColor: o.self ? colors.primary : colors.primaryTint,
                      opacity: pressed || (picking && picking !== o.id) ? 0.7 : 1,
                    })}
                  >
                    {picking === o.id ? <ActivityIndicator size="small" color={o.self ? colors.onDark : colors.primary} /> : null}
                    <AppText variant="small" weight="bold" color={o.self ? 'onDark' : 'primary'}>
                      {o.name}
                    </AppText>
                  </Pressable>
                ))}
                <Pressable
                  onPress={() => onMissing('owner')}
                  disabled={!!picking}
                  accessibilityRole="button"
                  accessibilityLabel={t('someoneElse')}
                  style={({ pressed }) => ({
                    justifyContent: 'center',
                    minHeight: sizes.touch,
                    paddingHorizontal: spacing.lg,
                    borderRadius: radius.pill,
                    borderWidth: 1.5,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <AppText variant="small" weight="semibold" color="textSoft">
                    {t('someoneElse')}
                  </AppText>
                </Pressable>
              </View>
              {pickError && (
                <AppText variant="caption" color="red">
                  {t('ownerFailed')}
                </AppText>
              )}
            </View>
          )}

          {missingNow.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              <AppText variant="caption" weight="bold" color="amberStrong">
                {t('missing')}
              </AppText>
              {missingNow.map((m) => (
                <Pressable
                  key={m}
                  onPress={() => onMissing(m)}
                  accessibilityRole="button"
                  accessibilityLabel={t('addMissing', { item: t(`m_${m}`) })}
                  hitSlop={{ top: 8, bottom: 8 }}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    minHeight: 30,
                    paddingHorizontal: spacing.md,
                    borderRadius: radius.pill,
                    borderWidth: 1,
                    borderStyle: 'dashed',
                    borderColor: colors.amber,
                    backgroundColor: colors.amberTint,
                    opacity: pressed ? 0.8 : 1,
                  })}
                >
                  <Plus color={colors.amberStrong} size={12} strokeWidth={2.6} />
                  <AppText variant="caption" weight="bold" color="amberStrong">
                    {t(`m_${m}`)}
                  </AppText>
                </Pressable>
              ))}
            </View>
          )}

          {/* N3 (owner, 9 Nov): what happens when it's finished, the giver's choice */}
          {!!onCloseMode && task.status !== 'done' && task.status !== 'submitted' && (
            <View style={{ gap: 6 }}>
              <AppText variant="small" weight="bold">
                {t('whenDone')}
              </AppText>
              <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', backgroundColor: colors.chip, borderRadius: radius.pill, padding: 3, gap: 3 }}>
                {[false, true].map((v) => {
                  const on = closesItself === v;
                  return (
                    <Pressable
                      key={String(v)}
                      onPress={() => pickClose(v)}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: on }}
                      style={{
                        flex: 1,
                        minHeight: 40,
                        borderRadius: radius.pill,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: on ? colors.surface : colors.transparent,
                      }}
                    >
                      <AppText variant="small" weight="extrabold" color={on ? 'primary' : 'textMuted'}>
                        {v ? t('closesItself') : t('iReview')}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
              <AppText variant="caption" color="textMuted">
                {closesItself ? t('closesItselfNote') : t('iReviewNote')}
              </AppText>
            </View>
          )}

          {/* 10 seconds to take it back before the owner hears anything */}
          {left > 0 && !!onUndo && (
            <View style={{ gap: 4 }}>
              <CardButton
                stacked
                label={t('undoNow', { s: left })}
                busy={undoing}
                onPress={async () => {
                  setUndoing(true);
                  try {
                    await onUndo();
                  } finally {
                    setUndoing(false);
                  }
                }}
              />
              {!!ownerName && task.owner_id !== task.assigner_id && (
                <AppText variant="caption" color="textMuted" align="center">
                  {t('ownerHearsIn', { name: ownerName.split(' ')[0], s: left })}
                </AppText>
              )}
            </View>
          )}

          {confirm ? (
            <View style={{ gap: spacing.sm, backgroundColor: colors.redTint, borderRadius: radius.md, padding: spacing.md }}>
              <AppText variant="small" weight="bold" color="red">
                {t('confirmCancel')}
              </AppText>
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <CardButton label={t('keep')} onPress={() => setConfirm(false)} />
                <CardButton label={t('yesCancel')} onPress={run} busy={working} danger />
              </View>
            </View>
          ) : (
            canCancel && (
              <View style={{ gap: 4 }}>
                <CardButton stacked label={t('cancelTask')} onPress={() => setConfirm(true)}>
                  <Ban color={colors.textSoft} size={15} strokeWidth={2.1} />
                </CardButton>
                <AppText variant="caption" color="textMuted">
                  {t('cancelNote')}
                </AppText>
              </View>
            )
          )}

          {!!onTalkAbout && (
            <Pressable
              onPress={onTalkAbout}
              accessibilityRole="button"
              accessibilityLabel={t('talkAbout')}
              style={({ pressed }) => ({
                alignSelf: 'flex-start',
                minHeight: sizes.touch,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingEnd: spacing.sm,
                marginVertical: -spacing.sm,
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Crosshair color={colors.primary} size={14} strokeWidth={2.2} />
              <AppText variant="small" weight="bold" color="primary">
                {t('talkAbout')}
              </AppText>
            </Pressable>
          )}
        </>
      )}
    </View>
  );
}

/** open = can be confirmed now; rejected = "Not this one"; confirmed = a later message updated the task; stale = never confirmed */
export type ProposalState = 'open' | 'rejected' | 'confirmed' | 'stale';

const PATCH_FIELDS = ['title', 'owner_id', 'helper_id', 'due_at', 'priority', 'definition_of_done', 'budget', 'goal'] as const;
type PatchField = (typeof PATCH_FIELDS)[number];
const fieldLabel: Record<PatchField, string> = {
  title: 'f_title',
  owner_id: 'f_owner',
  helper_id: 'f_helper',
  due_at: 'f_due',
  priority: 'f_priority',
  definition_of_done: 'f_definition_of_done',
  budget: 'f_budget',
  goal: 'f_goal',
};

/** A change Muntej proposes for a task the user described: nothing changes until Confirm. */
export function ProposalCard({
  snap,
  team,
  state,
  onConfirm,
  onReject,
}: {
  /** the task as it was when proposed (old values) + proposed_patch */
  snap: TaskSnapshot;
  team: Profile[];
  state: ProposalState;
  onConfirm: () => Promise<void>;
  onReject: () => void;
}) {
  const { t } = useScreenT(NS);
  const { lang, isRTL } = useDirection();
  const [working, setWorking] = useState(false);
  const patch: ProposedPatch = snap.proposed_patch ?? {};
  const open = state === 'open';
  const Arrow = isRTL ? ArrowLeft : ArrowRight;

  const person = (id: string | null | undefined, fallback?: string | null) => {
    const p = id ? team.find((x) => x.id === id) : undefined;
    return p ? personName(p, lang).split(' ')[0] : fallback ? fallback.split(' ')[0] : t('none');
  };
  const due = (iso: string | null | undefined) => (iso ? formatDue(iso, lang) : t('noDue'));

  const fieldRows = PATCH_FIELDS.filter((f) => f in patch).map((f) => {
    switch (f) {
      case 'owner_id':
        return { f, from: person(snap.owner_id, snap.owner_name), to: person(patch.owner_id, snap.proposed_owner_name) };
      case 'helper_id':
        return { f, from: snap.helper_name ? snap.helper_name.split(' ')[0] : t('none'), to: person(patch.helper_id) };
      case 'due_at':
        return { f, from: due(snap.due_at), to: due(patch.due_at) };
      case 'priority':
        return { f, from: t(`p_${snap.priority}`), to: patch.priority ? t(`p_${patch.priority}`) : t('none') };
      default:
        return { f, from: null, to: (patch[f] as string | null | undefined) || t('none') };
    }
  });
  const rows: { key: string; label: string; from: string | null; to: string }[] = fieldRows.map((r) => ({
    key: r.f,
    label: t(fieldLabel[r.f]),
    from: r.from,
    to: r.to,
  }));
  // linking / unlinking the task to an objective
  if (patch.objective_id || patch.unlink_objective) {
    rows.push({
      key: 'objective',
      label: t('f_objective'),
      from: snap.objective_title ?? t('none'),
      to: patch.unlink_objective ? t('outOfObjective') : snap.proposed_objective_title ?? t('none'),
    });
  }

  const confirm = async () => {
    setWorking(true);
    try {
      await onConfirm();
    } finally {
      setWorking(false);
    }
  };

  const label = state === 'rejected' ? t('notChanged') : state === 'confirmed' ? t('updated') : state === 'stale' ? t('notConfirmed') : t('proposed');
  const labelColor: ColorToken = open ? 'amberStrong' : state === 'confirmed' ? 'greenText' : 'textMuted';

  return (
    <View
      style={{
        maxWidth: '94%',
        alignSelf: 'stretch',
        backgroundColor: open ? colors.surface : colors.surfaceMuted,
        borderRadius: radius.tile,
        borderWidth: 1,
        borderColor: open ? colors.amber : colors.border,
        borderStartWidth: 4,
        borderStartColor: open ? colors.amber : colors.textFaint,
        padding: spacing.lg,
        gap: spacing.md,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {state === 'confirmed' ? (
          <CircleCheck color={colors.greenText} size={13} strokeWidth={2.4} />
        ) : (
          <CircleAlert color={open ? colors.amberStrong : colors.textMuted} size={13} strokeWidth={2.4} />
        )}
        <AppText variant="micro" weight="bold" color={labelColor}>
          {label}
        </AppText>
      </View>

      <AppText
        variant="cardTitle"
        weight="bold"
        color={open ? 'text' : 'textMuted'}
        style={{ writingDirection: contentDirection(snap.title) }}
      >
        {snap.title}
      </AppText>

      {state !== 'rejected' && rows.length > 0 && (
        <View style={{ gap: 6 }}>
          {rows.map((r) => (
            <View key={r.key} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <AppText variant="small" weight="bold" color="textMuted">
                {r.label}:
              </AppText>
              {r.from !== null && (
                <>
                  <AppText
                    variant="small"
                    color="textMuted"
                    style={{ textDecorationLine: 'line-through', writingDirection: contentDirection(r.from) }}
                  >
                    {r.from}
                  </AppText>
                  <Arrow color={colors.textMuted} size={13} strokeWidth={2.2} />
                </>
              )}
              <AppText
                variant="small"
                weight="bold"
                color={open ? 'text' : 'textMuted'}
                style={{ flexShrink: 1, writingDirection: contentDirection(r.to) }}
              >
                {r.to}
              </AppText>
            </View>
          ))}
        </View>
      )}

      {open && (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <CardButton label={t('notThis')} onPress={onReject} />
          <CardButton label={t('confirm')} onPress={confirm} busy={working} tone="green" />
        </View>
      )}
    </View>
  );
}

function Pill({ bg, children }: { bg: ColorToken; children: React.ReactNode }) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: colors[bg],
        borderRadius: radius.pill,
        maxWidth: '100%',
        paddingHorizontal: spacing.sm,
        paddingVertical: 3,
      }}
    >
      {children}
    </View>
  );
}

export function CardButton({
  label,
  onPress,
  danger,
  tone,
  busy,
  stacked,
  children,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
  /** filled green (Confirm) */
  tone?: 'green';
  busy?: boolean;
  /** one under another (a column), not side by side. flex: 1 there grows the button DOWN: on Android the Undo button
   *  became a screen-tall empty pill and the cards around it drew over other messages (owner's screenshots, 8 Nov). */
  stacked?: boolean;
  children?: React.ReactNode;
}) {
  const fill = danger ? colors.red : tone === 'green' ? colors.green : null;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: !!busy }}
      style={({ pressed }) => ({
        ...(stacked ? { alignSelf: 'stretch' as const } : { flex: 1 }),
        minHeight: sizes.touch,
        borderRadius: radius.pill,
        borderWidth: 1,
        borderColor: fill ?? colors.border,
        backgroundColor: fill ?? colors.surface,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator size="small" color={fill ? colors.onDark : colors.textSoft} />
      ) : (
        <>
          {children}
          <AppText variant="small" weight="bold" color={fill ? 'onDark' : 'textSoft'}>
            {label}
          </AppText>
        </>
      )}
    </Pressable>
  );
}

/** whole seconds left until `until` (ms), ticking every second; 0 when passed or not set */
function useSecondsLeft(until?: number) {
  const calc = () => (until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0);
  const [left, setLeft] = useState(calc);
  useEffect(() => {
    setLeft(calc());
    if (!until || until <= Date.now()) return;
    const id = setInterval(() => {
      const s = calc();
      setLeft(s);
      if (s <= 0) clearInterval(id);
    }, 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until]);
  return left;
}
