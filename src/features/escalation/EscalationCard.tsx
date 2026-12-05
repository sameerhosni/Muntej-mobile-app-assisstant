// A late-task card (escalation matrix, backlog 3.00b; pictures docs/late-journey-2.png): on «يحتاجك», the Decisions tab
// and the task page. Level 1 (whoever gave it): ⏳ give 2 days · 🔁 move to the teammate with the most free time ·
// ⬆️ escalate now. Level 2 / 3 (the doer's manager and above): ✋ I'll follow up · 💬 ask for me · 🔁 move. The server
// decides and says what it did (answer_escalation, R133); the card shows that line, never a guess (R1).
import { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { AppText, Card } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { formatDue } from '@/features/capture/format';
import { NS } from './strings';
import { escalationOf, useEscalationActions, type EscalationCardRow, type EscalationChoice, type EscalationResult } from './api';

type Person = { id: string; full_name: string; full_name_ar: string | null };

/** one answer button, 44 px high (R67), wrapping when the row is narrow (R59, R66) */
export function Btn({ label, onPress, primary, busy, disabled }: { label: string; onPress: () => void; primary?: boolean; busy?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      style={({ pressed }) => ({
        minHeight: sizes.touch,
        paddingHorizontal: spacing.lg,
        borderRadius: radius.pill,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: primary ? colors.primary : colors.border,
        backgroundColor: primary ? colors.primary : colors.surface,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator color={primary ? colors.onDark : colors.primary} />
      ) : (
        <AppText variant="small" weight="extrabold" color={primary ? 'onDark' : 'text'}>
          {label}
        </AppText>
      )}
    </Pressable>
  );
}

export function EscalationCard({ card, team, bare = false }: { card: EscalationCardRow; team: Person[]; bare?: boolean }) {
  const { t } = useScreenT(NS);
  const { lang } = useDirection();
  const ar = lang === 'ar';
  const actions = useEscalationActions();
  const [busy, setBusy] = useState<EscalationChoice | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const esc = escalationOf(card);
  if (!esc) return null;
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
    try {
      const r = await actions.answer(card.id, choice, choice === 'move' ? sug?.id ?? null : null);
      // nothing changed (nobody above, not allowed, already theirs): the line, and the card keeps its buttons
      if (['nobody_above', 'not_allowed', 'same'].includes(r.result)) setNote(resultLine(r));
      else setSaid(resultLine(r));
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  const buttons: { key: EscalationChoice; label: string }[] =
    esc.level === 1
      ? [
          { key: 'more_time', label: t('giveTime') },
          ...(sug ? [{ key: 'move' as const, label: t('moveTo', { name: name(sug) }) }] : []),
          { key: 'escalate', label: next ? t(esc.next_role === 'manager' ? 'tellNextManager' : 'tellNext', { name: next }) : t('escalateNow') },
        ]
      : [{ key: 'mine', label: t('mine') }, { key: 'ask', label: doerName ? t('askName', { name: doerName }) : t('ask') }, ...(sug ? [{ key: 'move' as const, label: t('moveTo', { name: name(sug) }) }] : [])];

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
      {!!rec && !said && (
        <AppText variant="caption" color="textMuted">
          {`💡 ${rec}`}
        </AppText>
      )}
      {said ? (
        <AppText variant="small" weight="bold" color="greenText">
          {said}
        </AppText>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {buttons.map((b, i) => (
            <Btn key={b.key} label={b.label} primary={i === 0} busy={busy === b.key} disabled={!!busy && busy !== b.key} onPress={() => void tap(b.key)} />
          ))}
        </View>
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
