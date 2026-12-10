// A late-task card (escalation matrix, backlog 3.00b; pictures docs/late-journey-2.png): on «يحتاجك», the Decisions tab
// and the task page. Level 1 (whoever gave it): ⏳ give 2 days · 🔁 move to the teammate with the most free time ·
// ⬆️ escalate now. Level 2 / 3 (the doer's manager and above): ✋ I'll follow up · 💬 ask for me · 🔁 move. The server
// decides and says what it did (answer_escalation, R133); the card shows that line, never a guess (R1).
// Owner, 10 Dec 2026 (option A): when Muntej found the task looks done, the card says so with the exact words, who,
// where and when, and «✓ خلصت، قفّلها» is its main button; «✕ ألغ المهمة» (Level 1) is a quiet link under the buttons.
// Without proof, «✓ خلصت» and «✕ ألغها» sit as two quiet links under today's buttons. A close offers «تراجع», a cancel
// «رجّعها»; either brings the card back.
import { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, View } from 'react-native';
import { AppText, Card } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { formatDue } from '@/features/capture/format';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { NS } from './strings';
import { escalationOf, evidenceOf, useEscalationActions, useLateCardCloseOn, type EscalationCardRow, type EscalationChoice, type EscalationResult } from './api';

type Person = { id: string; full_name: string; full_name_ar: string | null };

/** one answer button, 48 px high (R67), its label on up to two lines (R59, R66). `tone`: the main action (blue), a
 *  done action (green), or a plain outline one */
export function Btn({
  label,
  onPress,
  primary,
  tone,
  busy,
  disabled,
  grow,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  tone?: 'primary' | 'done' | 'plain';
  busy?: boolean;
  disabled?: boolean;
  grow?: boolean;
}) {
  const kind = tone ?? (primary ? 'primary' : 'plain');
  const fill = kind === 'primary' ? colors.primary : kind === 'done' ? colors.green : colors.surface;
  const solid = kind !== 'plain';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        minHeight: sizes.touch + 4,
        flexGrow: grow ? 1 : 0,
        flexBasis: grow ? '45%' : 'auto',
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.xs,
        borderRadius: radius.pill,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: solid ? fill : colors.border,
        backgroundColor: fill,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator color={solid ? colors.onDark : colors.primary} />
      ) : (
        <AppText variant="small" weight="extrabold" color={solid ? 'onDark' : 'text'} numberOfLines={2} style={{ textAlign: 'center' }}>
          {label}
        </AppText>
      )}
    </Pressable>
  );
}

/** a quiet text action under the buttons (44 px tall, R67) */
function Quiet({ label, onPress, danger, disabled }: { label: string; onPress: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" hitSlop={6} style={({ pressed }) => ({ minHeight: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.xs, opacity: disabled ? 0.5 : pressed ? 0.6 : 1 })}>
      <AppText variant="small" weight="bold" color={danger ? 'red' : 'greenText'}>
        {label}
      </AppText>
    </Pressable>
  );
}

