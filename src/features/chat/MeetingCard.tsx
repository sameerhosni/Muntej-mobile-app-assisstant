// Meeting cards in the chat (backlog 3.00f, owner-approved picture «الخيار أ», 4 Dec 2026): the invite before it is sent
// (title, time, who, Meet link, From: the connected Google account, the person's own clash, who can't be seen;
// «أرسل الدعوة» / «غيّر الوقت» with 3 free times / «مو الحين»), after it is sent («✓ انرسلت لـ نورة», «افتح في
// التقويم», «ألغها»), the confirm card for moving / cancelling a sent one, and «اربط تقويمك» when Google isn't connected.
// Nothing is sent before the tap; every result comes back as a chat message from the server (what really happened).
import { useState, type ReactNode } from 'react';
import { Linking, Pressable, TextInput, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Video } from 'lucide-react-native';
import { AppText, Button } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { intlTag } from '@/lib/i18n/locale';
import { useScreenT } from '@/lib/i18n/register';
import { useDirection } from '@/lib/i18n';
import { errorText } from '@/lib/errors';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { appendToChat, invalidateTaskData, undoTaskChange, type ChatMessage } from './api';
import { MEETING_NS } from './meetingStrings';
import { applyMeetingOp, useMeetingRow, type MeetingAttendee, type MeetingConfirm, type MeetingEdit, type MeetingHit, type MeetingOp, type MeetingParts, type MeetingPlan, type MeetingSnap } from './meetingApi';

