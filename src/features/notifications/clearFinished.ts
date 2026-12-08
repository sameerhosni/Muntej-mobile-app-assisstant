// «إشعار الجوال يختفي» (backlog 3.00c item 3, testers first: features.finished_leaves). When the app comes to the front,
// and whenever the alerts change, the phone's shown Muntej notifications are checked against the database: one whose
// alert is already read, or whose task is done, cancelled or waiting for review, is taken off the phone. A grouped
// notification («3 تحديثات من منتج») goes once every alert it carries is read. Nothing is marked read here: this only
// clears what the server already settled (answered in the app, on WhatsApp, or anywhere else).
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { supabase } from '@/lib/supabase';
import { useFeatureOn } from '@/lib/useFeatureOn';
import { useUnreadAlerts } from '@/features/alerts/useAlerts';
import { pushSupported } from './push';

type NotificationsModule = typeof import('expo-notifications');
const Notifications = (): NotificationsModule | null => (pushSupported ? (require('expo-notifications') as NotificationsModule) : null);

const CLOSED = ['done', 'cancelled', 'submitted'];
/** news about a task (it was finished, early, five stars…) stays until read: only asks and reminders leave with the task */
const NEWS = ['task_done_on_time', 'task_done_early', 'five_star', 'task_assigned', 'changed_for_you', 'kudos_received', 'request_answered', 'reply_closed'];
/** «خلّص: …» waits for your review: settled once the task is no longer waiting for it */
const settledFor = (kind: string | null, status: string) =>
  kind === 'new_submission' ? status !== 'submitted' : !NEWS.includes(kind ?? '') && CLOSED.includes(status);
const str = (x: unknown) => (typeof x === 'string' && x ? x : null);
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);
// (the alerts table is newer than the generated types)
const untyped = supabase as unknown as { from: (t: string) => any };

async function clearSettled() {
  const N = Notifications();
  if (!N) return;
  const shown = await N.getPresentedNotificationsAsync();
  if (!shown.length) return;
  const items = shown.map((n) => {
    const d = (n.request.content.data ?? {}) as Record<string, unknown>;
    const alertIds = [str(d.alertId), ...strs(d.alertIds)].filter((x): x is string => !!x);
    return {
      id: n.request.identifier,
      alertIds,
      taskId: str(d.taskId),
      kind: str(d.kind),
      // a grouped one carries at most 20 ids: one with more than it carries is never cleared on a guess
      complete: d.alertIds === undefined || (typeof d.count === 'number' ? d.count <= alertIds.length : true),
    };
  });
  const alertIds = [...new Set(items.flatMap((i) => i.alertIds))];
  const taskIds = [...new Set(items.map((i) => i.taskId).filter((x): x is string => !!x))];
  if (!alertIds.length && !taskIds.length) return;
  const [a, t] = await Promise.all([
    alertIds.length ? untyped.from('alerts').select('id, read_at').in('id', alertIds) : Promise.resolve({ data: [] }),
    taskIds.length ? supabase.from('tasks').select('id, status').in('id', taskIds) : Promise.resolve({ data: [] }),
  ]);
  const read = new Set(((a.data ?? []) as { id: string; read_at: string | null }[]).filter((x) => !!x.read_at).map((x) => x.id));
  const status = new Map(((t.data ?? []) as { id: string; status: string }[]).map((x) => [x.id, x.status]));
  for (const i of items) {
    const allRead = i.complete && i.alertIds.length > 0 && i.alertIds.every((x) => read.has(x));
    const st = i.taskId ? status.get(i.taskId) : undefined;
    const taskClosed = !!st && i.alertIds.length <= 1 && settledFor(i.kind, st);
    if (allRead || taskClosed) await N.dismissNotificationAsync(i.id).catch(() => {});
  }
}

/** mounted once for a signed-in person (tabs layout) */
export function useClearFinishedNotifications() {
  const on = useFeatureOn('finished_leaves');
  const unread = useUnreadAlerts().data;
  const busy = useRef(false);
  const run = () => {
    if (!on || busy.current) return;
    busy.current = true;
    clearSettled()
      .catch((e) => console.warn('[push] clearing settled notifications', e instanceof Error ? e.message : String(e)))
      .finally(() => {
        busy.current = false;
      });
  };
  // whenever the alerts change (the unread count moves when something is answered or read)
  useEffect(run, [on, unread]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!on) return;
    const sub = AppState.addEventListener('change', (s) => s === 'active' && run());
    return () => sub.remove();
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
}