export function EscalationCard({ card, team, bare = false }: { card: EscalationCardRow; team: Person[]; bare?: boolean }) {
  const { t } = useScreenT(NS);
  const { lang } = useDirection();
  const ar = lang === 'ar';
  const actions = useEscalationActions();
  const [busy, setBusy] = useState<EscalationChoice | 'undo' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  // what «تراجع» / «رجّعها» brings back
  const [undoable, setUndoable] = useState<{ log?: string | null; cancelledTask?: string | null } | null>(null);
  const lateOn = useLateCardCloseOn();
  const esc = escalationOf(card);
  if (!esc) return null;
  // (off: the card as before — no proof, no close, no cancel)
  const ev = lateOn ? evidenceOf(card) : null;
  const det = (card.details ?? {}) as Record<string, unknown>;
  const name = (p: Person | undefined) => (p ? ((ar && p.full_name_ar) || p.full_name).split(' ')[0] : '');
  const sug = typeof det.suggested_owner_id === 'string' ? team.find((p) => p.id === det.suggested_owner_id) : undefined;
  const next = ar ? esc.next_ar : esc.next_en;
  const doerName = name(team.find((p) => p.id === esc.owner_id));
  const line = ar ? (typeof det.reason_ar === 'string' ? det.reason_ar : '') : card.recommendation_reason ?? '';
  const rec = (ar && card.recommendation_ar) || card.recommendation;

  const resultLine = (r: EscalationResult) => {
    const when = r.due_at ? formatDue(r.due_at, lang) : '';
    switch (r.result) {
      case 'more_time':
        return t('r_more_time', { when });
      case 'moved':
        return t('r_moved', { name: name(team.find((p) => p.id === r.to)) || name(sug), when });
      case 'escalate':
        return r.to ? t('r_escalate', { name: r.to }) : t('r_escalate_none');
      case 'already_up':
        return t('r_already_up', { name: r.to ?? '', when: r.at ? formatDue(r.at, lang) : '' });
      case 'mine':
        return t('r_mine');
      case 'asked':
        // the question is in their alerts (sent by the minute job, R1: never «وصله» before it did)
        return t('r_asked', { name: r.to ?? '' });
      case 'nobody_above':
        return t('r_escalate_none');
      // «بلّغت محمد» only when the server really told someone (R1)
      case 'closed_now':
        return r.told && doerName ? t('r_closed_now', { name: doerName }) : t('r_closed_quiet');
      case 'review':
        return t('r_review');
      case 'cancelled':
        return doerName ? t('r_cancelled', { name: doerName }) : t('r_cancelled_quiet');
      case 'closed':
      case 'stale':
      case 'already':
      case 'same':
      case 'not_allowed':
        return t(`r_${r.result}`);
      default:
        return t('failed');
    }
  };
  const tap = async (choice: EscalationChoice) => {
    setBusy(choice);
    setFailed(false);
    setAsking(false);
    try {
      const r = await actions.answer(card.id, choice, choice === 'move' ? sug?.id ?? null : null);
      // nothing changed (nobody above, not allowed, already theirs): the line, and the card keeps its buttons
      if (['nobody_above', 'not_allowed', 'same'].includes(r.result)) setNote(resultLine(r));
      else {
        setSaid(resultLine(r));
        if (r.result === 'closed_now' || r.result === 'review') setUndoable(r.log_id ? { log: r.log_id } : null);
        if (r.result === 'cancelled') setUndoable({ cancelledTask: card.task_id });
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };
  const undo = async () => {
    if (!undoable) return;
    setBusy('undo');
    try {
      // «رجّعها» says what the server really did: a task finished meanwhile stays finished (R133)
      const back = await actions.undo(undoable);
      setSaid(null);
      setNote(back === 'done' ? t('r_closed') : t('r_back'));
    } catch (e) {
      console.error('late card undo failed:', e instanceof Error ? e.message : String(e));
      setNote(t('undoFailed'));
      setSaid(null);
    } finally {
      setUndoable(null);
      setBusy(null);
    }
  };

  // the card's own buttons; with proof, the close leads (green, full width) and the rest follow as outline buttons
  const rest: { key: EscalationChoice; label: string }[] =
    esc.level === 1
      ? [
          { key: 'more_time', label: t('giveTime') },
          ...(sug ? [{ key: 'move' as const, label: t('moveTo', { name: name(sug) }) }] : []),
          { key: 'escalate', label: next ? t(esc.next_role === 'manager' ? 'tellNextManager' : 'tellNext', { name: next }) : t('escalateNow') },
        ]
      : [{ key: 'mine', label: t('mine') }, { key: 'ask', label: doerName ? t('askName', { name: doerName }) : t('ask') }, ...(sug ? [{ key: 'move' as const, label: t('moveTo', { name: name(sug) }) }] : [])];
  const canCancel = lateOn && esc.level === 1 && !!card.task_id;
  const who = ev?.said_by?.trim();
  const where = ev ? (ar ? ev.where_ar : ev.where_en) : '';
  const day = ev ? (ar ? ev.day_ar : ev.day_en) : '';

  const body = (
    <View style={{ gap: spacing.sm }}>
      <View style={{ alignSelf: 'flex-start', backgroundColor: esc.level === 1 ? colors.amberTint : colors.redTint, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 }}>
        <AppText variant="caption" weight="extrabold" color={esc.level === 1 ? 'amberStrong' : 'red'}>
          {t(`level_${esc.level}`)}
        </AppText>
      </View>
      <AppText weight="bold">{(ar && card.title_ar) || card.title}</AppText>
      {!!line && (
        <AppText variant="small" color="textSoft">
          {line}
        </AppText>
      )}
      {!!ev && !said && (
        <View style={{ backgroundColor: colors.greenTint, borderRadius: radius.md, padding: spacing.md, gap: 4 }}>
          <AppText variant="small" weight="extrabold" color="greenText">
            {t('looksDone')}
          </AppText>
          <AppText variant="small" color="greenText">
            {(who ? t('saidBy', { name: who, where, quote: ev.quote }) : t('saidNoName', { where, quote: ev.quote })) + (day ? ` (${day})` : '')}
          </AppText>
          {!!ev.link && (
            <Pressable onPress={() => void Linking.openURL(ev.link as string)} accessibilityRole="link" hitSlop={6} style={{ minHeight: sizes.touch, justifyContent: 'center', alignSelf: 'flex-start' }}>
              <AppText variant="small" weight="bold" color="greenText" style={{ textDecorationLine: 'underline' }}>
                {t('openMessage')}
              </AppText>
            </Pressable>
          )}
        </View>
      )}
      {!!rec && !said && !ev && (
        <AppText variant="caption" color="textMuted">
          {`💡 ${rec}`}
        </AppText>
      )}
      {said ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm }}>
          <AppText variant="small" weight="bold" color="greenText" style={{ flexShrink: 1 }}>
            {said}
          </AppText>
          {!!undoable && <Quiet label={busy === 'undo' ? '…' : t(undoable.log ? 'undo' : 'bringBack')} onPress={() => void undo()} disabled={busy === 'undo'} />}
        </View>
      ) : asking ? (
        <View style={{ backgroundColor: colors.redTint, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm }}>
          <AppText variant="small" weight="bold" color="red">
            {t('cancelAsk')}
          </AppText>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Btn label={t('cancelYes')} primary busy={busy === 'cancel'} onPress={() => void tap('cancel')} grow />
            <Btn label={t('cancelNo')} onPress={() => setAsking(false)} disabled={!!busy} grow />
          </View>
        </View>
      ) : (
        <TourTarget id="late.close" style={{ gap: spacing.sm }}>
          {!!ev && <Btn label={t('closeIt')} tone="done" busy={busy === 'close'} disabled={!!busy && busy !== 'close'} onPress={() => void tap('close')} />}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {rest.map((b, i) => (
              <Btn key={b.key} label={b.label} primary={!ev && i === 0} grow busy={busy === b.key} disabled={!!busy && busy !== b.key} onPress={() => void tap(b.key)} />
            ))}
          </View>
          {lateOn && (!ev || canCancel) && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.lg }}>
              {!ev && <Quiet label={t('doneShort')} disabled={!!busy} onPress={() => void tap('close')} />}
              {canCancel && <Quiet label={t('cancelIt')} danger disabled={!!busy} onPress={() => setAsking(true)} />}
            </View>
          )}
        </TourTarget>
      )}
      {!!note && !said && (
        <AppText variant="small" weight="bold" color="amberStrong">
          {note}
        </AppText>
      )}
      {failed && (
        <AppText variant="caption" color="red">
          {t('failed')}
        </AppText>
      )}
    </View>
  );
  return bare ? body : <Card padding={spacing.md}>{body}</Card>;
}