/** «الخميس 3 ديسمبر · 10:00 - 10:30» (Gregorian, 0–9 digits) */
const tagOf = (lang: string) => intlTag(lang, 'ar-SA-u-ca-gregory-nu-latn', 'en-GB');
/** «10:30» */
const clock = (lang: string, iso: string) => new Intl.DateTimeFormat(tagOf(lang), { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
function whenText(lang: string, start: string, end?: string) {
  const tag = tagOf(lang);
  const day = new Intl.DateTimeFormat(tag, { timeZone: 'Asia/Riyadh', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(start));
  const t = (x: string) => new Intl.DateTimeFormat(tag, { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(x));
  return `${day} · ${t(start)}${end ? ` - ${t(end)}` : ''}`;
}
/** «30 دقيقة، توقيت الرياض» */
function lengthText(t: (k: string, o?: Record<string, unknown>) => string, start: string, end: string) {
  const min = Math.round((Date.parse(end) - Date.parse(start)) / 60_000);
  if (min >= 60 && min % 60 === 0) return min === 60 ? t('lengthOneHour') : min === 120 ? t('lengthTwoHours') : t('lengthHours', { count: min / 60 });
  return t('lengthMin', { count: min });
}

/** «نورة وسعد» (never two names with only punctuation between them) */
function names(xs: string[], ar: boolean) {
  if (xs.length <= 1) return xs[0] ?? '';
  return ar ? xs.join(' و') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}

export function MeetingCards({ parts, cardId, below }: { parts: MeetingParts; cardId: string; below?: ReactNode }) {
  return (
    <View style={{ gap: spacing.sm, alignSelf: 'stretch' }}>
      {below}
      {parts.meeting && <MeetingCard snap={parts.meeting} grantUrl={parts.grantUrl} taskClosed={parts.taskClosed} cardId={cardId} />}
      {parts.change && <MeetingChangeCard parts={parts} cardId={cardId} />}
      {parts.times && <TimesCard meetingId={parts.times.meeting_id} slots={parts.times.slots} cardId={cardId} />}
      {parts.connectCalendar && <ConnectCalendar />}
      {parts.confirm && <ConfirmCard c={parts.confirm} cardId={cardId} />}
    </View>
  );
}

/** a tap: the result message goes into the chat at once, then everything it touched refreshes quietly (R165) */
function useMeetingTap(cardId: string) {
  const qc = useQueryClient();
  const { t } = useScreenT(MEETING_NS);
  const { lang } = useDirection();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** true when it worked */
  const run = async (key: string, call: () => Promise<ChatMessage[]>, meetingId?: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(key);
    setError(null);
    try {
      const rows = await call();
      appendToChat(qc, rows);
      void qc.invalidateQueries({ queryKey: ['meeting', meetingId] });
      void qc.invalidateQueries({ queryKey: ['chat'] });
      void invalidateTaskData(qc);
      return true;
    } catch (e) {
      setError(errorText(e) || t('error'));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const op = (meetingId: string, o: MeetingOp, extra: { starts_at?: string | null; confirmed?: boolean; keep?: boolean; edit?: MeetingEdit } = {}) =>
    run(o, () => applyMeetingOp(meetingId, o, lang, cardId, extra), meetingId);
  return { busy, error, run, op, t, lang };
}

function MeetingCard({ snap, grantUrl, taskClosed, cardId }: { snap: MeetingSnap; grantUrl: string | null; taskClosed: MeetingParts['taskClosed']; cardId: string }) {
  const { busy, error, op, run, t, lang } = useMeetingTap(cardId);
  const ar = lang === 'ar';
  const live = useMeetingRow(snap.id).data;
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [undone, setUndone] = useState(false);
  const status = live?.status ?? snap.status;
  const startsAt = live?.starts_at ?? snap.starts_at;
  const endsAt = live?.ends_at ?? snap.ends_at;
  const attendees: MeetingAttendee[] = live?.attendees ?? snap.attendees;
  const clash = live?.clash ?? snap.clash;
  const slots = live?.free_slots ?? snap.free_slots;
  const htmlLink = live?.html_link ?? snap.html_link;
  const description = live ? (live.description ?? null) : (snap.description ?? null);
  // only the newest card of this meeting acts: an older one shows what happened since, without buttons
  const current = !live || (live.status === snap.status && live.starts_at === snap.starts_at);
  const waiting = status === 'proposed' || status === 'failed' || status === 'awaiting_permission';

  if (status === 'sent' && current)
    return (
      <View style={{ gap: spacing.sm, padding: spacing.lg, borderRadius: radius.card, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
        <View style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.greenTint }}>
          <AppText weight="bold" color="greenText">
            {t('sentTo', { names: names(attendees.map((a) => a.name), ar) })}
          </AppText>
        </View>
        <AppText variant="caption" color="textMuted">
          {`${snap.title} · ${whenText(lang, startsAt, endsAt)}`}
        </AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {!!htmlLink && <Button label={t('openCalendar')} variant="outline" size="md" onPress={() => Linking.openURL(htmlLink).catch(() => {})} />}
          <Button label={t('cancelIt')} variant="outline" size="md" loading={busy === 'cancel'} disabled={!!busy} onPress={() => op(snap.id, 'cancel')} />
        </View>
        {taskClosed && !undone && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <AppText variant="caption" color="textSoft" style={{ flex: 1, minWidth: 0 }}>
              {ar ? `✓ قفّلت «${taskClosed.title}»: أرسلت الدعوة` : `✓ Closed "${taskClosed.title}": invite sent`}
            </AppText>
            <Pressable
              accessibilityRole="button"
              onPress={() => run('undo', async () => {
                const rows = await undoTaskChange(taskClosed.log_id, lang, cardId);
                setUndone(true);
                return rows;
              })}
              style={{ minHeight: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.sm }}
            >
              <AppText variant="small" weight="bold" color="primary">
                {t('undoClose')}
              </AppText>
            </Pressable>
          </View>
        )}
        {!!error && (
          <AppText variant="caption" color="red">
            {error}
          </AppText>
        )}
      </View>
    );

  const kicker = waiting ? t('kicker') : status === 'sent' ? t('kickerSent') : t('kickerOff');
  const stateLine =
    status === 'sent' ? t('sentTo', { names: names(attendees.map((a) => a.name), ar) }) : status === 'cancelled' ? t('cancelled') : status === 'dismissed' ? t('notSent') : status === 'sending' ? t('sending') : status === 'failed' && current ? t('failed') : null;
  return (
    <View style={{ gap: spacing.sm, padding: spacing.lg, borderRadius: radius.card, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
        <CalendarDays size={16} color={colors.primary} />
        <AppText variant="caption" weight="bold" color="primary" style={{ flex: 1, minWidth: 0 }}>
          {kicker}
        </AppText>
      </View>
      <AppText variant="cardTitle" weight="extrabold">
        {snap.title}
      </AppText>
      {/* why this time (owner, 5 Dec 2026, picture docs/meeting-no-clash.png): free for whom, what clashed at the asked time */}
      {waiting && current && !!snap.plan && <PlanBox plan={snap.plan} start={startsAt} />}
      <AppText color="textSoft">{`${whenText(lang, startsAt, endsAt)} (${lengthText(t, startsAt, endsAt)})`}</AppText>
      {/* one line per person: full name, team / outside, email, and what their calendar shows (owner, 5 Dec 2026) */}
      <AppText variant="caption" weight="bold" color="textSoft">
        {t('invitees', { count: attendees.length })}
      </AppText>
      <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surfaceMuted }}>
        {attendees.map((a) => (
          <View key={a.email} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
                <AppText weight="bold">{a.full ?? a.name}</AppText>
                <View style={{ paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: a.kind === 'outside' ? colors.amberTint : colors.primaryTint }}>
                  <AppText variant="caption" weight="bold" color={a.kind === 'outside' ? 'amberStrong' : 'primary'}>
                    {a.kind === 'outside' ? t('tagOutside') : t('tagTeam')}
                  </AppText>
                </View>
              </View>
              <AppText variant="caption" color="textMuted" style={{ writingDirection: 'ltr', textAlign: ar ? 'right' : 'left' }}>
                {a.email}
              </AppText>
            </View>
            {waiting && (
              <AppText variant="caption" weight="bold" color={a.seen === 'free' ? 'greenText' : a.seen === 'busy' ? 'amberStrong' : 'textMuted'}>
                {a.seen === 'free' ? t('seenFree') : a.seen === 'busy' ? t('seenBusy') : t('seenUnknown')}
              </AppText>
            )}
          </View>
        ))}
      </View>
      {waiting &&
        attendees
          .filter((a) => !!a.check)
          .map((a) => (
            <View key={`chk-${a.email}`} style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.amberTint }}>
              <AppText weight="bold" color="amberStrong">
                {t('checkEmail', { name: a.full ?? a.name, domain: a.email.split('@')[1] ?? '' })}
              </AppText>
            </View>
          ))}
      {!!description && (
        <AppText color="textSoft">
          <AppText color="textMuted">{t('descLabel')}</AppText>
          {description}
        </AppText>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
        <Video size={16} color={colors.textSoft} />
        <AppText color="textSoft">{t('meet')}</AppText>
      </View>
      {waiting && !!snap.from ? (
        <View style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surfaceMuted }}>
          <AppText variant="caption" color="textSoft">
            {t('googleLine', { email: snap.from })}
          </AppText>
        </View>
      ) : (
        !!snap.from && (
          <AppText variant="caption" color="textMuted">
            {t('from', { email: snap.from })}
          </AppText>
        )
      )}
      {waiting && clash.length > 0 && !snap.plan && (
        <View style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.amberTint }}>
          <AppText weight="bold" color="amberStrong">
            {t('clash', { time: new Intl.DateTimeFormat(tagOf(lang), { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(clash[0].start)) })}
          </AppText>
        </View>
      )}
      {stateLine && (
        <AppText weight="bold" color={status === 'sent' ? 'greenText' : status === 'failed' ? 'red' : 'textMuted'}>
          {stateLine}
        </AppText>
      )}
      {waiting && current && status === 'awaiting_permission' && grantUrl ? (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="caption" color="textSoft">
            {t('allowHint')}
          </AppText>
          <Button label={t('allow')} size="md" onPress={() => Linking.openURL(grantUrl).catch(() => {})} />
        </View>
      ) : (
        waiting &&
        current && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button label={t('sendAt', { time: clock(lang, startsAt) })} size="md" loading={busy === 'send'} disabled={!!busy || editing} onPress={() => op(snap.id, 'send')} />
            {!!snap.plan?.moved && !!snap.plan.asked_at && (
              <Button
                label={t('keepAsked', { time: clock(lang, snap.plan.asked_at) })}
                variant="outline"
                size="md"
                loading={busy === 'retime'}
                disabled={!!busy}
                onPress={() => op(snap.id, 'retime', { starts_at: snap.plan!.asked_at, keep: true })}
              />
            )}
            <Button label={t('edit')} variant="outline" size="md" disabled={!!busy} onPress={() => setEditing((x) => !x)} />
            <Button label={t('changeTime')} variant="outline" size="md" disabled={!!busy} onPress={() => setPicking((x) => !x)} />
            <Button label={t('notNow')} variant="outline" size="md" loading={busy === 'not_now'} disabled={!!busy} onPress={() => op(snap.id, 'not_now')} />
          </View>
        )
      )}
      {editing && waiting && current && (
        <EditPanel
          attendees={attendees}
          description={description}
          busy={busy === 'edit'}
          onSave={async (edit) => {
            const ok = await op(snap.id, 'edit', { edit });
            if (ok) setEditing(false);
          }}
        />
      )}
      {picking && waiting && current && (
        <View style={{ gap: spacing.xs }}>
          <AppText variant="caption" color="textMuted">
            {slots.length ? t('pickTime') : t('noFreeTimes')}
          </AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {slots.map((s) => (
              <Chip key={s} label={whenText(lang, s)} disabled={!!busy} onPress={() => op(snap.id, 'retime', { starts_at: s }).then(() => setPicking(false))} />
            ))}
          </View>
        </View>
      )}
      {!!error && (
        <AppText variant="caption" color="red">
          {error}
        </AppText>
      )}
    </View>
  );
}

/** «أنقل / ألغي «X»؟»: nothing changes before «إيه» */
function MeetingChangeCard({ parts, cardId }: { parts: MeetingParts; cardId: string }) {
  const c = parts.change!;
  const { busy, error, op, t } = useMeetingTap(cardId);
  const live = useMeetingRow(c.meeting_id).data;
  const [no, setNo] = useState(false);
  const settled = no || (!!live && (live.status !== 'sent' || (c.op === 'reschedule' && live.starts_at === c.starts_at)));
  if (settled) return null;
  return (
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <Button
          label={c.op === 'cancel' ? t('confirmCancel') : t('confirmMove')}
          size="md"
          loading={busy === c.op}
          disabled={!!busy}
          onPress={() => op(c.meeting_id, c.op, { starts_at: c.starts_at, confirmed: true })}
        />
        <Button label={t('no')} variant="outline" size="md" disabled={!!busy} onPress={() => setNo(true)} />
      </View>
      {!!error && (
        <AppText variant="caption" color="red">
          {error}
        </AppText>
      )}
    </View>
  );
}

/** the free times as chips (WhatsApp's «غيّر الوقت» answer, when it shows in the app too) */
function TimesCard({ meetingId, slots, cardId }: { meetingId: string; slots: string[]; cardId: string }) {
  const { busy, op, lang } = useMeetingTap(cardId);
  const live = useMeetingRow(meetingId).data;
  if (live && !['proposed', 'failed', 'awaiting_permission'].includes(live.status)) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
      {slots.map((s) => (
        <Chip key={s} label={whenText(lang, s)} disabled={!!busy} onPress={() => op(meetingId, 'retime', { starts_at: s })} />
      ))}
    </View>
  );
}

