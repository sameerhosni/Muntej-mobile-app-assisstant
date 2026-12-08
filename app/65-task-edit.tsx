// Screen 65 · Task edit — see design/v2/html/TaskDetail.dc.html (no own mockup; the owner's picked picture, option A of
// «تعديل المهمة يدوي، و«عدّلها بالكلام»», 7 Dec 2026). «✏️ عدّل المهمة» under «خلصتها، قفّلها» on the task page, and the
// «تعديل» links on «تعريف الإنجاز» / «الموعد» (?focus=). Title, description, due date + time, priority, «لما تخلصها», proof,
// owner and helper; saved through edit_task (the chat's own path: follow-ups re-plan, the hand-over checks, one line to
// the doer with before → after, activity_log with «↩️ تراجع»). Only whoever gave it, above its doer, or an admin; never
// while it waits for review or once closed (the server decides: can_edit_task / edit_task / tasks_edit_guard).
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react-native';
import { AppText, Button, Card, Chip, IconButton, TextField } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { intlTag } from '@/lib/i18n/locale';
import { useScreenT } from '@/lib/i18n/register';
import { useMyProfile, useTeam } from '@/lib/api';
import { useAssignable } from '@/features/tasks/assignable';
import { AskManagerOption } from '@/features/ask-manager/AskManager';
import { invalidateTaskData } from '@/features/chat/api';
import { featureUsed } from '@/features/launch/launch';
import { quickDates } from '@/features/task-detail/DetailAnswer';
import { errorText } from '@/lib/errors';
import { TASK_EDIT_NS } from '@/features/task-edit/strings';
import { editTask, undoEdit, useCanEditTask, useEditableTask, type EditField, type EditableTask, type ProofKind } from '@/features/task-edit/api';

const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
const PROOFS: ProofKind[] = ['none', 'any', 'file', 'image', 'link'];
const DAY = 86_400_000;
const HALF_HOUR = 30 * 60_000;
type Form = {
  title: string;
  description: string;
  due_at: string | null;
  priority: EditableTask['priority'];
  definition_of_done: string;
  proof_required: ProofKind;
  owner_id: string | null;
  helper_id: string | null;
};

const formOf = (t: EditableTask): Form => ({
  title: t.title ?? '',
  description: t.description ?? '',
  due_at: t.due_at,
  priority: t.priority ?? 'medium',
  definition_of_done: t.definition_of_done ?? '',
  proof_required: t.proof_required ?? 'none',
  owner_id: t.owner_id,
  helper_id: t.helper_id,
});
const same = (k: EditField, a: string | null, b: string | null) =>
  k === 'due_at' ? (a ? Date.parse(a) : null) === (b ? Date.parse(b) : null) : (a ?? '').trim() === (b ?? '').trim();

