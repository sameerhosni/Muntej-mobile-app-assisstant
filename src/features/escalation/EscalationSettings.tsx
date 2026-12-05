// Settings → «سلّم التأخير» (escalation matrix, backlog 3.00b): the company admin sets when late work reaches the
// doer's manager (Level 2, 3 working days) and the next level (Level 3, 7), how many new dates before Muntej stops
// recommending one more (2), and the escalation contact (nobody). The server checks the admin and the values
// (set_escalation_settings) and logs the change.
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { AppText, Button, Card, Chip } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { useTeam } from '@/lib/api';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { NS } from './strings';
import { saveEscalationSettings, useEscalationOn, useEscalationSettings } from './api';

/** − value + (each 44 px, R67) */
function Stepper({ label, value, min, max, onChange, text }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; text: string }) {
  const { t } = useScreenT(NS);
  const btn = (delta: number, sign: string, a11y: string) => (
    <Pressable
      onPress={() => onChange(Math.min(max, Math.max(min, value + delta)))}
      disabled={delta < 0 ? value <= min : value >= max}
      accessibilityRole="button"
      accessibilityLabel={`${a11y} · ${label}`}
      style={({ pressed }) => ({
        width: sizes.touch,
        height: sizes.touch,
        borderRadius: radius.pill,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.track,
        opacity: (delta < 0 ? value <= min : value >= max) ? 0.4 : pressed ? 0.7 : 1,
      })}
    >
      <AppText weight="extrabold" color="primary">
        {sign}
      </AppText>
    </Pressable>
  );
  return (
    <View style={{ gap: 4 }}>
      <AppText variant="small" color="textSoft">
        {label}
      </AppText>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        {btn(-1, '−', t('less'))}
        <AppText weight="bold" style={{ flex: 1, textAlign: 'center' }}>
          {text}
        </AppText>
        {btn(1, '+', t('more'))}
      </View>
    </View>
  );
}

export function EscalationSettings() {
  const { t } = useScreenT(NS);
  const { lang } = useDirection();
  const ar = lang === 'ar';
  const on = useEscalationOn();
  const q = useEscalationSettings(on);
  const team = useTeam();
  const qc = useQueryClient();
  const [l2, setL2] = useState(3);
  const [l3, setL3] = useState(7);
  const [max, setMax] = useState(2);
  const [contact, setContact] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle');
  useEffect(() => {
    if (!q.data) return;
    setL2(q.data.l2_days);
    setL3(q.data.l3_days);
    setMax(q.data.max_new_dates);
    setContact(q.data.contact_id);
  }, [q.data]);
  if (!on || !q.data?.can_edit) return null;
  const people = (team.data ?? []).filter((p) => p.status === 'active' && p.role !== 'super_admin');
  const save = async () => {
    setState('busy');
    try {
      await saveEscalationSettings({ l2, l3: Math.max(l3, l2 + 1), max, contact });
      setState('saved');
      void qc.invalidateQueries({ queryKey: ['escalationSettings'] });
    } catch {
      setState('failed');
    }
  };
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setState('idle');
  };
  return (
    <TourTarget id="settings.escalation">
      <Card style={{ gap: spacing.md }}>
        <View style={{ gap: 4 }}>
          <AppText variant="cardTitle">{t('settingsTitle')}</AppText>
          <AppText variant="caption" color="textMuted">
            {t('settingsHint')}
          </AppText>
        </View>
        <Stepper label={t('l2Days')} value={l2} min={1} max={30} text={t('days', { count: l2 })} onChange={edit((n: number) => { setL2(n); if (l3 <= n) setL3(n + 1); })} />
        <Stepper label={t('l3Days')} value={l3} min={l2 + 1} max={60} text={t('days', { count: l3 })} onChange={edit(setL3)} />
        <Stepper label={t('maxDates')} value={max} min={0} max={10} text={String(max)} onChange={edit(setMax)} />
        <View style={{ gap: 6 }}>
          <AppText variant="small" color="textSoft">
            {t('contact')}
          </AppText>
          {/* chips wrap, never cut (R66) */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Chip label={t('contactNone')} selected={contact === null} onPress={() => edit(setContact)(null)} />
            {people.map((p) => (
              <Chip
                key={p.id}
                label={((ar && p.full_name_ar) || p.full_name).split(' ').slice(0, 2).join(' ')}
                selected={contact === p.id}
                onPress={() => edit(setContact)(p.id)}
              />
            ))}
          </View>
        </View>
        {state === 'saved' && (
          <AppText variant="small" weight="bold" color="greenText">
            {t('saved')}
          </AppText>
        )}
        {state === 'failed' && (
          <AppText variant="small" color="red">
            {t('failed')}
          </AppText>
        )}
        <Button label={t('save')} size="md" loading={state === 'busy'} onPress={() => void save()} />
      </Card>
    </TourTarget>
  );
}
