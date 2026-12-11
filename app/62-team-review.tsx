// Screen 62 · Review your team — no mockup. The draft from Build your team (team_drafts) as a tree: who reports to
// whom, people Muntej already has (matched by email / phone / name), anything the reader wasn't sure of in yellow.
// Tap a person to fix them (name, title, mobile, email, manager, leads a team, leave out); Confirm creates everyone
// once, managers first, as you (team-import apply → upsert_person). Then: invite by email (WhatsApp invites come next).
import { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react-native';
import { AppText, Button, Card, Chip, IconButton, TimedProgress } from '@/components/ui';
import { colors, radius, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { formatNumber } from '@/features/home/value';
import { useOrg, displayName } from '@/features/org/model';
import { sendInvites } from '@/features/invite/api';
import { TeamTree } from '@/features/teamImport/TeamTree';
import { MailReview } from '@/features/teamImport/MailReview';
import { useMyProfile } from '@/lib/api/hooks';
import { applyDraft, draftDirectory, draftPhoto, saveDraft, undecided, useDraft, type ApplyResult, type DraftPerson } from '@/features/teamImport/api';
import { TEAM_IMPORT_NS } from '@/features/teamImport/strings';
import { errorText } from '@/lib/errors';

export default function TeamReviewScreen() {
  const { t } = useScreenT(TEAM_IMPORT_NS);
  const { isRTL, lang } = useDirection();
  const { id, error: back_error } = useLocalSearchParams<{ id?: string; error?: string }>();
  const draft = useDraft(id);
  const org = useOrg();
  const me = useMyProfile();
  const qc = useQueryClient();
  const [people, setPeople] = useState<DraftPerson[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [invited, setInvited] = useState<number | null>(null);
  const [bigPhoto, setBigPhoto] = useState(false);
  const [inviting, setInviting] = useState(false);
  const photo = draftPhoto(id);
  const n = (x: number) => formatNumber(x, lang);
  const back = () => (router.canGoBack() ? router.back() : router.replace('/61-build-team' as Href));

  useEffect(() => {
    if (draft.data && !people) setPeople(draft.data.people);
  }, [draft.data, people]);
  // keep edits on the server a moment after each change
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const update = (ref: string, patch: Partial<DraftPerson>) =>
    setPeople((ps) => {
      const next = (ps ?? []).map((p) => (p.ref === ref ? { ...p, ...patch, unsure: patch.unsure ?? p.unsure.filter((u) => !(u in patch) && !(u === 'manager' && ('manager_ref' in patch || 'manager_id' in patch))) } : p));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => id && saveDraft(id, next), 800);
      return next;
    });

  const existingName = (pid: string | null) => {
    const p = (org.data ?? []).find((x) => x.id === pid);
    return p ? displayName(p, lang) : null;
  };


  // the directory sign-in came back without a draft
  if (!id && back_error)
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, padding: spacing.screen, gap: spacing.lg, justifyContent: 'center' }}>
        <AppText variant="titleLg">{t('dirFailed')}</AppText>
        {back_error === 'needs_admin' && <AppText color="textSoft">{t('dirNeedsAdmin')}</AppText>}
        <Button label={t('back')} onPress={() => router.replace('/61-build-team' as Href)} />
      </SafeAreaView>
    );

  if (draft.data?.status === 'applied' && !result)
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, padding: spacing.screen, gap: spacing.lg }}>
        <AppText variant="titleLg">{t('already')}</AppText>
        <Button label={t('seeTeam')} onPress={() => router.replace('/39-team' as Href)} />
      </SafeAreaView>
    );

  const list = people ?? [];
  // from your mail: Add / No on each person (owner, 8 Nov); only an Add is added, only a No is remembered
  const isMail = draft.data?.source === 'mail';
  const mailYes = list.filter((p) => p.decided === 'yes').length;
  const mailLeft = list.filter((p) => !p.decided).length;
  // «نفس …» is remembered like a No: never suggested again (owner, 11 Dec)
  const forServer = isMail
    ? list.map((p) => (p.decided === 'yes' ? { ...p, skip: false, pending: false } : p.decided === 'no' || p.decided === 'same' ? { ...p, skip: true, pending: false } : { ...p, skip: true, pending: true }))
    : list;
  // who they may be under (owner, 11 Dec: the picker offered the whole company, even the person themselves): you and
  // your branch, admins everyone; never someone deleted
  const meRow = (org.data ?? []).find((p) => p.id === me.data?.id);
  const isAdmin = meRow?.role === 'admin' || meRow?.role === 'super_admin';
  const inBranch = (id: string) => {
    for (let p = (org.data ?? []).find((x) => x.id === id), hops = 0; p && hops < 30; p = (org.data ?? []).find((x) => x.id === p!.manager_id), hops++)
      if (p.manager_id === me.data?.id) return true;
    return false;
  };
  const bosses = (org.data ?? [])
    .filter((p) => p.id !== me.data?.id && p.status !== 'deleted' && (isAdmin || inBranch(p.id)))
    .map((p) => ({ id: p.id, name: displayName(p, lang) }));
  const restNo = () => {
    for (const p of list) if (!p.decided && !p.outside) update(p.ref, { decided: 'no' });
  };
  const kept = forServer.filter((p) => !p.skip);
  const managers = kept.filter((p) => p.role === 'manager').length;
  const unsure = kept.filter((p) => p.unsure.length).length;
  const exists = kept.filter((p) => p.existing_id).length;
  // owner, 1 Nov: look for the person first; someone new is added only when the manager says so
  const asks = kept.filter(undecided).length;
  const fresh = kept.filter((p) => !p.existing_id && !undecided(p)).length;

  const confirm = async () => {
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      const r = await applyDraft(id, forServer);
      setResult(r);
      // Home's "people in your mail" card counts again
      void qc.invalidateQueries({ queryKey: ['mailPeople'] });
      // from your mail: the people you added are invited right away (owner, 8 Nov: "send invitation after adding")
      if (isMail) await inviteAll(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const inviteAll = async (done: ApplyResult | null = result) => {
    const result = done;
    if (!result) return;
    setBusy(true);
    // WhatsApp (a one-time join link) when there's a mobile, email otherwise
    setInviting(true);
    const ids = forServer.filter((p) => result.ids[p.ref] && !p.existing_id && !p.skip && (p.phone || p.email)).map((p) => result.ids[p.ref]);
    const res = await sendInvites(ids, 'auto').catch(() => []);
    setInvited(res.filter((r) => r.whatsapp === 'sent' || r.email === 'invited' || r.app).length);
    setInviting(false);
    setBusy(false);
  };

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: spacing.screen, gap: spacing.md, paddingBottom: isMail ? 220 : 120 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          <IconButton label={t('back')} onPress={back}>
            <ChevronLeft color={colors.text} size={22} strokeWidth={2} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />
          </IconButton>
          <AppText variant="titleLg" numberOfLines={1} style={{ flex: 1 }}>
            {result ? t('resTitle') : t('rTitle')}
          </AppText>
        </View>

        {result ? (
          <Card style={{ gap: spacing.md }}>
            <AppText weight="bold">{t('resLine', { created: n(result.created), updated: n(result.updated) })}</AppText>
            {!!result.failed.length && (
              <View style={{ gap: 4 }}>
                <AppText variant="small" color="red" weight="bold">
                  {t('resFailed')}
                </AppText>
                {result.failed.map((f) => (
                  <AppText key={f.ref} variant="caption" color="textSoft">
                    • {f.name}: {f.error}
                  </AppText>
                ))}
              </View>
            )}
            <TimedProgress active={inviting} expectedMs={Math.max(4000, list.length * 1500)} stages={[t('p_invite'), t('p_almost')]} />
            {invited === null ? (
              forServer.some((p) => !p.existing_id && (p.phone || p.email) && !p.skip) && <Button label={t('inviteEmail')} onPress={() => void inviteAll()} loading={busy} />
            ) : (
              <AppText color="greenText" weight="semibold">
                {t('invited', { n: n(invited), count: invited })}
              </AppText>
            )}
            {forServer.some((p) => result.ids[p.ref] && !p.existing_id && !p.skip && !p.phone && !p.email) && (
              <AppText variant="small" color="amberText">
                {t('resNoContact', { n: n(forServer.filter((p) => result.ids[p.ref] && !p.existing_id && !p.skip && !p.phone && !p.email).length) })}
              </AppText>
            )}
            <Button label={t('seeTeam')} variant="outline" onPress={() => router.replace('/39-team' as Href)} />
          </Card>
        ) : (
          <>
            <AppText color="textMuted">
              {isMail
                ? t('mailCounts', { inside: n(list.filter((p) => !p.outside).length), outside: n(list.filter((p) => p.outside).length), done: n(list.length - mailLeft) })
                : t('rSub', { n: n(kept.length), count: kept.length })}
            </AppText>
            {/* the photo it was read from: check the names side by side */}
            {!!photo && (
              <Pressable onPress={() => setBigPhoto(true)} accessibilityRole="imagebutton" accessibilityLabel={t('photoHint')} style={{ gap: 4 }}>
                <Image source={{ uri: photo }} resizeMode="cover" style={{ width: '100%', height: 160, borderRadius: radius.md, backgroundColor: colors.surfaceMuted }} />
                <AppText variant="caption" color="textMuted">
                  {t('photoHint')}
                </AppText>
              </Pressable>
            )}
            {!isMail && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              <Chip label={t('managers', { n: n(managers), count: managers })} tone="primary" />
              {!!unsure && <Chip label={t('unsureN', { n: n(unsure), count: unsure })} tone="amber" />}
              {!!exists && <Chip label={t('existsN', { n: n(exists), count: exists })} tone="green" />}
              {!!fresh && <Chip label={t('newN', { n: n(fresh) })} tone="purple" />}
            </View>}
            {!!error && (
              <AppText variant="small" color="red">
                {error}
              </AppText>
            )}
            {isMail ? (
              <MailReview people={list} team={bosses} meName={t('mailYou')} directory={draftDirectory(draft.data)} onChange={update} />
            ) : (
              <Card style={{ paddingVertical: spacing.sm, gap: 0 }}>
                <TeamTree
                  people={list}
                  team={(org.data ?? []).map((p) => ({ id: p.id, name: displayName(p, lang) }))}
                  existingName={existingName}
                  onChange={update}
                />
              </Card>
            )}
          </>
        )}
      </ScrollView>

      {!result && (isMail ? list.length > 0 : !!kept.length) && (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: spacing.screen, gap: spacing.sm, backgroundColor: colors.bg }}>
          <TimedProgress active={busy} expectedMs={Math.max(4000, kept.length * 1200)} stages={[t('p_add'), t('p_link'), t('p_almost')]} />
          <Button
            label={
              busy
                ? t('saving')
                : isMail
                  ? mailYes
                    ? t('mailAddN', { n: n(mailYes) })
                    : mailLeft < list.length
                      ? t('mailSave')
                      : t('mailTickFirst')
                  : asks
                    ? t('askFirst', { n: n(asks) })
                    : t('confirmN', { n: n(kept.length), count: kept.length })
            }
            onPress={confirm}
            loading={busy}
            disabled={isMail ? mailLeft === list.length : !!asks}
          />
          {/* the ones not ticked: a clear No in one tap, or they come back next time (owner, 11 Dec) */}
          {isMail && !busy && mailYes > 0 && list.some((p) => !p.decided && !p.outside) && (
            <Button label={t('mailRestNo', { n: n(list.filter((p) => !p.decided && !p.outside).length) })} variant="ghost" size="md" onPress={restNo} />
          )}
          {isMail && !busy && mailYes > 0 && mailLeft > 0 && (
            <AppText variant="caption" color="textMuted" style={{ textAlign: 'center' }}>
              {t('mailRestLater')}
            </AppText>
          )}
        </View>
      )}

      {/* the photo, big */}
      <Modal visible={bigPhoto && !!photo} transparent animationType="fade" onRequestClose={() => setBigPhoto(false)}>
        <Pressable onPress={() => setBigPhoto(false)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', justifyContent: 'center' }} accessibilityLabel={t('done')}>
          {!!photo && <Image source={{ uri: photo }} resizeMode="contain" style={{ width: '100%', height: '90%' }} />}
        </Pressable>
      </Modal>

    </SafeAreaView>
  );
}

