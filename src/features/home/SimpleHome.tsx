// The simple Home building blocks (manager + employee): one Saree3 status line, "Needs you" (max 3), a shortcuts row.
// Principle: Home answers "what needs me now?" — everything else is one tap away, not on the screen.
import type { ComponentType, ReactNode } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { Ban, CheckCheck, ChevronRight, ClipboardCheck, Gavel, Inbox, MessageCircle, type LucideProps } from 'lucide-react-native';
import { useEvidenceActions } from '@/features/done-evidence/api';
import { NS as DONE_NS } from '@/features/done-evidence/strings';
import { useNeedsYou } from '@/features/tasks/NeedsYou';
import { NEEDS_TAB_NS } from '@/features/decisions/needsStrings';
import { formatNumber } from './value';
import { AppText, Card, IconBadge } from '@/components/ui';
import { colors, radius, sizes, spacing, type ColorToken } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { useDecisions, useMyProfile, useTasks, useTeam } from '@/lib/api';
import { contentDirection } from '@/features/chat/Bubbles';
import { Munti } from '@/features/munti/Munti';
import { usePerformance, type Line } from '@/features/munti/performance';
import { MUNTI_NS } from '@/features/munti/tips';
import { NS } from './strings';
import { ActionPill, useTodayActions } from './TodayHome';
import { useIncomingCount } from '@/features/incoming/api';
import { toolForSource, toolOf } from '@/features/tools/tools';
import { TOOL_NS } from '@/features/tools/strings';
import { isNewFor, useMyFeatureStates } from '@/features/launch/launch';
import { NS as INCOMING_NS } from '@/features/incoming/strings';
import { AutoApproveTag } from '@/features/review/ReviewBar';
import { useProofGaps, useReviewDeadlines } from '@/features/review/countdown';
import { useResolveDecision } from '@/features/decisions/useResolveDecision';
import { LoadFailed } from '@/components/LoadFailed';
import { escalationOf } from '@/features/escalation/api';
import { isManagerAsk } from '@/features/ask-manager/api';

/** Saree3's one-sentence status, in his colour, for the Home header. Tap → the tasks it names. */
export function SareeLine({ onDark = true }: { onDark?: boolean }) {
  const { t } = useScreenT(MUNTI_NS);
  const { lang } = useDirection();
  const perf = usePerformance(lang);
  if (!perf) return null;
  const say = (l: Line) => {
    const vars: Record<string, unknown> = { ...l.vars };
    if (typeof vars.color === 'string') vars.color = t(vars.color);
    // names and titles keep their own direction inside the line (no «Call client»» flips)
    for (const k of ['title', 'who', 'name']) if (typeof vars[k] === 'string') vars[k] = `⁨${vars[k]}⁩`;
    return t(l.key, vars);
  };
  const text = say(perf.message);
  return (
    <Pressable
      onPress={() => perf.showMe && router.push(perf.showMe)}
      disabled={!perf.showMe}
      accessibilityRole={perf.showMe ? 'button' : 'text'}
      accessibilityLabel={`${t('name')}: ${text}`}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        minHeight: sizes.touch,
        paddingVertical: 4,
        paddingEnd: spacing.md,
        paddingStart: 4,
        borderRadius: radius.pill,
        backgroundColor: onDark ? colors.glass : colors.surface,
        borderWidth: 1,
        borderColor: onDark ? colors.glassBorder : colors.border,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <Munti size="sm" tone={perf.tone} mood={perf.mood} hyper={false} />
      <AppText variant="small" weight="semibold" color={onDark ? 'onDark' : 'text'} numberOfLines={2} style={{ flex: 1 }}>
        {text}
      </AppText>
    </Pressable>
  );
}

type Need = {
  key: string;
  Icon: ComponentType<LucideProps>;
  bg: ColorToken;
  fg: string;
  title: string;
  sub: string;
  /** what the proof check found missing (review rows) */
  missing?: string[];
  href: Href;
  /** one-tap action on the row (Approve / Nudge); tapping the row still opens the details */
  action?: { label: string; done: string; tone: 'primary' | 'green'; run: () => Promise<boolean> };
  /** a second answer on the row («لا، باقية» under «✓ يبان إنها خلصت») */
  action2?: { label: string; done: string; tone: 'primary' | 'green'; run: () => Promise<boolean> };
  /** finished work: when Muntej approves it by itself */
  autoAt?: string | null;
};

