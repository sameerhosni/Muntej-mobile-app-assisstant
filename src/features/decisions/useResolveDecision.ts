// Writes for screen 04: resolve a decision (and optionally reassign its task), then log it to activity_log.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import i18n from '@/lib/i18n';
import { supabase } from '@/lib/supabase';
import type { DecisionWithContext, Profile } from '@/lib/api';
import { NS } from './strings';
import { jsonStr } from './people';

type Person = Pick<Profile, 'id' | 'full_name' | 'full_name_ar'>;

export type ResolveInput = {
  decision: DecisionWithContext;
  outcome: 'approved' | 'declined';
  meId: string;
  /** Reassign the decision's task to this person before resolving. */
  moveTo?: Person | null;
  /** Current task owner (for the undo payload and the activity subject). */
  ownerId?: string | null;
};

function check(res: { error: { message: string } | null }) {
  if (res.error) throw new Error(res.error.message);
}

export function useResolveDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ decision: d, outcome, meId, moveTo, ownerId }: ResolveInput) => {
      // a late-task card (escalation matrix, 3.00b) has its own answers (answer_escalation); a generic yes / no would
      // move its date or owner the wrong way (R92), and the database refuses it too
      if ((d.details as { escalation?: unknown } | null)?.escalation) throw new Error('late-task card: answer it with its own buttons');
      // «🙋 اطلبها من مديري»: its own answers move the same task (answer_manager_ask); the database refuses this path too (R200)
      if ((d.details as { task_ask?: unknown } | null)?.task_ask) throw new Error('a request to take a task: answer it with its own buttons');
      const now = new Date().toISOString();
      const taskTitle = d.task?.title ?? d.title;
      // an ask someone couldn't give directly (owner, 11 Nov): yes makes it yours (or the person you pick, by your own
      // assign rule), no tells them; the server does it all, logged
      if ((d as { type?: string }).type === 'task_request') {
        const { error } = await (supabase.rpc as unknown as (fn: string, a: object) => Promise<{ error: { message: string } | null }>)('answer_task_request', {
          p_decision: d.id,
          p_ok: outcome === 'approved',
          p_owner: moveTo?.id ?? null,
        });
        if (error) throw new Error(error.message);
        return;
      }

      if (moveTo && d.task_id) {
        check(await supabase.from('tasks').update({ owner_id: moveTo.id }).eq('id', d.task_id));
        // a task nobody owned (draft) becomes a real assignment once it has an owner
        check(await supabase.from('tasks').update({ status: 'assigned' }).eq('id', d.task_id).eq('status', 'draft'));
      }
      check(
        await supabase
          .from('decisions')
          .update({ status: outcome, resolved_by: meId, resolved_at: now })
          .eq('id', d.id),
      );
      // "give more time" (the decision carries the new date): approving moves the due date. After the decision is
      // saved: the server then moves the task's waiting reminders by the same amount and tells the person who asked
      const newDue = jsonStr(d.details, 'new_due_at');
      if (outcome === 'approved' && !moveTo && d.task_id && newDue) {
        check(await supabase.from('tasks').update({ due_at: newDue, expected_close_at: newDue }).eq('id', d.task_id));
      }

      const tEn = (k: string, o: Record<string, string>) => i18n.t(`${NS}.log.${k}`, { ...o, lng: 'en' });
      const tAr = (k: string, o: Record<string, string>) => i18n.t(`${NS}.log.${k}`, { ...o, lng: 'ar' });
      const moved = !!moveTo && !!d.task_id;
      const summary = moved
        ? tEn('moved', { task: taskTitle, name: moveTo!.full_name.split(' ')[0] })
        : tEn(outcome, { title: d.title });
      const summaryAr = moved
        ? tAr('moved', { task: taskTitle, name: (moveTo!.full_name_ar ?? moveTo!.full_name).split(' ')[0] })
        : tAr(outcome, { title: d.title_ar ?? d.title });

      check(
        await supabase.from('activity_log').insert({
          actor_type: 'user',
          actor_id: meId,
          subject_id: d.requested_by ?? ownerId ?? null,
          task_id: d.task_id,
          action: outcome === 'approved' ? 'decision_approved' : 'decision_declined',
          summary,
          summary_ar: summaryAr,
          reason: d.recommendation_reason,
          undoable: moved,
          undo_payload: moved ? { task_id: d.task_id, owner_id: ownerId ?? null, decision_id: d.id } : null,
        }),
      );
    },
    onSettled: () => {
      // its alerts are marked read on the server (decisions_leave, 3.00c): the bell and «يحتاجك» refresh too
      for (const key of ['decisions', 'tasks', 'task', 'activity', 'homeStats', 'needsYouItems', 'needsYouAsks', 'alerts']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

/** Owners of the tasks behind the pending decisions (decisions only embed id/title/due_at). */
export function useTaskOwners(taskIds: string[]) {
  const ids = [...new Set(taskIds)].sort();
  return useQuery({
    queryKey: ['tasks', 'decisionOwners', ids],
    enabled: ids.length > 0,
    queryFn: async (): Promise<Record<string, string | null>> => {
      const res = await supabase.from('tasks').select('id, owner_id').in('id', ids);
      if (res.error) throw new Error(res.error.message);
      return Object.fromEntries((res.data ?? []).map((r) => [r.id, r.owner_id]));
    },
  });
}
