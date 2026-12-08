// «🙋 اطلبها من مديري» (owner, 8 Dec 2026): someone who can't give their direct manager a task asks them to take it.
// Everything is decided on the server (my_ask_manager, request_task_from_manager, answer_manager_ask,
// withdraw_manager_ask, task_manager_ask); the screens show what it says (R5) and its answer, never a guess (R1).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { invalidateTaskData } from '@/features/chat/api';
import { featureUsed } from '@/features/launch/launch';

// the new functions aren't in the generated types yet
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

export type AskManager = { id: string; name: string; name_ar: string };
export type AskResult = { result: 'sent' | 'already' | 'closed' | 'no_manager' | 'can_assign' | 'same' | 'moved_on'; id?: string };
export type AnswerChoice = 'take' | 'give' | 'decline';
export type AnswerResult = { result: 'taken' | 'given' | 'declined' | 'already' | 'closed' | 'stale' | 'not_allowed' | 'same' | 'need_reason'; owner_id?: string };
export type TaskAsk = {
  id: string;
  status: 'pending' | 'approved' | 'declined' | 'expired' | 'finished';
  answer: string | null;
  reason: string | null;
  requested_by: string;
  manager_id: string;
  title: string;
  title_ar: string | null;
  details: Record<string, unknown>;
  manager_name: string;
  manager_name_ar: string;
  new_owner: string | null;
  new_owner_name: string | null;
  new_owner_name_ar: string | null;
};

/** a decision that is an ask to take a task (it carries details.task_ask) */
export const isManagerAsk = (d: { details?: unknown } | null | undefined) => !!(d?.details as { task_ask?: unknown } | null | undefined)?.task_ask;

/** your direct manager, when you can't give them work yourself (and the feature is on for you); else null */
export function useAskManager() {
  const q = useQuery({
    queryKey: ['askManager'],
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<AskManager | null> => {
      const { data, error } = await untyped.rpc('my_ask_manager');
      if (error) throw new Error(error.message);
      return (data as AskManager | null) ?? null;
    },
  });
  return q.data ?? null;
}

/** where the ask about this task stands (waiting, or answered in the last 3 days) */
export function useTaskAsk(taskId: string | undefined) {
  return useQuery({
    queryKey: ['taskAsk', taskId],
    enabled: !!taskId,
    queryFn: async (): Promise<TaskAsk | null> => {
      const { data, error } = await untyped.rpc('task_manager_ask', { p_task: taskId });
      if (error) throw new Error(error.message);
      return (data as TaskAsk | null) ?? null;
    },
  });
}

export function useAskActions() {
  const qc = useQueryClient();
  const refresh = (taskId?: string | null) => {
    for (const key of ['decisions', 'needsYouItems', 'myRequests']) void qc.invalidateQueries({ queryKey: [key] });
    if (taskId) void qc.invalidateQueries({ queryKey: ['taskAsk', taskId] });
    void invalidateTaskData(qc);
  };
  return {
    /** send the ask (the server re-checks who the manager is, the task and the screen's owner — R199) */
    ask: async (taskId: string, baseOwner: string | null): Promise<AskResult> => {
      const { data, error } = await untyped.rpc('request_task_from_manager', { p_task: taskId, p_base_owner: baseOwner });
      refresh(taskId);
      if (error) throw new Error(error.message);
      const r = (data ?? { result: '' }) as AskResult;
      if (r.result === 'sent') featureUsed('ask_manager_picker');
      return r;
    },
    /** take it back while it waits */
    withdraw: async (decisionId: string, taskId?: string | null): Promise<{ result: string }> => {
      const { data, error } = await untyped.rpc('withdraw_manager_ask', { p_decision: decisionId });
      refresh(taskId);
      if (error) throw new Error(error.message);
      return (data ?? { result: '' }) as { result: string };
    },
    /** his answer: take it, give it to someone he may give work to, or no with a reason */
    answer: async (decisionId: string, choice: AnswerChoice, opts: { owner?: string | null; reason?: string | null; taskId?: string | null } = {}): Promise<AnswerResult> => {
      try {
        const { data, error } = await untyped.rpc('answer_manager_ask', {
          p_decision: decisionId,
          p_choice: choice,
          p_owner: opts.owner ?? null,
          p_reason: opts.reason ?? null,
        });
        if (error) throw new Error(error.message);
        return (data ?? { result: '' }) as AnswerResult;
      } finally {
        // the card shows what happened at once; it leaves the lists a moment later, so the line can be read
        setTimeout(() => refresh(opts.taskId), 3500);
      }
    },
  };
}