/** Manager: only what needs a decision — tasks found in messages, decisions, finished work waiting for review (Approve). */
/** children: the other things that need you (tasks given to you, your requests), inside this one card;
 *  hasMore: whether any of them shows, so "nothing needs you" never sits above them */
export function NeedsYou({ children, hasMore = false }: { children?: ReactNode; hasMore?: boolean } = {}) {
  const { t } = useScreenT(NS);
  const { lang, isRTL } = useDirection();
  const me = useMyProfile();
  const team = useTeam();
  const tasks = useTasks();
  const decisions = useDecisions('pending');
  const { approve } = useTodayActions();
  const resolve = useResolveDecision();
  const { t: ti } = useScreenT(INCOMING_NS);
  const incoming = useIncomingCount();
  const { t: tt } = useScreenT(TOOL_NS);
  // which tools the waiting tasks came from (only the ones with something still waiting)
  const toolKeys = [
    ...new Set(
      incoming.items
        .filter((it) => it.suggestions.some((x) => x.state === 'new'))
        .map((it) => toolForSource(it.source)?.key)
        .filter(Boolean),
    ),
  ];
  const oneTool = toolKeys.length === 1 ? toolOf(toolKeys[0]) : undefined;
  const reviewIds = (tasks.data ?? []).filter((x) => x.status === 'submitted').map((x) => x.id);
  const deadlines = useReviewDeadlines(reviewIds);
  const gaps = useProofGaps(reviewIds);
  const meId = me.data?.id;
  const ar = lang === 'ar';
  const first = (id: string | null) => {
    const p = id ? (team.data ?? []).find((x) => x.id === id) : undefined;
    return p ? ((ar && p.full_name_ar) || p.full_name).split(' ')[0] : null;
  };
  const needs: Need[] = [
    // tasks Muntej found in pasted / forwarded messages, waiting for Add or Ignore
    ...(incoming.count > 0
      ? [
          {
            key: 'incoming',
            Icon: Inbox,
            bg: 'primaryTint' as ColorToken,
            fg: colors.primary,
            // one tool: say which, and open its page; several: Your tools
            title: oneTool
              ? ti('homeRowTool', { count: incoming.count, n: incoming.count, tool: tt(`t_${oneTool.key}`) })
              : ti('homeRow', { count: incoming.count, n: incoming.count }),
            sub: ti('homeSub'),
            href: (oneTool ? `/55-tool?tool=${oneTool.key}` : '/42-incoming') as Href,
          },
        ]
      : []),
    ...(decisions.data ?? []).map((d) => ({
      key: `d-${d.id}`,
      Icon: Gavel,
      bg: 'purpleTint' as ColorToken,
      fg: colors.purple,
      title: (ar && d.title_ar) || d.title,
      // Saree3's suggestion is the answer most of the time: say it, and let "Approve" apply it from Home
      sub: ((ar && d.recommendation_ar) || d.recommendation) ? `💡 ${(ar && d.recommendation_ar) || d.recommendation}` : t('ny_decision'),
      // a late-task card (escalation matrix, 3.00b): never a generic «وافق» (R92); it opens the task, where the card's
      // own answers are
      // (and «🙋 طلب من أروى: تاخذ …»: its own answers on the task page, R200)
      href: ((escalationOf(d) || isManagerAsk(d)) && d.task_id ? { pathname: '/14-task-detail', params: { id: d.task_id } } : '/04-decisions') as Href,
      action: meId && !escalationOf(d) && !isManagerAsk(d)
        ? {
            label: t('approve'),
            done: t('approved'),
            tone: 'primary' as const,
            run: () =>
              resolve
                .mutateAsync({ decision: d, outcome: 'approved', meId })
                .then(() => true)
                .catch(() => false),
          }
        : undefined,
    })),
    ...(tasks.data ?? [])
      .filter((x) => x.status === 'submitted' && x.owner_id !== meId)
      .map((x) => ({
        key: `r-${x.id}`,
        Icon: ClipboardCheck,
        bg: 'greenTint' as ColorToken,
        fg: colors.green,
        title: x.title,
        sub: t('ny_review', { name: first(x.owner_id) ?? '…' }),
        // what Saree3's proof check found missing, right here (no need to open the task)
        missing: gaps.data?.get(x.id),
        href: { pathname: '/15-review', params: { id: x.id } } as Href,
        action: { label: t('approve'), done: t('approved'), tone: 'green' as const, run: () => approve(x.id) },
        autoAt: deadlines.data?.get(x.id) ?? null,
      })),
    // late work is not here: the autopilot chases it and only brings a decision when the owner doesn't answer
  ];
  // one «يحتاجك» (owner, 11 Nov): the same list and count as the «يحتاجك» tab, its first 3 here; your tools on top, not
  // in the count
  const ny = useNeedsYou();
  const evidence = useEvidenceActions();
  const { t: tde } = useScreenT(DONE_NS);
  const oneOn = ny.oneOn;
  const { t: tnt } = useScreenT(NEEDS_TAB_NS);
  const fromOne: Need[] = ny.rows.map((r) => {
    const old = needs.find((n) => n.key === r.key);
    if (old) return old;
    // «✓ يبان إنها خلصت» (owner, 4 Dec 2026): the words under the title, «قفّلها ✓» right here; «لا، باقية» on the task page
    if (r.kind === 'evidence' && r.note)
      return {
        key: r.key,
        Icon: CheckCheck,
        bg: 'greenTint' as ColorToken,
        fg: colors.green,
        title: r.title,
        sub: r.sub,
        href: { pathname: '/14-task-detail', params: { id: r.taskId! } } as Href,
        action: {
          label: tde('closeIt'),
          done: tde('closed'),
          tone: 'green' as const,
          run: async () => {
            try {
              const res = await evidence.answer(r.note!, 'close');
              return res.result === 'done' || res.result === 'submitted';
            } catch {
              return false;
            }
          },
        },
        // «لا، باقية», as on «يحتاجك» (never asked again for that message)
        action2: {
          label: tde('stillOpen'),
          done: tde('keptShort'),
          tone: 'primary' as const,
          run: async () => {
            try {
              return (await evidence.answer(r.note!, 'keep')).result === 'kept';
            } catch {
              return false;
            }
          },
        },
      };
    return {
      key: r.key,
      Icon: r.kind === 'cancel' ? Ban : MessageCircle,
      bg: (r.kind === 'cancel' ? 'redTint' : r.kind === 'comment' ? 'purpleTint' : 'amberTint') as ColorToken,
      fg: r.kind === 'cancel' ? colors.red : r.kind === 'comment' ? colors.purple : colors.amberText,
      title: r.title,
      sub: r.sub,
      href: (r.taskId ? { pathname: '/14-task-detail', params: { id: r.taskId } } : '/04-decisions') as Href,
    };
  });
  const shownNeeds = oneOn ? [...needs.filter((n) => n.key === 'incoming'), ...fromOne] : needs;
  // (no number until the shared list is in: never a partial count)
  const waitingCount = oneOn ? (ny.counting ? 0 : ny.count) : needs.length;
  const taskIds = needs.filter((n) => n.key.startsWith('r-')).map((n) => n.key.slice(2));
  const flip = { transform: [{ scaleX: isRTL ? -1 : 1 }] };

  return (
    <View style={{ gap: spacing.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <AppText variant="section" style={{ flex: 1 }}>
          {oneOn && !ny.counting && waitingCount > 0 ? tnt('titleN', { n: formatNumber(waitingCount, lang) }) : t('needsYou')}
        </AppText>
        {/* the way into Incoming (paste a message) is a shortcut now: this block is decisions only */}
      </View>
      {oneOn && ny.error && !ny.rows.length ? (
        // couldn't load what waits: say so, never «ما فيه شي ينتظرك» (owner, 30 Nov 2026)
        <LoadFailed error={ny.errorValue} onRetry={ny.retry} />
      ) : oneOn && ny.counting ? (
        <Card padding={spacing.lg}>
          <ActivityIndicator color={colors.primary} />
        </Card>
      ) : shownNeeds.length === 0 && !hasMore ? (
        <Card padding={spacing.lg}>
          <AppText color="greenText" weight="semibold">{t('nothingNeeds')}</AppText>
          {children}
        </Card>
      ) : (
        <Card padding={spacing.sm} style={{ gap: 0 }}>
          {shownNeeds.slice(0, 3).map((n, i) => (
            // the row opens the details; the action pill sits beside it (not nested: one button per control)
            <View
              key={n.key}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.sm,
                paddingEnd: spacing.sm,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: colors.border,
              }}
            >
              <Pressable
                onPress={() => router.push(n.href)}
                accessibilityRole="button"
                accessibilityLabel={`${n.title}. ${n.sub}`}
                style={({ pressed }) => ({
                  flex: 1,
                  minWidth: 0,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  minHeight: sizes.touch + 12,
                  paddingStart: spacing.sm,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <IconBadge size={34} bg={n.bg} round>
                  <n.Icon color={n.fg} size={16} strokeWidth={2.2} />
                </IconBadge>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText weight="bold" numberOfLines={1} style={{ writingDirection: contentDirection(n.title) }}>
                    {n.title}
                  </AppText>
                  <AppText variant="caption" color="textMuted" numberOfLines={1}>
                    {n.sub}
                  </AppText>
                  {!!n.missing?.length && (
                    <AppText variant="caption" weight="semibold" color="amberText" numberOfLines={2}>
                      {t('ny_missing', { items: n.missing.join(ar ? '، ' : ', ') })}
                    </AppText>
                  )}
                  {!!n.autoAt && <AutoApproveTag at={n.autoAt} />}
                </View>
                {!n.action && <ChevronRight color={colors.textFaint} size={16} strokeWidth={2.2} style={flip} />}
              </Pressable>
              {n.action && <ActionPill label={n.action.label} doneLabel={n.action.done} tone={n.action.tone} onPress={n.action.run} />}
              {n.action2 && <ActionPill label={n.action2.label} doneLabel={n.action2.done} tone={n.action2.tone} onPress={n.action2.run} />}
            </View>
          ))}
          {shownNeeds.length > 3 && (
            <Pressable
              onPress={() =>
                router.push(oneOn ? '/04-decisions' : taskIds.length ? { pathname: '/38-tasks', params: { ids: taskIds.slice(0, 50).join(',') } } : '/04-decisions')
              }
              accessibilityRole="link"
              style={{ minHeight: sizes.touch, justifyContent: 'center', alignItems: 'center', borderTopWidth: 1, borderTopColor: colors.border }}
            >
              <AppText variant="small" weight="bold" color="primary">
                {t('seeAll', { count: oneOn ? waitingCount : needs.length })}
              </AppText>
            </Pressable>
          )}
          {children}
        </Card>
      )}
    </View>
  );
}

/** `feature`: a new feature this shortcut leads to — a "New" dot shows until the person has tried it */
export type Shortcut = { key: string; label: string; Icon: ComponentType<LucideProps>; href: Href; bg: ColorToken; fg: string; feature?: string };

/** A row of small, equal shortcuts (the things that used to be cards on Home). */
export function Shortcuts({ items }: { items: Shortcut[] }) {
  const me = useMyProfile();
  const states = useMyFeatureStates(me.data?.id);
  return (
    <View style={{ flexDirection: 'row', gap: spacing.sm }}>
      {items.map((s) => (
        <Pressable
          key={s.key}
          onPress={() => router.push(s.href)}
          accessibilityRole="link"
          accessibilityLabel={s.label}
          style={({ pressed }) => ({
            flex: 1,
            minHeight: 76,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            borderRadius: radius.tile,
            backgroundColor: colors.surface,
            borderWidth: 1,
            borderColor: colors.border,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <View>
            <IconBadge size={34} bg={s.bg} round>
              <s.Icon color={s.fg} size={17} strokeWidth={2} />
            </IconBadge>
            {s.feature && states.data && isNewFor(states.data, s.feature) && (
              <View
                style={{
                  position: 'absolute',
                  top: -2,
                  end: -4,
                  width: 12,
                  height: 12,
                  borderRadius: 6,
                  backgroundColor: colors.red,
                  borderWidth: 2,
                  borderColor: colors.surface,
                }}
              />
            )}
          </View>
          <AppText variant="micro" weight="bold" color="textSoft" align="center" numberOfLines={2}>
            {s.label}
          </AppText>
        </Pressable>
      ))}
    </View>
  );
}
