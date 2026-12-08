// «🙋 اطلبها من مديري» (owner, 8 Dec 2026, the approved picture scratchpad ask-manager.png):
//   AskManagerOption  the extra line in every «مين يسويها؟» picker, only for someone who can't give their DIRECT manager a
//                     task (my_ask_manager decides, R5): sends the ask at once (a task that exists) or is picked (a new one)
//   AskManagerStatus  the task page, for whoever asked: «⏳ تنتظر فيصل يقبلها · المهمة باسمك لين يرد» + «اسحب الطلب»,
//                     then what he answered; for the manager it waiting on: his card right there (R17)
//   ManagerAskCard    the manager's card (Decisions, «يحتاجك», the task page): «آخذها» / «أعطيها لـ…» / «لا، مع السبب»,
//                     its own answers only (R200), the server's result said back (R133)
import { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { AppText, Avatar, Card, TextField } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { useMyProfile, useTeam } from '@/lib/api';
import { useAssignable } from '@/features/tasks/assignable';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { useAskActions, useAskManager, useTaskAsk, type AnswerResult, type AskResult } from './api';
import { ASK_NS } from './strings';

type T = (k: string, o?: Record<string, unknown>) => string;

/** one answer button, 44 px high (R67), wrapping when the row is narrow (R59, R66) */
function Btn({ label, onPress, primary, busy, disabled }: { label: string; onPress: () => void; primary?: boolean; busy?: boolean; disabled?: boolean }) {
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
        borderColor: colors.primary,
        backgroundColor: primary ? colors.primary : colors.surface,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator color={primary ? colors.onDark : colors.primary} />
      ) : (
        <AppText variant="small" weight="extrabold" color={primary ? 'onDark' : 'primary'}>
          {label}
        </AppText>
      )}
    </Pressable>
  );
}

/** what the server said about an ask, in our own words (R7) */
const askLine = (t: T, r: AskResult, name: string) =>
  ({
    sent: t('sent', { name }),
    already: t('already', { name }),
    closed: t('closed'),
    moved_on: t('movedOn'),
    can_assign: t('canAssign', { name }),
    same: t('same', { name }),
    no_manager: t('noManager'),
  })[r.result] ?? t('failed');

/**
 * The extra line in an owner picker. `taskId` set: a tap sends the ask now (only on your own task, or one nobody has
 * yet that you gave). No `taskId` (a task not saved yet): it is picked (`selected` / `onSelect`), the screen asks after.
 */
