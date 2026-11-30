// On Home when this phone's notifications are off (owner, 30 Nov 2026: "reliable with no need for human interaction"):
// «التنبيهات مقفلة، بتفوتك مهامك · شغّلها» opens the phone's settings; with no WhatsApp linked either, a second tap
// links it. Before this, "off" showed only deep in Settings, so people missed their tasks without knowing why.
import { Linking, Pressable, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { BellOff } from 'lucide-react-native';
import { AppText } from '@/components/ui';
import { colors, radius, sizes, spacing } from '@/theme/tokens';
import { registerStrings, useScreenT } from '@/lib/i18n/register';
import { useMyProfile } from '@/lib/api';
import { usePushStatus } from './push';

const NS = registerStrings('pushOff', {
  en: { text: 'Notifications are off: you’ll miss your tasks', textWa: 'Notifications are off: your tasks reach you on WhatsApp only', on: 'Turn on', wa: 'Or link WhatsApp' },
  ar: { text: 'التنبيهات مقفلة: بتفوتك مهامك', textWa: 'التنبيهات مقفلة: مهامك توصلك على الواتساب بس', on: 'شغّلها', wa: 'أو اربط واتساب' },
});

export function PushOffLine() {
  const { t } = useScreenT(NS);
  const push = usePushStatus();
  const me = useMyProfile();
  if (push !== 'denied') return null;
  const noWa = !(me.data as { whatsapp_connected?: boolean } | undefined)?.whatsapp_connected;
  return (
    <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.card, backgroundColor: colors.amberTint, borderWidth: 1.5, borderColor: colors.gold }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <BellOff color={colors.amberStrong} size={20} strokeWidth={2.2} />
        <AppText weight="bold" color="amberStrong" style={{ flex: 1 }}>
          {t(noWa ? 'text' : 'textWa')}
        </AppText>
        <Pressable
          onPress={() => void Linking.openSettings()}
          accessibilityRole="button"
          style={({ pressed }) => ({ minHeight: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: radius.pill, backgroundColor: colors.amberStrong, opacity: pressed ? 0.85 : 1 })}
        >
          <AppText weight="bold" color="onDark">
            {t('on')}
          </AppText>
        </Pressable>
      </View>
      {noWa && (
        <Pressable onPress={() => router.push('/settings' as Href)} accessibilityRole="link" style={{ minHeight: sizes.touch, justifyContent: 'center' }}>
          <AppText weight="bold" color="primary">
            {t('wa')}
          </AppText>
        </Pressable>
      )}
    </View>
  );
}