function ConnectCalendar() {
  const { t } = useScreenT(MEETING_NS);
  return (
    <TourTarget id="chat.calendar">
      <View style={{ gap: spacing.xs, padding: spacing.md, borderRadius: radius.card, backgroundColor: colors.primaryTint }}>
        <AppText variant="caption" color="textSoft">
          {t('connectHint')}
        </AppText>
        <Button label={t('connect')} size="md" onPress={() => router.push('/55-tool?tool=calendar' as Href)} />
      </View>
    </TourTarget>
  );
}

function Chip({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: sizes.touch,
        justifyContent: 'center',
        paddingHorizontal: spacing.md,
        borderRadius: radius.pill,
        borderWidth: 1,
        borderColor: colors.borderBlue,
        backgroundColor: pressed ? colors.primaryTint : colors.surface,
        opacity: disabled ? 0.6 : 1,
      })}
    >
      <AppText variant="small" weight="bold" color="primary">
        {label}
      </AppText>
    </Pressable>
  );
}

/** «عدّل» (owner, 5 Dec 2026): «✕ شيل» on each person, add a teammate by name or any typed email, change the description.
 *  «احفظ» changes the SAME card (the server re-checks who is free); nothing is sent */
function EditPanel({ attendees, description, busy, onSave }: { attendees: MeetingAttendee[]; description: string | null; busy: boolean; onSave: (e: MeetingEdit) => void }) {
  const { t } = useScreenT(MEETING_NS);
  const { lang } = useDirection();
  const [gone, setGone] = useState<string[]>([]);
  const [add, setAdd] = useState('');
  const [desc, setDesc] = useState(description ?? '');
  const field = { minHeight: sizes.touch, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, color: colors.text, textAlign: lang === 'ar' ? 'right' : 'left' } as const;
  const changed = gone.length > 0 || add.trim().length > 0 || desc.trim() !== (description ?? '').trim();
  return (
    <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}>
      <AppText weight="bold">{t('editTitle')}</AppText>
      {attendees.map((a) => {
        const off = gone.includes(a.email);
        return (
          <View key={a.email} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, opacity: off ? 0.5 : 1 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText weight="bold" style={{ textDecorationLine: off ? 'line-through' : 'none' }}>
                {a.full ?? a.name}
              </AppText>
              <AppText variant="caption" color="textMuted" style={{ writingDirection: 'ltr', textAlign: lang === 'ar' ? 'right' : 'left' }}>
                {a.email}
              </AppText>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => setGone((g) => (off ? g.filter((x) => x !== a.email) : [...g, a.email]))}
              style={{ minHeight: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.md }}
            >
              <View style={{ paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: off ? colors.chip : colors.amberTint }}>
                <AppText variant="small" weight="bold" color={off ? 'textSoft' : 'amberStrong'}>
                  {off ? t('keep') : t('remove')}
                </AppText>
              </View>
            </Pressable>
          </View>
        );
      })}
      <TextInput value={add} onChangeText={setAdd} placeholder={t('addPlaceholder')} placeholderTextColor={colors.textFaint} autoCapitalize="none" style={field} accessibilityLabel={t('addPlaceholder')} />
      <TextInput value={desc} onChangeText={setDesc} placeholder={t('descPlaceholder')} placeholderTextColor={colors.textFaint} multiline style={[field, { paddingVertical: spacing.sm }]} accessibilityLabel={t('descPlaceholder')} />
      <Button
        label={t('save')}
        size="md"
        loading={busy}
        disabled={busy || !changed}
        onPress={() =>
          onSave({
            remove: gone,
            add: add.split(/[،,\n]+/).map((x) => x.trim()).filter(Boolean),
            ...(desc.trim() !== (description ?? '').trim() ? { description: desc.trim() || null } : {}),
          })
        }
      />
    </View>
  );
}

