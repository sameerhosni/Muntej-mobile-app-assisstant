// The late-work ladder on the task page (escalation matrix, backlog 3.00b):
//   the doer      «🔕 ذكّرني بعدين»: 2 hours or the next working morning 8:00 (from the 2nd reminder, 2 a day at most)
//   the giver …   which level it reached and who was told, «✋ X يتابعها», and every snooze (owner: "The giver sees it on
//                 the task page"); a card waiting on the reader is answered right here (R91)
// The first box is where Saree3's walkthrough points (TourTarget task.escalation, feature escalation).
import { useState } from 'react';
import { View } from 'react-native';
import { AppText, Card } from '@/components/ui';
import { colors, radius, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { formatDue } from '@/features/capture/format';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { NS } from './strings';
import { useEscalationActions, useEscalationOn, useTaskLadder } from './api';
import { Btn, EscalationCard } from './EscalationCard';

type Person = { id: string; full_name: string; full_name_ar: string | null };
const OPEN = ['assigned', 'in_progress', 'blocked', 'returned'];

export function TaskLadder({
  task,
  meId,
  team,
}: {
  task: { id: string; status: string; due_at: string | null; owner_id: string | null; assigner_id: string | null };
  meId: string | undefined;
  team: Person[];
}) {
  const { t } = useScreenT(NS);
  const { lang } = useDirection();
  const ar = lang === 'ar';
  const on = useEscalationOn();
  const late = !!task.due_at && Date.parse(task.due_at) < Date.now() && OPEN.includes(task.status);
  const q = useTaskLadder(on ? task.id : undefined, meId);
  const actions = useEscalationActions();
  const [busy, setBusy] = useState<'2h' | 'tomorrow' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (!on || !q.data) return null;
  const { steps, snoozes, state, cards } = q.data;
  const name = (id: string | null | undefined) => {
    const p = team.find((x) => x.id === id);
    return p ? ((ar && p.full_name_ar) || p.full_name).split(' ')[0] : '…';
  };
  const isDoer = task.owner_id === meId;
  // the steps of this ladder (this due date and this doer); older ones belong to an earlier date
  const mine = steps.filter((s) => s.owner_id === task.owner_id && !!task.due_at && Math.abs(Date.parse(s.due_at) - Date.parse(task.due_at)) < 1000);
  const snoozeCount = task.due_at ? snoozes.filter((s) => Date.parse(s.created_at) >= Date.parse(task.due_at!)).length : 0;
  const lastUntil = snoozes[0]?.until;

  const snooze = async (choice: '2h' | 'tomorrow') => {
    setBusy(choice);
    setFailed(false);
    try {
      const r = await actions.snooze(task.id, choice);
      setSaid(
        r.result === 'snoozed'
          ? `${t('snoozed', { when: formatDue(r.until!, lang) })} ${r.left ? t('snoozedLeft', { count: r.left }) : t('snoozedLast')}`
          : r.result === 'limit'
            ? t('snoozeLimit')
            : r.result === 'closed'
              ? t('r_closed')
              : t('snoozeNotYet'),
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };
  const morning = (iso: string) => {
    const d = new Date(iso);
    const tomorrow = new Date(Date.now() + 86_400_000);
    const same = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' }) === tomorrow.toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' });
    return t('snoozeMorning', { day: same ? t('tomorrow') : d.toLocaleDateString(ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { timeZone: 'Asia/Riyadh', weekday: 'long' }) });
  };

  const showSnooze = isDoer && late && !!state?.offered;
  const showLadder = !isDoer && (mine.length > 0 || snoozeCount > 0);
  if (!showSnooze && !showLadder && !cards.length) return null;

  return (
    <TourTarget id="task.escalation">
      <View style={{ gap: spacing.sm }}>
        {/* a card waiting on me about this task: answered here */}
        {cards.map((c) => (
          <EscalationCard key={c.id} card={c} team={team} />
        ))}
        {showSnooze && (
          <Card padding={spacing.md} style={{ gap: spacing.sm }}>
            <AppText weight="bold">{t('snoozeTitle')}</AppText>
            <AppText variant="caption" color="textMuted">
              {t('snoozeHint')}
            </AppText>
            {said ? (
              <AppText variant="small" weight="bold" color="greenText">
                {said}
              </AppText>
            ) : state?.allowed ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Btn label={t('snooze2h')} primary busy={busy === '2h'} disabled={!!busy} onPress={() => void snooze('2h')} />
                <Btn label={morning(state.tomorrow)} busy={busy === 'tomorrow'} disabled={!!busy} onPress={() => void snooze('tomorrow')} />
              </View>
            ) : (
              <AppText variant="small" color="textSoft">
                {state?.until ? t('snoozed', { when: formatDue(state.until, lang) }) : t('snoozeLimit')}
              </AppText>
            )}
            {failed && (
              <AppText variant="caption" color="red">
                {t('failed')}
              </AppText>
            )}
          </Card>
        )}
        {showLadder && (
          <Card padding={spacing.md} style={{ gap: 6 }}>
            <AppText weight="bold">{t('ladderTitle')}</AppText>
            {mine.length === 0 && (
              <AppText variant="small" color="textMuted">
                {t('noSteps')}
              </AppText>
            )}
            {mine.map((s) => (
              <View key={s.id} style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' }}>
                <View style={{ backgroundColor: s.level === 1 ? colors.amberTint : colors.redTint, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 }}>
                  <AppText variant="caption" weight="extrabold" color={s.level === 1 ? 'amberStrong' : 'red'}>
                    {String(s.level)}
                  </AppText>
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="small">
                    {t(`step_${s.level}`, { name: name(s.to_id) })}
                    {s.reason === 'missed_new_date' || s.reason === 'escalate_now' ? ` · ${t(`why_${s.reason}`)}` : ''}
                  </AppText>
                  <AppText variant="caption" color="textMuted">
                    {formatDue(s.created_at, lang)}
                  </AppText>
                  {!!s.taken_by && (
                    <AppText variant="caption" weight="bold" color="greenText">
                      {t('taken', { name: name(s.taken_by) })}
                    </AppText>
                  )}
                </View>
              </View>
            ))}
            {snoozeCount > 0 && (
              <AppText variant="small" color="textSoft">
                {t('snoozes', { count: snoozeCount, name: name(task.owner_id) })}
                {lastUntil ? ` · ${t('snoozedUntil', { when: formatDue(lastUntil, lang) })}` : ''}
              </AppText>
            )}
          </Card>
        )}
      </View>
    </TourTarget>
  );
}