export default function TaskEditScreen() {
  const { t } = useScreenT(TASK_EDIT_NS);
  const { lang, isRTL } = useDirection();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const { id, focus } = useLocalSearchParams<{ id?: string; focus?: string }>();
  const task = useEditableTask(id);
  const canEdit = useCanEditTask(id, task.data?.status);
  const me = useMyProfile();
  const team = useTeam();
  const mayGive = useAssignable();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: 'ok' | 'warn' | 'error' } | null>(null);
  const [undoLog, setUndoLog] = useState<string | null>(null);

  // the form starts from the task as it is written (and again after a save or a «someone changed it»)
  useEffect(() => {
    if (task.data) setForm(formOf(task.data));
  }, [task.data]);

  const meId = me.data?.id;
  const nameOf = (pid: string | null | undefined) => {
    const p = (team.data ?? []).find((x) => x.id === pid);
    return p ? ((lang === 'ar' && p.full_name_ar) || p.full_name).split(' ')[0] : '';
  };
  // whoever may get it: the current owner always, then the people this seat may give work to
  const people = useMemo(
    () => (team.data ?? []).filter((p) => p.status !== 'deleted' && p.id !== meId && (mayGive(p.id) || p.id === task.data?.owner_id || p.id === task.data?.helper_id)),
    [team.data, meId, mayGive, task.data?.owner_id, task.data?.helper_id],
  );
  const back = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/14-task-detail', params: { id } } as Href));
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setNote(null);
    setForm((f) => (f ? { ...f, [k]: v } : f));
  };

  const base = task.data;
  const changed = useMemo(() => {
    if (!form || !base) return {} as Partial<Record<EditField, string | null>>;
    const now: Record<EditField, string | null> = { ...form, title: form.title, description: form.description || null, definition_of_done: form.definition_of_done || null };
    const was: Record<EditField, string | null> = { ...formOf(base), description: base.description, definition_of_done: base.definition_of_done };
    const out: Partial<Record<EditField, string | null>> = {};
    for (const k of Object.keys(now) as EditField[]) if (!same(k, now[k], was[k])) out[k] = now[k];
    return out;
  }, [form, base]);
  const dirty = Object.keys(changed).length > 0;

  const save = async () => {
    if (!form || !base || !id) return;
    if (!form.title.trim()) return setNote({ text: t('needTitle'), tone: 'warn' });
    if (!dirty) return setNote({ text: t('noChange'), tone: 'warn' });
    setBusy(true);
    setNote(null);
    setUndoLog(null);
    // what the form started from, for the fields it changes: a change made meanwhile is never overwritten (R199)
    const seen = Object.fromEntries(Object.keys(changed).map((k) => [k, (base as unknown as Record<string, string | null>)[k] ?? null])) as Partial<Record<EditField, string | null>>;
    try {
      const r = await editTask(id, changed, seen);
      if (r.result === 'moved_on') {
        setNote({ text: t('movedOn'), tone: 'warn' });
        await task.refetch();
      } else {
        featureUsed('task_edit');
        const doer = form.owner_id && form.owner_id !== meId ? nameOf(form.owner_id) : '';
        setNote({ text: r.result === 'ok' && doer ? t('savedTold', { name: doer }) : t('saved'), tone: 'ok' });
        setUndoLog(r.log_id ?? null);
        await task.refetch();
        void Promise.all([qc.invalidateQueries({ queryKey: ['task', id] }), qc.invalidateQueries({ queryKey: ['canEditTask', id] }), invalidateTaskData(qc)]);
      }
    } catch (e) {
      setNote({ text: t('failed', { reason: errorText(e, 'task-edit') }), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const undo = async () => {
    if (!undoLog) return;
    setBusy(true);
    try {
      await undoEdit(undoLog);
      setUndoLog(null);
      setNote({ text: t('undone'), tone: 'ok' });
      await task.refetch();
      void Promise.all([qc.invalidateQueries({ queryKey: ['task', id] }), invalidateTaskData(qc)]);
    } catch (e) {
      setNote({ text: t('failed', { reason: errorText(e, 'task-edit-undo') }), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const fmtDue = (iso: string) =>
    new Intl.DateTimeFormat(intlTag(lang, 'ar-SA-u-nu-latn-ca-gregory', 'en-GB'), { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Riyadh' }).format(new Date(iso));
  const shift = (ms: number) => form?.due_at && set('due_at', new Date(Date.parse(form.due_at) + ms).toISOString());
  const flip = { transform: [{ scaleX: isRTL ? -1 : 1 }] };

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <IconButton label={t('back')} onPress={back}>
        <ChevronLeft color={colors.text} size={22} strokeWidth={2} style={flip} />
      </IconButton>
      <AppText variant="titleLg" style={{ flex: 1 }} numberOfLines={1}>
        {t('title')}
      </AppText>
    </View>
  );
  const label = (text: string) => (
    <AppText variant="small" weight="bold" color="textMuted">
      {text}
    </AppText>
  );
  const stepBtn = (a11y: string, onPress: () => void, icon: React.ReactNode) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={({ pressed }) => ({ width: sizes.touch, height: sizes.touch, borderRadius: radius.pill, backgroundColor: colors.primaryTint, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}
    >
      {icon}
    </Pressable>
  );

  if (task.isLoading || !form || !base) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 20, paddingHorizontal: spacing.screen, gap: spacing.lg }}>
        {header}
        {task.isError ? <AppText color="red">{t('failed', { reason: errorText(task.error, 'task-edit-load') })}</AppText> : <ActivityIndicator color={colors.primary} />}
      </View>
    );
  }

  // the keyboard pushes the form up on both phones, never covers «احفظ» (R65)
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: insets.top + 20, paddingHorizontal: spacing.screen, paddingBottom: insets.bottom + 40, gap: spacing.lg }}
      >
        {header}
        {!canEdit ? (
          <Card padding={spacing.lg}>
            <AppText color="textMuted">{t('closedNote')}</AppText>
          </Card>
        ) : (
          <Card padding={spacing.lg} style={{ gap: spacing.lg }}>
            <TextField label={t('fTitle')} value={form.title} onChangeText={(v) => set('title', v)} autoFocus={focus === 'title'} />
            <TextField label={t('fDescription')} placeholder={t('fDescriptionPh')} value={form.description} onChangeText={(v) => set('description', v)} multiline autoFocus={focus === 'description'} />

            <View style={{ gap: spacing.sm, borderRadius: radius.tile, padding: focus === 'due' ? spacing.sm : 0, backgroundColor: focus === 'due' ? colors.primaryTint : undefined }}>
              {label(t('fDue'))}
              {form.due_at ? (
                <>
                  <AppText weight="bold">{fmtDue(form.due_at)}</AppText>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
                    {stepBtn(t('earlierDay'), () => shift(-DAY), <ChevronLeft color={colors.primary} size={20} strokeWidth={2.4} style={flip} />)}
                    {stepBtn(t('laterDay'), () => shift(DAY), <ChevronRight color={colors.primary} size={20} strokeWidth={2.4} style={flip} />)}
                    <View style={{ width: spacing.sm }} />
                    {stepBtn(t('earlierTime'), () => shift(-HALF_HOUR), <Minus color={colors.primary} size={18} strokeWidth={2.4} />)}
                    {stepBtn(t('laterTime'), () => shift(HALF_HOUR), <Plus color={colors.primary} size={18} strokeWidth={2.4} />)}
                  </View>
                </>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {quickDates().map((q) => (
                  <Chip key={q.key} label={new Intl.DateTimeFormat(intlTag(lang, 'ar-SA-u-nu-latn-ca-gregory', 'en-GB'), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Riyadh' }).format(new Date(q.at))} selected={form.due_at === q.at} onPress={() => set('due_at', q.at)} />
                ))}
                {form.due_at ? <Chip label={t('noDue')} onPress={() => set('due_at', null)} /> : null}
              </View>
            </View>

            <View style={{ gap: spacing.sm }}>
              {label(t('fPriority'))}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {PRIORITIES.map((p) => (
                  <Chip key={p} label={t(`p_${p}`)} selected={form.priority === p} onPress={() => set('priority', p)} />
                ))}
              </View>
            </View>

            <TextField label={t('fDoneDef')} placeholder={t('fDoneDefPh')} value={form.definition_of_done} onChangeText={(v) => set('definition_of_done', v)} multiline autoFocus={focus === 'doneDef'} />

            <View style={{ gap: spacing.sm }}>
              {label(t('fProof'))}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {PROOFS.map((p) => (
                  <Chip key={p} label={t(`proof_${p}`)} selected={form.proof_required === p} onPress={() => set('proof_required', p)} />
                ))}
              </View>
            </View>

            <View style={{ gap: spacing.sm }}>
              {label(t('fOwner'))}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {meId ? <Chip label={t('me')} selected={form.owner_id === meId} onPress={() => set('owner_id', meId)} /> : null}
                {people.map((p) => (
                  <Chip key={p.id} label={nameOf(p.id)} selected={form.owner_id === p.id} onPress={() => setForm((f) => (f ? { ...f, owner_id: p.id, helper_id: f.helper_id === p.id ? null : f.helper_id } : f))} />
                ))}
              </View>
              {/* «🙋 اطلبها من مديري» (owner, 8 Dec 2026): sent at once, on the task as it is saved now */}
              {base && <AskManagerOption taskId={base.id} ownerId={base.owner_id} assignerId={base.assigner_id} />}
            </View>

            <View style={{ gap: spacing.sm }}>
              {label(t('fHelper'))}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Chip label={t('nobody')} selected={!form.helper_id} onPress={() => set('helper_id', null)} />
                {people
                  .filter((p) => p.id !== form.owner_id)
                  .map((p) => (
                    <Chip key={p.id} label={nameOf(p.id)} selected={form.helper_id === p.id} onPress={() => set('helper_id', p.id)} />
                  ))}
              </View>
            </View>

            {note && (
              <AppText weight="bold" color={note.tone === 'ok' ? 'greenText' : note.tone === 'warn' ? 'amberText' : 'red'}>
                {note.text}
              </AppText>
            )}
            {undoLog && (
              <Pressable
                onPress={undo}
                disabled={busy}
                accessibilityRole="button"
                style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: sizes.touch, paddingHorizontal: spacing.xl, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}
              >
                <AppText weight="bold" color="primary">
                  {t('undo')}
                </AppText>
              </Pressable>
            )}
            <Button label={t('save')} loading={busy} disabled={!dirty} onPress={save} />
          </Card>
        )}
        <View style={{ borderRadius: radius.md, backgroundColor: colors.chip, padding: spacing.lg }}>
          <AppText variant="small" color="textMuted">
            {t('lockNote')}
          </AppText>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
