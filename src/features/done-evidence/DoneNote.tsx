// «✓ يبان إنها خلصت» (owner, 4 Dec 2026, picture docs/done-note.png): one note wherever the task is, with the words
// Muntej found (who, where, when) and both answers.
//   NoteBox         the green box: «✓ يبان إنها خلصت» + «فيصل: «أرسلته» · إيميل · الثلاثاء 10:14»
//   FoundNote       on a found card, before it's added: «سجّلها خلصت ✓» / «لا، أضفها» / «تجاهل»
//   TaskDoneNote    on the task page: «قفّلها ✓» / «لا، باقية», then what happened and «↩️ تراجع» (7 days)
import { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, View } from 'react-native';
import { AppText } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { formatDue } from '@/features/capture/format';
import { contentDirection } from '@/features/chat/Bubbles';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { useMyProfile } from '@/lib/api';
import { NS } from './strings';
import { useEvidenceActions, useTaskEvidence, type EvidenceNote } from './api';

const SOURCES = ['gmail', 'outlook', 'email', 'whatsapp', 'google_chat', 'slack', 'teams', 'meet', 'calendar', 'outlook_calendar', 'chat'];

/** «فيصل: «أرسلته» · إيميل · الثلاثاء 10:14» */
export function useNoteLine() {
  const { t } = useScreenT(NS);
  const { lang } = useDirection();
  return (n: { quote: string; by?: string | null; source: string; at?: string | null }) =>
    [
      n.by ? t('saidBy', { who: n.by, quote: n.quote }) : t('saidPlain', { quote: n.quote }),
      t(`src_${SOURCES.includes(n.source) ? n.source : 'other'}`),
      n.at ? formatDue(n.at, lang) : null,
    ]
      .filter(Boolean)
      .join(' · ');
}

export function NoteBox({ quote, by, source, at, link }: { quote: string; by?: string | null; source: string; at?: string | null; link?: string | null }) {
  const { t } = useScreenT(NS);
  const line = useNoteLine()({ quote, by, source, at });
  const body = (
    <View style={{ gap: 4, padding: spacing.md, borderRadius: radius.tile, borderWidth: 1, borderColor: colors.green, backgroundColor: colors.greenTint }}>
      <AppText weight="bold" color="greenText">
        {t('looksDone')}
      </AppText>
      <AppText variant="small" color="text" style={{ writingDirection: contentDirection(quote) }}>
        {line}
      </AppText>
    </View>
  );
  // the message itself, when the tool gave a link
  return link ? (
    <Pressable onPress={() => void Linking.openURL(link)} accessibilityRole="link">
      {body}
    </Pressable>
  ) : (
    body
  );
}

/** a rounded answer button, 44 px high (R67); the main one filled green, the others outlined */
export function NoteButton({ label, onPress, primary = false, busy = false, disabled = false }: { label: string; onPress: () => void; primary?: boolean; busy?: boolean; disabled?: boolean }) {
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
        borderWidth: 1.5,
        borderColor: colors.green,
        backgroundColor: primary ? colors.greenText : colors.surface,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator color={primary ? colors.onDark : colors.greenText} />
      ) : (
        <AppText weight="bold" color={primary ? 'onDark' : 'greenText'}>
          {label}
        </AppText>
      )}
    </Pressable>
  );
}

/** a found card that looks finished: the note and its three answers (for whoever sees it, not behind found_task_choices) */
export function FoundNote({
  note,
  busy,
  onDone,
  onAdd,
  onIgnore,
}: {
  note: { quote: string; by: string | null; at: string | null; source: string };
  busy: boolean;
  onDone: () => void;
  onAdd: () => void;
  onIgnore: () => void;
}) {
  const { t } = useScreenT(NS);
  return (
    <View style={{ gap: spacing.sm }}>
      <NoteBox quote={note.quote} by={note.by} source={note.source} at={note.at} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <NoteButton label={t('markDone')} primary busy={busy} onPress={onDone} />
        <NoteButton label={t('addAnyway')} disabled={busy} onPress={onAdd} />
        <NoteButton label={t('ignore')} disabled={busy} onPress={onIgnore} />
      </View>
    </View>
  );
}