/** «✓ 10:30 فاضي لك ولفيصل» + why it moved («10:00 عندك اجتماع ثاني» / «فيصل مشغول 10:00») + «ما أقدر أضمن سارة» */
function PlanBox({ plan, start }: { plan: MeetingPlan; start: string }) {
  const { t } = useScreenT(MEETING_NS);
  const { lang } = useDirection();
  const ar = lang === 'ar';
  const time = clock(lang, start);
  const clashes = plan.own_clash || plan.clash_names.length > 0;
  const forNames = (xs: string[]) => (ar ? xs.map((n) => `ل${n}`).join(' و') : names(xs, false));
  const head = clashes ? null : plan.free_names.length ? t('planFreeAnd', { time, names: forNames(plan.free_names) }) : t('planFree', { time });
  // each meeting in the way by its own start; «قريب» when it only comes within the 10 minutes (R1/R5)
  const own = (h: MeetingHit, warn: boolean) => t(warn ? (h.near ? 'planClashOwnNear' : 'planClashOwn') : h.near ? 'planOwnNear' : 'planOwn', { time: clock(lang, h.at) });
  const person = (h: MeetingHit & { name: string }, warn: boolean) =>
    t(warn ? (h.near ? 'planClashBusyNear' : 'planClashBusy') : h.near ? 'planBusyNear' : 'planBusy', { names: h.name, time: clock(lang, h.at) });
  const lines = [
    ...(plan.asked_at === null ? [t('planFirst')] : []),
    ...(plan.moved && plan.own ? [own(plan.own, false)] : []),
    ...(plan.moved ? (plan.busy ?? []).map((h) => person(h, false)) : []),
    ...(!plan.moved && plan.own_now ? [own(plan.own_now, true)] : []),
    ...(!plan.moved ? (plan.busy_now ?? []).map((h) => person(h, true)) : []),
    ...(plan.unseen.length ? [t('planUnseen', { names: names(plan.unseen, ar) })] : []),
  ];
  if (!head && !lines.length) return null;
  return (
    <View style={{ gap: 2, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: clashes ? colors.gold : colors.greenLight, backgroundColor: clashes ? colors.amberTint : colors.greenTint }}>
      {!!head && (
        <AppText weight="bold" color="greenText">
          {head}
        </AppText>
      )}
      {lines.map((l) => (
        <AppText key={l} variant="caption" color={clashes ? 'amberStrong' : 'textSoft'}>
          {l}
        </AppText>
      ))}
    </View>
  );
}