export function AskManagerOption({
  taskId,
  ownerId,
  assignerId,
  selected,
  onSelect,
  onSent,
}: {
  taskId?: string | null;
  ownerId?: string | null;
  assignerId?: string | null;
  selected?: boolean;
  onSelect?: () => void;
  onSent?: (r: AskResult) => void;
}) {
  const { t } = useScreenT(ASK_NS);
  const { lang } = useDirection();
  const me = useMyProfile();
  const manager = useAskManager();
  const actions = useAskActions();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const meId = me.data?.id;
  if (!manager || !meId) return null;
  // a task that exists: only yours (or one nobody has yet that you gave) — the server checks again
  if (taskId && !(ownerId === meId || (!ownerId && assignerId === meId))) return null;
  if (taskId && ownerId === manager.id) return null;
  const name = (lang === 'ar' && manager.name_ar) || manager.name;

  const press = async () => {
    if (!taskId) return onSelect?.();
    setBusy(true);
    setNote(null);
    try {
      const r = await actions.ask(taskId, ownerId ?? null);
      setNote({ text: askLine(t, r, name), ok: r.result === 'sent' || r.result === 'already' });
      onSent?.(r);
    } catch (e) {
      console.error('ask manager failed:', e instanceof Error ? e.message : String(e));
      setNote({ text: t('failed'), ok: false });
    } finally {
      setBusy(false);
    }
  };

  return (
    <TourTarget id="task.askManager">
      <View style={{ gap: spacing.xs }}>
        <Pressable
          onPress={press}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ selected: !!selected, busy }}
          accessibilityLabel={`${t('option', { name })}. ${t('hint')}`}
          style={({ pressed }) => ({
            minHeight: sizes.touch + 12,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.md,
            paddingVertical: spacing.sm,
            paddingHorizontal: spacing.md,
            borderRadius: radius.md,
            borderWidth: selected ? 2 : 1,
            borderColor: selected ? colors.orange : colors.goldLight,
            backgroundColor: colors.amberTint,
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Avatar name={name} size={34} gradient="avatarOrange" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText weight="bold">{t('option', { name })}</AppText>
            <AppText variant="caption" color="textMuted">
              {busy ? t('sending') : t('hint')}
            </AppText>
          </View>
          {busy && <ActivityIndicator color={colors.orange} />}
        </Pressable>
        {!!note && (
          <AppText variant="small" weight="bold" color={note.ok ? 'amberStrong' : 'red'}>
            {note.text}
          </AppText>
        )}
      </View>
    </TourTarget>
  );
}

/** the task page: where the ask stands (for whoever asked), or his card (for the manager it waits on) */
export function AskManagerStatus({ taskId, title }: { taskId: string; title: string }) {
  const { t } = useScreenT(ASK_NS);
  const { lang } = useDirection();
  const me = useMyProfile();
  const ask = useTaskAsk(taskId);
  const actions = useAskActions();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const a = ask.data;
  const meId = me.data?.id;
  if (note) return <AppText variant="small" weight="bold" color="textMuted">{note}</AppText>;
  if (!a || !meId) return null;
  const ar = lang === 'ar';
  const name = (ar && a.manager_name_ar) || a.manager_name;

  // the manager it waits on answers right here too (R17)
  if (a.manager_id === meId && a.status === 'pending') return <ManagerAskCard decision={{ id: a.id, task_id: taskId, title: a.title, title_ar: a.title_ar, details: a.details }} />;
  if (a.requested_by !== meId) return null;

  if (a.status === 'pending')
    return (
      <View style={{ gap: spacing.sm }}>
        <View style={{ backgroundColor: colors.amberTint, borderRadius: radius.md, padding: spacing.md }}>
          <AppText weight="bold" color="amberStrong">
            {t('waiting', { name })}
          </AppText>
        </View>
        <View style={{ flexDirection: 'row' }}>
          <Btn
            label={t('withdraw')}
            busy={busy}
            onPress={async () => {
              setBusy(true);
              try {
                await actions.withdraw(a.id, taskId);
                setNote(t('withdrawn'));
              } catch (e) {
                console.error('withdraw ask failed:', e instanceof Error ? e.message : String(e));
                setNote(t('failed'));
              } finally {
                setBusy(false);
              }
            }}
          />
        </View>
      </View>
    );
  const to = (ar && a.new_owner_name_ar) || a.new_owner_name || '';
  const line =
    a.status === 'approved' && a.answer === 'give'
      ? t('given', { name, task: title, to })
      : a.status === 'approved'
        ? t('taken', { name, task: title })
        : a.status === 'declined'
          ? t('declined', { name, task: title, reason: a.reason ?? '' })
          : null;
  if (!line) return null;
  return (
    <View style={{ backgroundColor: a.status === 'approved' ? colors.greenTint : colors.chip, borderRadius: radius.md, padding: spacing.md }}>
      <AppText weight="semibold" color={a.status === 'approved' ? 'greenText' : 'text'}>
        {line}
      </AppText>
    </View>
  );
}

type AskDecision = { id: string; task_id: string | null; title: string; title_ar?: string | null; requested_by?: string | null; details?: unknown };

/** the manager's card: «آخذها» / «أعطيها لـ…» / «لا، مع السبب» */
export function ManagerAskCard({ decision, bare = false }: { decision: AskDecision; bare?: boolean }) {
  const { t } = useScreenT(ASK_NS);
  const { lang } = useDirection();
  const ar = lang === 'ar';
  const me = useMyProfile();
  const team = useTeam();
  const mayGive = useAssignable();
  const actions = useAskActions();
  const [mode, setMode] = useState<'buttons' | 'give' | 'no'>('buttons');
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null);
  const det = (decision.details ?? {}) as { asker_ar?: string; asker_en?: string; owner_id?: string };
  const asker = (ar ? det.asker_ar : det.asker_en) ?? '';
  const meId = me.data?.id;
  const people = (team.data ?? []).filter((p) => p.status !== 'deleted' && p.id !== meId && p.id !== det.owner_id && mayGive(p.id));
  const first = (id: string) => {
    const p = (team.data ?? []).find((x) => x.id === id);
    return p ? ((ar && p.full_name_ar) || p.full_name).split(' ')[0] : '';
  };

  const lineFor = (r: AnswerResult) =>
    ({
      taken: { text: t('didTake', { name: asker }), ok: true },
      given: { text: t('didGive', { name: asker, to: first(r.owner_id ?? '') }), ok: true },
      declined: { text: t('didDecline', { name: asker }), ok: true },
      already: { text: t('wasAnswered'), ok: true },
      closed: { text: t('wasClosed'), ok: true },
      stale: { text: t('stale'), ok: false },
      not_allowed: { text: t('notAllowed'), ok: false },
      same: { text: t('stale'), ok: false },
      need_reason: { text: t('needReason'), ok: false },
    })[r.result] ?? { text: t('answerFailed'), ok: false };

  const run = async (key: string, choice: 'take' | 'give' | 'decline', owner?: string) => {
    if (choice === 'decline' && !reason.trim()) return setSaid({ text: t('needReason'), ok: false });
    setBusy(key);
    setSaid(null);
    try {
      const r = await actions.answer(decision.id, choice, { owner: owner ?? null, reason: choice === 'decline' ? reason.trim() : null, taskId: decision.task_id });
      setSaid(lineFor(r));
      if (r.result !== 'need_reason' && r.result !== 'not_allowed') setMode('buttons');
    } catch (e) {
      console.error('answer ask failed:', e instanceof Error ? e.message : String(e));
      setSaid({ text: t('answerFailed'), ok: false });
    } finally {
      setBusy(null);
    }
  };
  const done = !!said && said.ok;

  const body = (
    <View style={{ gap: spacing.md }}>
      <AppText variant="small" weight="extrabold" color="primary">
        {t('badge', { name: asker })}
      </AppText>
      <AppText variant="lead" weight="bold" style={{ lineHeight: 22 }}>
        {(ar && decision.title_ar) || decision.title}
      </AppText>
      {!!said && (
        <AppText variant="small" weight="bold" color={said.ok ? 'greenText' : 'red'}>
          {said.text}
        </AppText>
      )}
      {!done && mode === 'buttons' && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          <Btn primary label={t('take')} busy={busy === 'take'} disabled={!!busy} onPress={() => run('take', 'take')} />
          {people.length > 0 && <Btn label={t('give')} disabled={!!busy} onPress={() => setMode('give')} />}
          <Btn label={t('no')} disabled={!!busy} onPress={() => setMode('no')} />
        </View>
      )}
      {!done && mode === 'give' && (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="small" weight="bold" color="textMuted">
            {t('pickWho')}
          </AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {people.map((p) => {
              const n = ((ar && p.full_name_ar) || p.full_name).split(' ')[0];
              return (
                <Pressable
                  key={p.id}
                  onPress={() => run(p.id, 'give', p.id)}
                  disabled={!!busy}
                  accessibilityRole="button"
                  accessibilityLabel={n}
                  style={({ pressed }) => ({ minHeight: sizes.touch, flexDirection: 'row', alignItems: 'center', gap: 6, paddingStart: 4, paddingEnd: spacing.lg, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.borderBlue, backgroundColor: colors.surface, opacity: pressed ? 0.85 : 1 })}
                >
                  {busy === p.id ? <ActivityIndicator color={colors.primary} /> : <Avatar name={n} size={30} />}
                  <AppText variant="small" weight="bold">
                    {n}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
          <View style={{ flexDirection: 'row' }}>
            <Btn label={t('cancel')} disabled={!!busy} onPress={() => setMode('buttons')} />
          </View>
        </View>
      )}
      {!done && mode === 'no' && (
        <View style={{ gap: spacing.sm }}>
          <TextField label={t('reasonLabel')} placeholder={t('reasonPh')} value={reason} onChangeText={setReason} maxLength={300} autoFocus />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Btn primary label={t('send')} busy={busy === 'no'} disabled={!!busy} onPress={() => run('no', 'decline')} />
            <Btn label={t('cancel')} disabled={!!busy} onPress={() => setMode('buttons')} />
          </View>
        </View>
      )}
    </View>
  );
  if (bare) return body;
  return (
    <Card padding={0} style={{ paddingVertical: spacing.xl, paddingHorizontal: spacing.xxl }}>
      {body}
    </Card>
  );
}
