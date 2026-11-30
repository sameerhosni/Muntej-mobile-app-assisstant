// A list or card that couldn't load says so, with one tap to try again (owner, 30 Nov 2026: "reliable with no need
// for human interaction"). Before this, a failed load showed «ما عندك شي مفتوح» as if all was clear.
import { Pressable, View } from 'react-native';
import { RefreshCw } from 'lucide-react-native';
import { AppText } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { registerStrings, useScreenT } from '@/lib/i18n/register';

const NS = registerStrings('loadFailed', {
  en: { text: 'I couldn’t load this. Try again', offline: 'I couldn’t load this. Check your internet', retry: 'Try again' },
  ar: { text: 'ما قدرت أجيبها. جرّب مرة ثانية', offline: 'ما قدرت أجيبها. تأكد من النت', retry: 'حاول مرة ثانية' },
});

/** a request that never reached the server (the same test as NetBar) */
export const isOffline = (e: unknown) =>
  /FunctionsFetchError/.test(String((e as { name?: unknown } | null)?.name ?? '')) ||
  /failed to fetch|network request failed|load failed|networkerror/i.test(String((e as { message?: unknown } | null)?.message ?? ''));

export function LoadFailed({ onRetry, text, error }: { onRetry: () => void; text?: string; error?: unknown }) {
  const { t } = useScreenT(NS);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.amberTint }}>
      <AppText weight="semibold" color="amberStrong" style={{ flex: 1 }}>
        {text ?? t(isOffline(error) ? 'offline' : 'text')}
      </AppText>
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={t('retry')}
        style={({ pressed }) => ({
          minHeight: sizes.touch,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          paddingHorizontal: spacing.lg,
          borderRadius: radius.pill,
          backgroundColor: colors.surface,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <RefreshCw color={colors.amberStrong} size={16} strokeWidth={2.2} />
        <AppText weight="bold" color="amberStrong">
          {t('retry')}
        </AppText>
      </Pressable>
    </View>
  );
}