/** «10:00 عندك اجتماع ثاني. أرسلها كذا؟»: «أرسلها 10:00» sends as is, «اختر وقت فاضي» moves it to the nearest free time */
function ConfirmCard({ c, cardId }: { c: MeetingConfirm; cardId: string }) {
  const { busy, error, op, t, lang } = useMeetingTap(cardId);
  const live = useMeetingRow(c.meeting_id).data;
  const settled = !!live && (!['proposed', 'failed', 'awaiting_permission'].includes(live.status) || Date.parse(live.starts_at) !== Date.parse(c.at));
  if (settled) return null;
  return (
    <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.card, borderWidth: 1.5, borderColor: colors.gold, backgroundColor: colors.surface }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <Button label={t('pickFree')} size="md" loading={busy === 'free'} disabled={!!busy} onPress={() => op(c.meeting_id, 'free')} />
        <Button
          label={t('confirmSend', { time: clock(lang, c.at) })}
          variant="outline"
          size="md"
          loading={busy === 'send'}
          disabled={!!busy}
          onPress={() => op(c.meeting_id, 'send', { confirmed: true, starts_at: c.at })}
        />
      </View>
      {!!error && (
        <AppText variant="caption" color="red">
          {error}
        </AppText>
      )}
    </View>
  );
}
