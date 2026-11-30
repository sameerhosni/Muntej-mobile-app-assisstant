// «ابدأ من هنا» — one card on Home with ONE next step (owner, 30 Nov 2026: "simple, easy, understood… with no need for
// human interaction"; consultant item 2). It replaces four layers a new person saw at once: the setup card that opened
// the setup chat by itself, the 3-step tour, the journey card and its separate step list. The order is the value order
// agreed in the journey design: your company → your first task → your team → a task for a teammate → Saree3 follows up
// → done without chasing → the morning summary → the team runs on its own. Employees: their setup, then E1–E3.
// Each step ticks by itself from real data (setup.ts, the value ladder); «بعدين» hides it until the app opens again;
// once everything is done the card becomes «اكتشف منتج» (DiscoverCard), as before.
import { useState } from 'react';
import { View } from 'react-native';
import { router, type Href } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { AppText, Button, ProgressBar } from '@/components/ui';
import { colors, radius, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { registerStrings, useScreenT } from '@/lib/i18n/register';
import { Munti } from '@/features/munti/Munti';
import { track } from '@/lib/analytics';
import { formatNumber } from '@/features/home/value';
import { useLadder } from '@/features/ladder/api';
import { DiscoverCard } from '@/features/ladder/Journey';
import { EMPLOYEE_RUNGS, MANAGER_RUNGS, NEXT } from '@/features/ladder/rungs';
import { markOnboarding } from './api';
import { useSetup } from './setup';

const CHAT = '/63-setup-chat' as Href;
// «بعدين»: hidden until the app opens again
let laterThisOpen = false;

const en = {
  head: 'Start here',
  step: 'Step {{n}} of {{total}}',
  go: 'Start',
  later: 'Later',
  t_company: 'Your company’s name',
  w_company: 'So I can set up your team’s space',
  t_task: 'Your first task',
  w_task: 'Say it or type it. I follow it up for you',
  t_team: 'Bring your team',
  w_team: 'Say their names or snap your org chart, and I invite them',
  t_member: 'Two quick questions',
  w_member: 'So I know how to reach you',
  t_M2: 'A task for a teammate',
  w_M2: 'Give one task to someone: it reaches them without you',
  t_M3: 'Saree3 follows up for you',
  w_M3: 'Give a task a due date. I remind them, not you',
  t_M4: 'A task done without chasing',
  w_M4: 'Let one task you gave reach Done',
  t_M5: 'Your morning summary',
  w_M5: 'One minute to know where your team stands',
  t_M6: 'Your team runs on its own',
  w_M6: '3 people finishing tasks this week',
  t_E1: 'Open the task you were given',
  w_E1: 'What’s needed and by when, in one place',
  t_E2: 'Answer Saree3 with one tap',
  w_E2: 'Done, need time, or need help',
  t_E3: 'Finish your first task',
  w_E3: 'Your manager sees your work',
};
const ar: typeof en = {
  head: 'ابدأ من هنا',
  step: 'الخطوة {{n}} من {{total}}',
  go: 'ابدأ',
  later: 'بعدين',
  t_company: 'اسم شركتك',
  w_company: 'عشان أجهّز مساحة فريقك',
  t_task: 'أول مهمة',
  w_task: 'قلها أو اكتبها، وأنا أتابعها عنك',
  t_team: 'جيب فريقك',
  w_team: 'قل أسماءهم أو صوّر الهيكل، وأنا أدعوهم',
  t_member: 'سؤالين سريعة',
  w_member: 'عشان أعرف كيف أوصلك',
  t_M2: 'مهمة لواحد من فريقك',
  w_M2: 'عطّ مهمة وحدة لشخص: توصله بدونك',
  t_M3: 'سريع يتابع عنك',
  w_M3: 'حط موعد للمهمة، وأنا أذكّره بدالك',
  t_M4: 'مهمة خلصت بدون ما تلاحق',
  w_M4: 'خلّ مهمة عطيتها توصل لـ«خلصت»',
  t_M5: 'ملخص الصباح',
  w_M5: 'دقيقة وتعرف وين وصل فريقك',
  t_M6: 'فريقك يمشي لحاله',
  w_M6: '٣ أشخاص يخلّصون مهام هالأسبوع',
  t_E1: 'افتح المهمة اللي جتك',
  w_E1: 'وش المطلوب ومتى، في مكان واحد',
  t_E2: 'رد على سريع بضغطة',
  w_E2: 'خلصت، أو أحتاج وقت، أو أحتاج مساعدة',
  t_E3: 'خلّص أول مهمة',
  w_E3: 'مديرك يشوف شغلك',
};
export const START_NS = registerStrings('startHere', { en, ar });

type Step = { key: string; done: boolean; href: Href; chat?: boolean };

/** `discover`: once every step is done, show «اكتشف منتج» (off when hidden in Customize Home); the steps always show */
export function StartHere({ discover = true }: { discover?: boolean }) {
  const { t } = useScreenT(START_NS);
  const { lang } = useDirection();
  const qc = useQueryClient();
  const setup = useSetup();
  const ladder = useLadder();
  const [hidden, setHidden] = useState(laterThisOpen);
  if (!setup.ready || !ladder.data) return null;

  const reached = new Set(ladder.data.filter((r) => r.reached_at || r.skipped_at).map((r) => r.rung_id));
  const has = (k: string) => setup.items.find((i) => i.key === k);
  const steps: Step[] = setup.member
    ? [
        // the member's own setup (name, notifications, practice check-in) is one step in the chat
        ...(setup.row ? [{ key: 'member', done: !!setup.row.finished_at, href: CHAT, chat: true }] : []),
        ...EMPLOYEE_RUNGS.map((id) => ({ key: id, done: reached.has(id), href: NEXT[id] })),
      ]
    : [
        ...(has('profile') ? [{ key: 'company', done: has('profile')!.done, href: CHAT, chat: true }] : []),
        { key: 'task', done: !!has('task')?.done || reached.has('M1'), href: '/02-capture' as Href },
        ...(has('team') ? [{ key: 'team', done: has('team')!.done, href: CHAT, chat: true }] : []),
        ...MANAGER_RUNGS.filter((id) => id !== 'M1').map((id) => ({ key: id, done: reached.has(id), href: NEXT[id] })),
      ];
  const next = steps.find((s) => !s.done);
  if (!next) return discover ? <DiscoverCard /> : null;
  if (hidden) return null;
  const done = steps.filter((s) => s.done).length;

  const go = async () => {
    track('start_here_go', { step: next.key, n: done + 1 });
    if (next.chat && setup.row?.dismissed) await markOnboarding(qc, { dismissed: false }).catch(() => {});
    router.push(next.href);
  };

  return (
    <View style={{ gap: spacing.md, padding: spacing.lg, borderRadius: radius.tile, backgroundColor: colors.surface, borderWidth: 1.5, borderColor: colors.borderBlue }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <AppText variant="section" style={{ flex: 1 }}>
          {t('head')}
        </AppText>
        <AppText weight="bold" color="textMuted">
          {t('step', { n: formatNumber(done + 1, lang), total: formatNumber(steps.length, lang) })}
        </AppText>
      </View>
      <ProgressBar value={done / steps.length} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <Munti size="sm" mood="wave" />
        <View style={{ flex: 1, gap: 2 }}>
          <AppText variant="lead" weight="extrabold">
            {t(`t_${next.key}`)}
          </AppText>
          <AppText color="textMuted">{t(`w_${next.key}`)}</AppText>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Button label={t('go')} size="md" onPress={go} style={{ flex: 1.4 }} />
        <Button
          label={t('later')}
          size="md"
          variant="outline"
          onPress={() => {
            laterThisOpen = true;
            setHidden(true);
            track('start_here_later', { step: next.key });
          }}
          style={{ flex: 1 }}
        />
      </View>
    </View>
  );
}
