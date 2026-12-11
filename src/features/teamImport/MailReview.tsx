// People found in your mail, as short rows with a tick (owner, 11 Dec: "45 big cards one by one", "Do all fixes … in the
// best ux"; mockup https://claude.ai/artifact/8rP3yWoUy3WTGf2BsTNMCQ, board 1). Tap a row to tick it; «✓ علّم الكل» ticks
// everyone from your company at once. A row that needs an answer asks it when ticked: «هذا نفس …؟» for an address that
// spells a teammate's name, and "what's their email or mobile?" for someone found only by name (owner, 11 Dec: Sherouk
// was added with no email and nobody could reach her). People outside your company's email domain sit apart and are
// only added when ticked. Nobody is added, or remembered as "No", without a tap (owner, 8 Nov).
import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { Check, Pencil } from 'lucide-react-native';
import { AppText, Button, Card, Chip, TextField } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useScreenT } from '@/lib/i18n/register';
import { saudiPhone } from '@/features/invite/api';
import type { DraftPerson } from './api';
import { TEAM_IMPORT_NS } from './strings';

type Boss = { id: string; name: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** an email or a mobile, as typed */
export function contactOf(raw: string): { email: string } | { phone: string } | null {
  const s = raw.trim();
  if (EMAIL.test(s)) return { email: s.toLowerCase() };
  const digits = s.replace(/[^\d٠-٩+]/g, '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  return digits.replace(/\D/g, '').length >= 9 ? { phone: saudiPhone(digits) } : null;
}
/** found only by name, nothing to reach them with */
export const noContact = (p: DraftPerson) => !p.email && !p.phone;

export function MailReview({
  people,
  team,
  meName,
  directory,
  onChange,
}: {
  people: DraftPerson[];
  /** who they may be under: you and your branch (admins: everyone) */
  team: Boss[];
  meName: string;
  /** the company directory's state for this draft: 'no_scope' asks for a fresh Google sign-in */
  directory?: 'ok' | 'no_scope' | 'none' | 'failed' | 'off';
  onChange: (ref: string, patch: Partial<DraftPerson>) => void;
}) {
  const { t } = useScreenT(TEAM_IMPORT_NS);
  const [picking, setPicking] = useState<DraftPerson | null>(null);
  const [same, setSame] = useState<DraftPerson | null>(null);
  const [contact, setContact] = useState<DraftPerson | null>(null);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState<string | null>(null);

  const inside = people.filter((p) => !p.outside);
  const outside = people.filter((p) => p.outside);
  const bossName = (p: DraftPerson) => (p.manager_id ? (team.find((b) => b.id === p.manager_id)?.name ?? '…') : meName);
  // «علّم الكل»: everyone from your company who needs no answer first
  const plain = inside.filter((p) => !p.maybe?.length && !noContact(p));
  const allTicked = plain.length > 0 && plain.every((p) => p.decided === 'yes');
  const tickAll = () => {
    for (const p of plain) if (allTicked ? p.decided === 'yes' : p.decided !== 'yes') onChange(p.ref, { decided: allTicked ? undefined : 'yes' });
  };
  const askDirectory = directory === 'no_scope' && people.some((p) => !p.outside && noContact(p));

  // every add goes through here: someone Muntej can't reach is asked for an email or mobile first (owner, 11 Dec)
  const add = (p: DraftPerson, patch: Partial<DraftPerson> = {}) => {
    const q = { ...p, ...patch };
    if (noContact(q)) {
      setTyped('');
      setTypedError(null);
      return setContact(q);
    }
    onChange(p.ref, { ...patch, decided: 'yes' });
  };
  const tap = (p: DraftPerson) => {
    if (p.decided) return onChange(p.ref, { decided: undefined, is_new: p.maybe?.length ? undefined : p.is_new });
    if (p.maybe?.length && !p.is_new) return setSame(p);
    add(p);
  };

  const row = (p: DraftPerson, last: boolean) => {
    const on = p.decided === 'yes';
    const asks = !p.decided && ((p.maybe?.length && !p.is_new) || noContact(p));
    const sub =
      p.decided === 'same'
        ? t('mailSameDone', { name: p.maybe?.[0]?.name ?? '' })
        : p.decided === 'no'
          ? t('mailNotWanted')
          : p.maybe?.length && !p.is_new
            ? t('mailSameQ', { name: p.maybe[0].name })
            : noContact(p)
              ? t('mailNoEmail')
              : (p.email ?? p.phone ?? '');
    return (
      <View key={p.ref} style={{ flexDirection: 'row', alignItems: 'center', borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.border, minHeight: 60 }}>
        <Pressable
          onPress={() => tap(p)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: on }}
          aria-checked={on}
          accessibilityLabel={`${p.full_name}. ${sub}`}
          style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, paddingStart: spacing.md, opacity: pressed ? 0.8 : p.decided && !on ? 0.55 : 1 })}
        >
          <View
            style={{
              width: 26,
              height: 26,
              borderRadius: 8,
              borderWidth: 2,
              borderColor: on ? colors.primary : colors.textFaint,
              backgroundColor: on ? colors.primary : colors.surface,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {on && <Check color={colors.onDark} size={16} strokeWidth={3} />}
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <AppText weight="bold" numberOfLines={1}>
              {p.full_name}
            </AppText>
            <AppText variant="caption" color={asks ? 'amberText' : 'textMuted'} numberOfLines={2}>
              {sub}
            </AppText>
          </View>
        </Pressable>
        {/* who they'll be under (only for someone being added) */}
        {on && (
          <Pressable
            onPress={() => setPicking(p)}
            accessibilityRole="button"
            accessibilityLabel={`${t('mailPickBoss')} ${bossName(p)}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: sizes.touch, paddingHorizontal: spacing.md, maxWidth: 140 }}
          >
            <AppText variant="caption" weight="bold" color="primary" numberOfLines={1} style={{ flexShrink: 1 }}>
              {bossName(p)}
            </AppText>
            <Pencil color={colors.primary} size={12} strokeWidth={2.2} />
          </Pressable>
        )}
      </View>
    );
  };

  const list = (ps: DraftPerson[]) => (
    <Card style={{ padding: 0, gap: 0, overflow: 'hidden' }}>{ps.map((p, i) => row(p, i === ps.length - 1))}</Card>
  );

  const saveContact = (withLink: boolean) => {
    if (!contact) return;
    // (is_new: a «لا، شخص ثاني» that led here)
    if (withLink) {
      onChange(contact.ref, { decided: 'yes', is_new: contact.is_new });
      return setContact(null);
    }
    const c = contactOf(typed);
    if (!c) return setTypedError(t('mailContactBad'));
    onChange(contact.ref, { ...c, decided: 'yes', is_new: contact.is_new, unsure: contact.unsure.filter((u) => u !== 'email') });
    setContact(null);
  };

  const sheet = (open: boolean, onClose: () => void, body: ReactNode) => (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      {/* the keyboard never covers the email / mobile field or its button (R65) */}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' }}>
          <Pressable style={{ backgroundColor: colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: spacing.screen, gap: spacing.md, maxHeight: '80%' }}>
            {body}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );

  return (
    <View style={{ gap: spacing.sm }}>
      {askDirectory && (
        <Card tone="amber" style={{ gap: spacing.sm }}>
          <AppText variant="small" color="textSoft">
            {t('mailReconnect')}
          </AppText>
          <Button label={t('mailReconnectBtn')} variant="outline" size="md" onPress={() => router.push('/12-sources' as Href)} />
        </Card>
      )}
      {!!inside.length && (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
          <AppText weight="bold" style={{ flex: 1 }}>
            {t('mailInside')}
          </AppText>
          {plain.length > 1 && <Chip label={allTicked ? t('mailUntickAll') : t('mailTickAll')} tone="primary" selected={allTicked} onPress={tickAll} />}
        </View>
      )}
      {!!inside.length && list(inside)}
      {!!outside.length && (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}>
          <AppText weight="bold">{t('mailOutside')}</AppText>
          <Chip label={t('mailOutsideNote')} tone="amber" />
        </View>
      )}
      {!!outside.length && list(outside)}

      {/* who they'll be under: you or someone in your branch */}
      {sheet(
        !!picking,
        () => setPicking(null),
        <>
          <AppText weight="bold">{t('mailPickBoss')}</AppText>
          <ScrollView contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingBottom: spacing.lg }}>
            <Chip
              label={meName}
              selected={!picking?.manager_id}
              onPress={() => {
                if (picking) onChange(picking.ref, { manager_id: null, manager_ref: null });
                setPicking(null);
              }}
            />
            {team
              .filter((b) => !picking?.maybe?.some((m) => m.id === b.id))
              .map((b) => (
                <Chip
                  key={b.id}
                  label={b.name}
                  selected={picking?.manager_id === b.id}
                  onPress={() => {
                    if (picking) onChange(picking.ref, { manager_id: b.id, manager_ref: null });
                    setPicking(null);
                  }}
                />
              ))}
          </ScrollView>
        </>,
      )}

      {/* «هذا نفس …؟» */}
      {sheet(
        !!same,
        () => setSame(null),
        <>
          <AppText weight="bold" style={{ fontSize: 17 }}>
            {same?.maybe?.[0] ? t('mailSameQ', { name: same.maybe[0].name }) : ''}
          </AppText>
          <AppText variant="small" color="textMuted">
            {same?.full_name} · {same?.email}
          </AppText>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Pressable
              onPress={() => {
                if (same) onChange(same.ref, { decided: 'same' });
                setSame(null);
              }}
              accessibilityRole="button"
              style={({ pressed }) => ({ flex: 1, minHeight: sizes.touch + 4, borderRadius: radius.pill, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.85 : 1 })}
            >
              <AppText weight="bold" color="onDark">
                {t('mailSameYes')}
              </AppText>
            </Pressable>
            <Pressable
              onPress={() => {
                const p = same;
                setSame(null);
                if (p) add(p, { is_new: true });
              }}
              accessibilityRole="button"
              style={({ pressed }) => ({ flex: 1, minHeight: sizes.touch + 4, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.borderBlue, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.85 : 1 })}
            >
              <AppText weight="bold" color="textSoft">
                {t('mailSameNo')}
              </AppText>
            </Pressable>
          </View>
          <AppText variant="caption" color="textMuted">
            {t('mailSameNote')}
          </AppText>
        </>,
      )}

      {/* no email or mobile: ask before adding (owner, 11 Dec) */}
      {sheet(
        !!contact,
        () => setContact(null),
        <>
          <AppText weight="bold" style={{ fontSize: 17 }}>
            {contact ? t('mailContactQ', { name: contact.full_name }) : ''}
          </AppText>
          <AppText variant="small" color="amberText">
            {t('mailContactWhy')}
          </AppText>
          <TextField
            label={t('mailContactPh')}
            value={typed}
            onChangeText={(v) => {
              setTyped(v);
              setTypedError(null);
            }}
            ltr
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            error={typedError ?? undefined}
            onSubmitEditing={() => saveContact(false)}
          />
          <Button label={t('mailContactAdd')} onPress={() => saveContact(false)} disabled={!typed.trim()} />
          <Button label={t('mailContactLink')} variant="ghost" size="md" onPress={() => saveContact(true)} />
        </>,
      )}
    </View>
  );
}