const OPEN = ['assigned', 'in_progress', 'blocked', 'returned'];

/** the note on the task page (its own status decides whether there is anything left to answer) */
export function TaskDoneNote({ taskId, status, ownerId, assignerId, proofNeeded }: { taskId: string; status: string; ownerId: string | null; assignerId?: string | null; proofNeeded: boolean }) {
  const { t } = useScreenT(NS);
  const q = useTaskEvidence(taskId);
  const me = useMyProfile();
  const actions = useEvidenceActions();
  const [busy, setBusy] = useState<'close' | 'keep' | 'undo' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [logId, setLogId] = useState<string | null>(null);
  const n: EvidenceNote | null | undefined = q.data;
  if (!n) return null;
  // the buttons only for whoever may answer it: the seat doing it, the one it was found for, or whoever gave it (owner,
  // 10 Dec 2026: the giver sees and answers it even when it was found in the doer's own email — done_evidence_answer agrees)
  const mine = ownerId === me.data?.id || n.profile_id === me.data?.id || (!!assignerId && assignerId === me.data?.id);
  const open = n.state === 'open' && OPEN.includes(status) && mine;
  const readOnly = n.state === 'open' && OPEN.includes(status) && !mine;
  // decided: what happened, and «تراجع» while the task is still how the close left it (the server checks the rest)
  // (only the seat that tapped it can undo it: undo_task_changes checks the same)
  const undoable =
    (logId ?? n.log_id) && (!!logId || ((n.state === 'closed' || n.state === 'review') && n.decided_by === me.data?.id)) && (status === 'done' || status === 'submitted');
  if (readOnly) return <NoteBox quote={n.quote} by={n.said_by} source={n.source} at={n.said_at} link={n.link} />;
  if (!open && !said && !undoable) return null;

  const answer = async (a: 'close' | 'keep') => {
    setBusy(a);
    setFailed(null);
    try {
      const r = await actions.answer(n, a);
      setSaid(r.result === 'done' ? t('closed') : r.result === 'submitted' ? t('review') : r.result === 'kept' ? t('kept') : t('settled'));
      if (r.log_id && (r.result === 'done' || r.result === 'submitted')) setLogId(r.log_id);
    } catch {
      setFailed(t('failed'));
    } finally {
      setBusy(null);
    }
  };
  const undo = async () => {
    const id = logId ?? n.log_id;
    if (!id) return;
    setBusy('undo');
    setFailed(null);
    try {
      await actions.undo(id);
      setSaid(t('undone'));
      setLogId(null);
    } catch (e) {
      console.error('done evidence undo failed:', e instanceof Error ? e.message : String(e));
      setFailed(t('undoFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <TourTarget id="task.doneNote" style={{ gap: spacing.sm }}>
      <NoteBox quote={n.quote} by={n.said_by} source={n.source} at={n.said_at} link={n.link} />
      {open && !said ? (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <NoteButton label={t('closeIt')} primary busy={busy === 'close'} disabled={!!busy} onPress={() => void answer('close')} />
            <NoteButton label={t('stillOpen')} busy={busy === 'keep'} disabled={!!busy} onPress={() => void answer('keep')} />
          </View>
          {proofNeeded && (
            <AppText variant="caption" color="textMuted">
              {t('proofNote')}
            </AppText>
          )}
        </>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.md }}>
          {!!said && (
            <AppText variant="small" weight="bold" color="greenText" style={{ flexShrink: 1 }}>
              {said}
            </AppText>
          )}
          {undoable && said !== t('undone') && (
            <Pressable onPress={() => void undo()} disabled={!!busy} accessibilityRole="button" hitSlop={8} style={{ minHeight: sizes.touch, justifyContent: 'center' }}>
              {busy === 'undo' ? <ActivityIndicator color={colors.primary} /> : (
                <AppText variant="small" weight="bold" color="primary">
                  {t('undo')}
                </AppText>
              )}
            </Pressable>
          )}
        </View>
      )}
      {!!failed && (
        <AppText variant="small" color="red">
          {failed}
        </AppText>
      )}
    </TourTarget>
  );
}
