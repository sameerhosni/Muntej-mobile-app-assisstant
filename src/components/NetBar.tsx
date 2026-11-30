// A thin bar when Muntej can't reach the internet (owner, 30 Nov 2026): any request that fails for the network turns it
// on, the next one that works turns it off. No native module needed (works in today's builds through an update).
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui';
import { colors, spacing } from '@/theme/tokens';
import { registerStrings, useScreenT } from '@/lib/i18n/register';
/** only a request that never reached the server (not a slow or failing one, e.g. a database timeout) */
const offline = (e: unknown) => {
  const name = String((e as { name?: unknown } | null)?.name ?? '');
  const msg = String((e as { message?: unknown } | null)?.message ?? '');
  return /FunctionsFetchError/.test(name) || /failed to fetch|network request failed|load failed|networkerror/i.test(msg);
};

const NS = registerStrings('netBar', {
  en: { off: 'No internet: what you see may be old. I’ll update it when you’re back' },
  ar: { off: 'النت مقطوع: اللي تشوفه ممكن يكون قديم، وأحدّثه أول ما يرجع' },
});

export function NetBar() {
  const { t } = useScreenT(NS);
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const [off, setOff] = useState(false);
  useEffect(
    () =>
      qc.getQueryCache().subscribe((ev) => {
        if (ev.type !== 'updated') return;
        const st = ev.query.state;
        if (ev.action.type === 'error' && offline(st.error)) setOff(true);
        else if (ev.action.type === 'success') setOff(false);
      }),
    [qc],
  );
  if (!off) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={{ position: 'absolute', top: insets.top, left: 0, right: 0, paddingVertical: 6, paddingHorizontal: spacing.lg, backgroundColor: colors.amberStrong, zIndex: 50 }}
    >
      <AppText variant="small" weight="bold" color="onDark" align="center">
        {t('off')}
      </AppText>
    </View>
  );
}
