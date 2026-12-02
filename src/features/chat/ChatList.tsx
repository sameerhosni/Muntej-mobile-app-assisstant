// «محادثاتي» (owner, 2 Dec 2026, option A): the chats, newest first, one tap to open; a new one on top. Opened from the
// chat's title. A chat whose last reply is a card not answered yet says so.
import { ActivityIndicator, Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Plus } from 'lucide-react-native';
import { AppText } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { intlTag } from '@/lib/i18n/locale';
import { useScreenT } from '@/lib/i18n/register';
import { dayKey, type ChatRow } from './chats';
import { NS } from './strings';

type Props = {
  open: boolean;
  onClose: () => void;
  rows: ChatRow[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  currentId: string | null;
  titleOf: (c: ChatRow) => string;
  onPick: (id: string) => void;
  onNew: () => void;
};

export function ChatList({ open, onClose, rows, loading, error, onRetry, currentId, titleOf, onPick, onNew }: Props) {
  const { t } = useScreenT(NS);
  const { lang, isRTL } = useDirection();
  const insets = useSafeAreaInsets();
  const today = dayKey(Date.now());
  const yesterday = dayKey(Date.now() - 86_400_000);
  const groupOf = (iso: string) => (dayKey(Date.parse(iso)) === today ? 'today' : dayKey(Date.parse(iso)) === yesterday ? 'yesterday' : 'before');
  const tag = intlTag(lang, 'ar-SA-u-ca-gregory-nu-latn', 'en-GB');
  const when = (iso: string) =>
    new Intl.DateTimeFormat(tag, groupOf(iso) === 'before' ? { day: 'numeric', month: 'short' } : { hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable onPress={onClose} accessibilityLabel={t('close')} style={{ flex: 1, backgroundColor: 'rgba(11,27,63,0.35)', justifyContent: 'flex-end' }}>
        <Pressable
          style={{
            backgroundColor: colors.surface,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            padding: spacing.screen,
            paddingBottom: insets.bottom + spacing.lg,
            gap: spacing.md,
            maxHeight: '78%',
            // a web modal opens outside the page's own direction
            direction: isRTL ? 'rtl' : 'ltr',
          }}
        >
          <AppText variant="section" weight="bold" accessibilityRole="header">
            {t('myChats')}
          </AppText>
          <Pressable
            onPress={onNew}
            accessibilityRole="button"
            style={({ pressed }) => ({
              minHeight: sizes.touch + 6,
              borderRadius: radius.pill,
              backgroundColor: colors.primary,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: spacing.sm,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Plus color={colors.onDark} size={18} strokeWidth={2.4} />
            <AppText weight="bold" color="onDark">
              {t('newChat')}
            </AppText>
          </Pressable>
          {loading && <ActivityIndicator color={colors.primary} />}
          {error && (
            <Pressable onPress={onRetry} accessibilityRole="button" style={{ minHeight: sizes.touch, justifyContent: 'center' }}>
              <AppText color="red" weight="semibold" align="center">
                {`${t('chatsFailed')} ${t('retry')}`}
              </AppText>
            </Pressable>
          )}
          {!loading && !error && rows.length === 0 && (
            <AppText color="textMuted" align="center">
              {t('noChats')}
            </AppText>
          )}
          <ScrollView>
            {rows.map((c, i) => {
              const g = groupOf(c.last_at);
              return (
                <View key={c.id}>
                  {(i === 0 || groupOf(rows[i - 1].last_at) !== g) && (
                    <AppText variant="caption" weight="bold" color="textMuted" style={{ paddingTop: spacing.md }}>
                      {t(`d_${g}`)}
                    </AppText>
                  )}
                  <Pressable
                    onPress={() => onPick(c.id)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: c.id === currentId }}
                    style={({ pressed }) => ({
                      minHeight: sizes.touch + 4,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.sm,
                      borderBottomWidth: 1,
                      borderBottomColor: colors.border,
                      backgroundColor: pressed ? colors.primaryTint : 'transparent',
                    })}
                  >
                    <AppText weight="semibold" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
                      {titleOf(c)}
                    </AppText>
                    {c.waiting && (
                      <View style={{ backgroundColor: colors.amberTint, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 }}>
                        <AppText variant="caption" weight="bold" color="amberText">
                          {t('waitingYou')}
                        </AppText>
                      </View>
                    )}
                    <AppText variant="caption" color="textMuted">
                      {when(c.last_at)}
                    </AppText>
                    {c.id === currentId && <Check color={colors.primary} size={16} strokeWidth={2.6} />}
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
